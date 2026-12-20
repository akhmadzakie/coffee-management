import type express from "express";
import { gzipSync } from "zlib";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import { getLocalDateString, DEFAULT_STORE_TIMEZONE } from "../../src/utils/dateUtils.ts";
import {
  DEFAULT_DRIVE_BACKUP_CONFIG,
  type GoogleDriveBackupStoredConfig,
  type GoogleDriveBackupHistoryEntry,
  encryptDriveSecret,
  decryptDriveSecret,
  signOAuthState,
  verifyOAuthState,
  buildGoogleDriveOAuthUrl,
  shouldRunScheduledDriveBackup,
  sanitizeGoogleDriveConfigForClient,
  exchangeCodeForDriveTokens,
  refreshDriveAccessToken,
  ensureDriveBackupFolder,
  uploadBackupBufferToDrive,
  pruneOldDriveBackups,
} from "../../src/utils/googleDriveBackup.ts";
import { initialSettings } from "../seeds.ts";
import { INVENTORY_TABLE_MAP, parseJsonObjectSafe, sanitizeUser, sanitizeSettings } from "../sanitizers.ts";
import type { ServerContext } from "../context.ts";

export function registerGoogleDriveRoutes(app: express.Express, ctx: ServerContext) {
  const {
    isDbConnected,
    offlineState,
    resolveAuthUser,
    requireSuperAdminAuth,
    getDatabaseTableCounts,
  } = ctx;

  const buildErpBackupSnapshot = async (exportedBy: string) => {
    const tableCounts = await getDatabaseTableCounts();
    const data: Record<string, any[]> = {};

    if (!isDbConnected && offlineState) {
      for (const item of INVENTORY_TABLE_MAP) {
        const raw = offlineState[item.offlineKey];
        data[item.name] = Array.isArray(raw) ? raw : raw ? [raw] : [];
      }
    } else {
      const rowsList = await Promise.all(
        INVENTORY_TABLE_MAP.map(async (item) => {
          try {
            const rows = await db.select().from(item.table);
            return [item.name, rows as any[]] as const;
          } catch {
            return [item.name, [] as any[]] as const;
          }
        })
      );
      for (const [name, rows] of rowsList) {
        data[name] = [...rows];
      }
    }

    // Hapus field sensitif (PIN, hash PIN, API key, token Google Drive) dari snapshot backup
    if (Array.isArray(data.users)) {
      data.users = data.users.map(sanitizeUser);
    }
    if (Array.isArray(data.settings)) {
      data.settings = data.settings.map((st: any) => {
        const copy = { ...st };
        delete copy.gemini_api_key;
        delete copy.geminiApiKey;
        delete copy.posSupervisorPin;
        const divObj = parseJsonObjectSafe(copy.divisionKpiBonusTarget);
        if (divObj.__googleDriveBackup !== undefined) {
          delete divObj.__googleDriveBackup;
          copy.divisionKpiBonusTarget = JSON.stringify(divObj);
        }
        return copy;
      });
    }

    const settingsRow = data.settings?.[0];
    const brandName = String(settingsRow?.brandName || "Cafe");
    const nowIso = new Date().toISOString();
    const localDateStamp = getLocalDateString(new Date());

    return {
      filename: `backup-erp-${localDateStamp}.json`,
      payload: {
        exportedAt: nowIso,
        exportedBy,
        brandName,
        tableCounts,
        data,
      },
    };
  };

  app.get("/api/admin/data-backup", async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const { filename, payload } = await buildErpBackupSnapshot(requestUser.username);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.json(payload);
    } catch (err: any) {
      console.error("Gagal membuat backup JSON:", err);
      res.status(500).json({ error: err?.message || "Gagal membuat backup JSON" });
    }
  });

  // ─── GOOGLE DRIVE OAUTH2 AUTOMATED BACKUP (OPSI B — scope: drive.file) ──────
  const getDriveSecretKey = () =>
    process.env.GOOGLE_DRIVE_TOKEN_SECRET ||
    process.env.DATABASE_URL ||
    "julias-drive-backup-local-key";

  const getRequestRedirectUri = (req: express.Request): string => {
    const explicit = String(process.env.GOOGLE_DRIVE_REDIRECT_URI || "").trim();
    if (explicit) return explicit;
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https")
      .split(",")[0]
      .trim();
    const host = String(req.headers["x-forwarded-host"] || req.get("host") || "")
      .split(",")[0]
      .trim();
    return `${proto}://${host}/api/admin/google-drive/callback`;
  };

  const readStoredDriveConfig = async (): Promise<GoogleDriveBackupStoredConfig> => {
    let rawSettingsRow: any = null;
    if (!isDbConnected && offlineState) {
      rawSettingsRow = offlineState.settings?.[0] || null;
    } else {
      const rows = await db.select().from(schema.settings).limit(1);
      rawSettingsRow = rows[0] || null;
    }
    const divObj = parseJsonObjectSafe(rawSettingsRow?.divisionKpiBonusTarget);
    const saved = divObj.__googleDriveBackup;
    if (saved && typeof saved === "object" && !Array.isArray(saved)) {
      return {
        ...DEFAULT_DRIVE_BACKUP_CONFIG,
        ...saved,
      };
    }
    return { ...DEFAULT_DRIVE_BACKUP_CONFIG };
  };

  const writeStoredDriveConfig = async (nextCfg: GoogleDriveBackupStoredConfig) => {
    if (!isDbConnected && offlineState) {
      const rawExisting = offlineState.settings?.[0] || initialSettings;
      const divObj = parseJsonObjectSafe(rawExisting.divisionKpiBonusTarget);
      divObj.__googleDriveBackup = nextCfg;
      offlineState.settings = [
        {
          ...rawExisting,
          divisionKpiBonusTarget: JSON.stringify(divObj),
        },
      ];
      return;
    }

    const rows = await db.select().from(schema.settings).limit(1);
    const existingRow = rows[0];
    if (!existingRow) {
      const initDiv = parseJsonObjectSafe(initialSettings.divisionKpiBonusTarget);
      initDiv.__googleDriveBackup = nextCfg;
      await db.insert(schema.settings).values([
        {
          ...sanitizeSettings(initialSettings, undefined, true, true),
          divisionKpiBonusTarget: JSON.stringify(initDiv),
        },
      ]);
      return;
    }
    const divObj = parseJsonObjectSafe(existingRow.divisionKpiBonusTarget);
    divObj.__googleDriveBackup = nextCfg;
    await db
      .update(schema.settings)
      .set({ divisionKpiBonusTarget: JSON.stringify(divObj) })
      .where(eq(schema.settings.id, existingRow.id));
  };

  const resolveDriveClientCredentials = (cfg: GoogleDriveBackupStoredConfig) => {
    const envClientId = String(process.env.GOOGLE_DRIVE_CLIENT_ID || "").trim();
    const envClientSecret = String(process.env.GOOGLE_DRIVE_CLIENT_SECRET || "").trim();
    if (envClientId && envClientSecret) {
      return { clientId: envClientId, clientSecret: envClientSecret };
    }
    const clientId = String(cfg.clientId || "").trim();
    const clientSecret = decryptDriveSecret(cfg.clientSecretEnc, getDriveSecretKey());
    return { clientId, clientSecret };
  };

  let isDriveBackupInFlight = false;
  const executeGoogleDriveBackup = async (
    trigger: "SCHEDULED" | "MANUAL",
    triggeredBy: string
  ): Promise<{ ok: boolean; cfg: GoogleDriveBackupStoredConfig; error?: string }> => {
    if (isDriveBackupInFlight) {
      const cur = await readStoredDriveConfig();
      return { ok: false, cfg: cur, error: "Proses backup Google Drive lain sedang berjalan." };
    }
    isDriveBackupInFlight = true;
    const now = new Date();
    const nowIso = now.toISOString();
    const todayWita = getLocalDateString(now, DEFAULT_STORE_TIMEZONE);
    const currentCfg = await readStoredDriveConfig();

    try {
      const { clientId, clientSecret } = resolveDriveClientCredentials(currentCfg);
      if (!clientId || !clientSecret) {
        throw new Error("Client ID / Client Secret Google Drive belum dikonfigurasi.");
      }
      const refreshToken = decryptDriveSecret(currentCfg.refreshTokenEnc, getDriveSecretKey());
      if (!refreshToken) {
        throw new Error("Google Drive belum terhubung. Silakan klik 'Hubungkan Google Drive'.");
      }

      const accessToken = await refreshDriveAccessToken({
        refreshToken,
        clientId,
        clientSecret,
      });

      const folderName =
        String(currentCfg.folderName || DEFAULT_DRIVE_BACKUP_CONFIG.folderName).trim() ||
        DEFAULT_DRIVE_BACKUP_CONFIG.folderName;
      const folderId = await ensureDriveBackupFolder({
        accessToken,
        folderName,
        existingFolderId: currentCfg.folderId,
      });

      const { payload } = await buildErpBackupSnapshot(triggeredBy);
      const jsonBuffer = Buffer.from(JSON.stringify(payload), "utf8");
      const gzBuffer = gzipSync(jsonBuffer);
      const stamp = `${todayWita}-${String(now.toISOString().slice(11, 16)).replace(":", "")}`;
      const fileName = `backup-erp-${stamp}.json.gz`;

      const uploaded = await uploadBackupBufferToDrive({
        accessToken,
        fileName,
        mimeType: "application/gzip",
        folderId,
        contentBuffer: gzBuffer,
      });

      const retentionCount = Math.min(365, Math.max(3, Math.round(Number(currentCfg.retentionDays) || 30)));
      const deletedCount = await pruneOldDriveBackups({
        accessToken,
        folderId,
        retentionCount,
      });

      const entry: GoogleDriveBackupHistoryEntry = {
        at: nowIso,
        status: "SUCCESS",
        trigger,
        fileName: uploaded.name,
        fileUrl: uploaded.webViewLink,
        sizeBytes: uploaded.sizeBytes,
      };
      const updatedCfg: GoogleDriveBackupStoredConfig = {
        ...currentCfg,
        folderId,
        lastBackupAt: nowIso,
        lastBackupDateWita: todayWita,
        lastBackupStatus: "SUCCESS",
        lastBackupFileName: uploaded.name,
        lastBackupFileId: uploaded.id,
        lastBackupFileUrl: uploaded.webViewLink || null,
        lastBackupSizeBytes: uploaded.sizeBytes,
        lastBackupError: null,
        lastRetentionDeleted: deletedCount,
        history: [entry, ...(Array.isArray(currentCfg.history) ? currentCfg.history : [])].slice(0, 10),
      };
      await writeStoredDriveConfig(updatedCfg);
      return { ok: true, cfg: updatedCfg };
    } catch (err: any) {
      const errMsg = String(err?.message || "Gagal menjalankan backup Google Drive.");
      const entry: GoogleDriveBackupHistoryEntry = {
        at: nowIso,
        status: "FAILED",
        trigger,
        error: errMsg,
      };
      const updatedCfg: GoogleDriveBackupStoredConfig = {
        ...currentCfg,
        lastBackupAt: nowIso,
        lastBackupStatus: "FAILED",
        lastBackupError: errMsg,
        history: [entry, ...(Array.isArray(currentCfg.history) ? currentCfg.history : [])].slice(0, 10),
      };
      await writeStoredDriveConfig(updatedCfg);
      return { ok: false, cfg: updatedCfg, error: errMsg };
    } finally {
      isDriveBackupInFlight = false;
    }
  };

  // Status ringkas kesehatan backup untuk Dashboard Owner & Super Admin (tanpa field sensitif)
  app.get("/api/admin/google-drive/health", async (req, res) => {
    try {
      const requestUser: any = await resolveAuthUser(req);
      if (!requestUser) {
        return res.status(401).json({ error: "Sesi tidak valid. Silakan login ulang." });
      }
      if (requestUser.isSuspended) {
        return res.status(403).json({ error: "Akun sedang ditangguhkan (suspended)." });
      }
      if (!["SUPER_ADMIN", "OWNER"].includes(requestUser.role)) {
        return res.status(403).json({
          error: "Hanya Owner atau Super Admin yang dapat memantau status kesehatan backup.",
        });
      }

      const cfg = await readStoredDriveConfig();
      res.json({
        enabled: Boolean(cfg.enabled && cfg.refreshTokenEnc),
        isConnected: Boolean(cfg.refreshTokenEnc),
        scheduleHourWita: Number(cfg.scheduleHourWita ?? 2),
        lastBackupAt: cfg.lastBackupAt || null,
        lastBackupDateWita: cfg.lastBackupDateWita || null,
        lastBackupStatus: cfg.lastBackupStatus || null,
        lastBackupFileName: cfg.lastBackupFileName || null,
        lastBackupError: cfg.lastBackupError || null,
      });
    } catch (err: any) {
      console.error("Gagal membaca kesehatan Google Drive backup:", err);
      res.status(500).json({ error: err?.message || "Gagal membaca kesehatan backup." });
    }
  });

  app.get("/api/admin/google-drive/status", async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const cfg = await readStoredDriveConfig();
      res.json(
        sanitizeGoogleDriveConfigForClient(cfg, {
          envClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
          envClientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET,
          redirectUri: getRequestRedirectUri(req),
        })
      );
    } catch (err: any) {
      console.error("Gagal membaca status Google Drive backup:", err);
      res.status(500).json({ error: err?.message || "Gagal membaca status Google Drive." });
    }
  });

  app.post("/api/admin/google-drive/config", async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const cur = await readStoredDriveConfig();
      const {
        enabled,
        scheduleHourWita,
        retentionDays,
        folderName,
        clientId,
        clientSecret,
      } = req.body || {};

      const nextCfg: GoogleDriveBackupStoredConfig = {
        ...cur,
        enabled: enabled !== undefined ? Boolean(enabled) : cur.enabled,
        scheduleHourWita:
          scheduleHourWita !== undefined
            ? Math.min(23, Math.max(0, Math.round(Number(scheduleHourWita) || 2)))
            : cur.scheduleHourWita,
        retentionDays:
          retentionDays !== undefined
            ? Math.min(365, Math.max(3, Math.round(Number(retentionDays) || 30)))
            : cur.retentionDays,
        folderName:
          typeof folderName === "string" && folderName.trim()
            ? folderName.trim().slice(0, 80)
            : cur.folderName,
        clientId:
          typeof clientId === "string" && clientId.trim()
            ? clientId.trim()
            : cur.clientId,
      };

      if (typeof clientSecret === "string" && clientSecret.trim() && !clientSecret.includes("••")) {
        nextCfg.clientSecretEnc = encryptDriveSecret(clientSecret.trim(), getDriveSecretKey());
      }
      // Jangan aktifkan otomatis jika belum terkoneksi
      if (!nextCfg.refreshTokenEnc) {
        nextCfg.enabled = false;
      }

      await writeStoredDriveConfig(nextCfg);
      res.json(
        sanitizeGoogleDriveConfigForClient(nextCfg, {
          envClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
          envClientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET,
          redirectUri: getRequestRedirectUri(req),
        })
      );
    } catch (err: any) {
      console.error("Gagal menyimpan konfigurasi Google Drive:", err);
      res.status(500).json({ error: err?.message || "Gagal menyimpan konfigurasi Google Drive." });
    }
  });

  app.post("/api/admin/google-drive/auth-url", async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const cur = await readStoredDriveConfig();
      const { clientId, clientSecret } = resolveDriveClientCredentials(cur);
      if (!clientId || !clientSecret) {
        return res.status(400).json({
          error: "Masukkan dan simpan Client ID serta Client Secret Google OAuth2 terlebih dahulu.",
        });
      }

      const redirectUri = getRequestRedirectUri(req);
      const state = signOAuthState(getDriveSecretKey());
      const authUrl = buildGoogleDriveOAuthUrl({
        clientId,
        redirectUri,
        state,
      });

      res.json({ authUrl, redirectUri });
    } catch (err: any) {
      console.error("Gagal membuat URL OAuth Google Drive:", err);
      res.status(500).json({ error: err?.message || "Gagal membuat URL otorisasi Google Drive." });
    }
  });

  app.get("/api/admin/google-drive/callback", async (req, res) => {
    const sendPopupHtml = (ok: boolean, message: string) => {
      const safeMsg = message.replace(/[<>&"']/g, "");
      const payload = JSON.stringify({
        type: "google-drive-oauth-result",
        success: ok,
        message: safeMsg,
      });
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Google Drive Backup</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f8ff;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;}
.card{background:#fff;border:1px solid #cbd5e1;border-radius:16px;padding:28px;max-width:420px;text-align:center;box-shadow:0 8px 24px rgba(15,24,96,.08);}
h1{font-size:18px;margin:0 0 8px;color:${ok ? "#047857" : "#be123c"};}p{font-size:13px;color:#475569;margin:0 0 18px;}
a{display:inline-block;padding:10px 18px;background:#1b2cc0;color:#fff;text-decoration:none;border-radius:10px;font-size:13px;font-weight:700;}</style></head>
<body><div class="card"><h1>${ok ? "Google Drive Terhubung" : "Gagal Menghubungkan"}</h1><p>${safeMsg}</p>
<a href="/#settings" onclick="window.close();return true;">Kembali ke Pengaturan</a></div>
<script>try{if(window.opener){window.opener.postMessage(${payload},window.location.origin);setTimeout(function(){window.close();},1200);}}catch(e){}</script></body></html>`);
    };

    try {
      const code = String(req.query.code || "").trim();
      const state = String(req.query.state || "").trim();
      const oauthError = String(req.query.error || "").trim();

      if (oauthError) {
        return sendPopupHtml(false, `Otorisasi dibatalkan oleh Google: ${oauthError}`);
      }
      if (!code || !verifyOAuthState(state, getDriveSecretKey())) {
        return sendPopupHtml(false, "Sesi otorisasi tidak valid atau sudah kedaluwarsa. Silakan coba lagi.");
      }

      const cur = await readStoredDriveConfig();
      const { clientId, clientSecret } = resolveDriveClientCredentials(cur);
      if (!clientId || !clientSecret) {
        return sendPopupHtml(false, "Client ID / Secret Google belum tersedia di server.");
      }

      const redirectUri = getRequestRedirectUri(req);
      const tokens = await exchangeCodeForDriveTokens({
        code,
        clientId,
        clientSecret,
        redirectUri,
      });

      const refreshToSave = tokens.refreshToken || decryptDriveSecret(cur.refreshTokenEnc, getDriveSecretKey());
      if (!refreshToSave) {
        return sendPopupHtml(
          false,
          "Google tidak mengirim Refresh Token. Coba cabut izin aplikasi lama di Akun Google lalu hubungkan kembali."
        );
      }

      const nextCfg: GoogleDriveBackupStoredConfig = {
        ...cur,
        refreshTokenEnc: encryptDriveSecret(refreshToSave, getDriveSecretKey()),
        connectedAt: new Date().toISOString(),
        enabled: true,
        lastBackupError: null,
      };
      await writeStoredDriveConfig(nextCfg);
      return sendPopupHtml(true, "Akun Google Drive berhasil terhubung. Backup otomatis harian sudah diaktifkan.");
    } catch (err: any) {
      console.error("Google Drive OAuth callback error:", err);
      return sendPopupHtml(false, err?.message || "Terjadi kesalahan saat menghubungkan Google Drive.");
    }
  });

  app.post("/api/admin/google-drive/backup-now", async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const result = await executeGoogleDriveBackup("MANUAL", requestUser.username);
      const status = sanitizeGoogleDriveConfigForClient(result.cfg, {
        envClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
        envClientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET,
        redirectUri: getRequestRedirectUri(req),
      });
      if (!result.ok) {
        return res.status(500).json({ error: result.error || "Backup gagal.", status });
      }
      res.json({ success: true, status });
    } catch (err: any) {
      console.error("Manual Google Drive backup error:", err);
      res.status(500).json({ error: err?.message || "Gagal menjalankan backup manual." });
    }
  });

  app.post("/api/admin/google-drive/disconnect", async (req, res) => {
    try {
      const requestUser = await requireSuperAdminAuth(req, res);
      if (!requestUser) return;

      const cur = await readStoredDriveConfig();
      const nextCfg: GoogleDriveBackupStoredConfig = {
        ...cur,
        enabled: false,
        refreshTokenEnc: null,
        connectedAt: null,
        folderId: null,
      };
      await writeStoredDriveConfig(nextCfg);
      res.json(
        sanitizeGoogleDriveConfigForClient(nextCfg, {
          envClientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
          envClientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET,
          redirectUri: getRequestRedirectUri(req),
        })
      );
    } catch (err: any) {
      console.error("Disconnect Google Drive error:", err);
      res.status(500).json({ error: err?.message || "Gagal memutuskan koneksi Google Drive." });
    }
  });

  const startScheduler = () => {
    if (process.env.FORCE_OFFLINE_TEST_MODE === "1") return;
    const driveBackupTimer = setInterval(() => {
      void (async () => {
        try {
          if (!isDbConnected) return;
          const cfg = await readStoredDriveConfig();
          if (
            shouldRunScheduledDriveBackup({
              enabled: Boolean(cfg.enabled),
              isConnected: Boolean(cfg.refreshTokenEnc),
              scheduleHourWita: cfg.scheduleHourWita,
              lastBackupDateWita: cfg.lastBackupDateWita,
              now: new Date(),
            })
          ) {
            console.log("[DriveBackup] Menjalankan backup otomatis harian ke Google Drive...");
            const res = await executeGoogleDriveBackup("SCHEDULED", "system-scheduler");
            if (res.ok) {
              console.log(`[DriveBackup] Berhasil: ${res.cfg.lastBackupFileName}`);
            } else {
              console.error(`[DriveBackup] Gagal: ${res.error}`);
            }
          }
        } catch (err) {
          console.error("[DriveBackup] Scheduler error:", err);
        }
      })();
    }, 15 * 60 * 1000);
    if (typeof driveBackupTimer.unref === "function") {
      driveBackupTimer.unref();
    }
  };

  return { startScheduler };
}
