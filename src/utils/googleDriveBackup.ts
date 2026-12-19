import crypto from "crypto";
import { DEFAULT_STORE_TIMEZONE, getLocalDateString } from "./dateUtils";
import { getWitaTimeMinutes } from "./attendanceRecap";

export const GOOGLE_DRIVE_BACKUP_SCOPE = "https://www.googleapis.com/auth/drive.file";

export interface GoogleDriveBackupHistoryEntry {
  at: string;
  status: "SUCCESS" | "FAILED";
  trigger: "SCHEDULED" | "MANUAL";
  fileName?: string;
  fileUrl?: string;
  sizeBytes?: number;
  error?: string;
}

export interface GoogleDriveBackupStoredConfig {
  enabled: boolean;
  scheduleHourWita: number;
  retentionDays: number;
  folderName: string;
  folderId?: string | null;
  clientId?: string | null;
  clientSecretEnc?: string | null;
  refreshTokenEnc?: string | null;
  connectedAt?: string | null;
  lastBackupAt?: string | null;
  lastBackupDateWita?: string | null;
  lastBackupStatus?: "SUCCESS" | "FAILED" | null;
  lastBackupFileName?: string | null;
  lastBackupFileId?: string | null;
  lastBackupFileUrl?: string | null;
  lastBackupSizeBytes?: number | null;
  lastBackupError?: string | null;
  lastRetentionDeleted?: number | null;
  history?: GoogleDriveBackupHistoryEntry[];
}

export interface GoogleDriveBackupClientStatus {
  enabled: boolean;
  isConnected: boolean;
  hasClientCredentials: boolean;
  usingEnvCredentials: boolean;
  clientIdPreview: string;
  scheduleHourWita: number;
  retentionDays: number;
  folderName: string;
  folderId: string | null;
  connectedAt: string | null;
  lastBackupAt: string | null;
  lastBackupDateWita: string | null;
  lastBackupStatus: "SUCCESS" | "FAILED" | null;
  lastBackupFileName: string | null;
  lastBackupFileUrl: string | null;
  lastBackupSizeBytes: number | null;
  lastBackupError: string | null;
  lastRetentionDeleted: number | null;
  history: GoogleDriveBackupHistoryEntry[];
  redirectUri: string;
}

export const DEFAULT_DRIVE_BACKUP_CONFIG: GoogleDriveBackupStoredConfig = {
  enabled: false,
  scheduleHourWita: 2,
  retentionDays: 30,
  folderName: "Julia's ERP Backups",
  folderId: null,
  clientId: null,
  clientSecretEnc: null,
  refreshTokenEnc: null,
  connectedAt: null,
  lastBackupAt: null,
  lastBackupDateWita: null,
  lastBackupStatus: null,
  lastBackupFileName: null,
  lastBackupFileId: null,
  lastBackupFileUrl: null,
  lastBackupSizeBytes: null,
  lastBackupError: null,
  lastRetentionDeleted: null,
  history: [],
};

function deriveAesKey(secretKey: string): Buffer {
  return crypto.createHash("sha256").update(String(secretKey || "julias-drive-key")).digest();
}

/** Mengenkripsi rahasia OAuth (client secret / refresh token) menggunakan AES-256-GCM. */
export function encryptDriveSecret(plain: string, secretKey: string): string {
  if (!plain) return "";
  const iv = crypto.randomBytes(12);
  const key = deriveAesKey(secretKey);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

/** Mendekripsi rahasia OAuth AES-256-GCM. Mengembalikan string kosong bila tidak valid. */
export function decryptDriveSecret(cipherText: string | null | undefined, secretKey: string): string {
  if (!cipherText || !String(cipherText).startsWith("enc:v1:")) return "";
  try {
    const parts = String(cipherText).split(":");
    if (parts.length !== 5) return "";
    const iv = Buffer.from(parts[2], "hex");
    const tag = Buffer.from(parts[3], "hex");
    const data = Buffer.from(parts[4], "hex");
    const key = deriveAesKey(secretKey);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return "";
  }
}

/** Menandatangani parameter `state` OAuth2 untuk mencegah CSRF callback. */
export function signOAuthState(secretKey: string, nowMs: number = Date.now()): string {
  const nonce = crypto.randomBytes(16).toString("hex");
  const payload = `${nowMs}.${nonce}`;
  const sig = crypto
    .createHmac("sha256", deriveAesKey(secretKey))
    .update(payload)
    .digest("hex");
  return `${payload}.${sig}`;
}

/** Memverifikasi tanda tangan HMAC & masa berlaku parameter `state` OAuth2. */
export function verifyOAuthState(
  state: string | null | undefined,
  secretKey: string,
  maxAgeMs: number = 10 * 60 * 1000,
  nowMs: number = Date.now()
): boolean {
  if (!state || typeof state !== "string") return false;
  const parts = state.split(".");
  if (parts.length !== 3) return false;
  const [tsRaw, nonce, providedSig] = parts;
  const ts = Number(tsRaw);
  if (!Number.isFinite(ts) || !nonce || !providedSig) return false;
  if (!/^[0-9a-f]{64}$/i.test(providedSig)) return false;
  if (ts > nowMs + 60_000 || nowMs - ts > maxAgeMs) return false;

  const expectedSig = crypto
    .createHmac("sha256", deriveAesKey(secretKey))
    .update(`${tsRaw}.${nonce}`)
    .digest("hex");
  const a = Buffer.from(providedSig, "hex");
  const b = Buffer.from(expectedSig, "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Menyusun URL otorisasi Google OAuth2 dengan izin minimum `drive.file` dan `access_type=offline`. */
export function buildGoogleDriveOAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", params.clientId.trim());
  url.searchParams.set("redirect_uri", params.redirectUri.trim());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_DRIVE_BACKUP_SCOPE);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", params.state);
  return url.toString();
}

/** Mengecek apakah backup terjadwal harian perlu dijalankan pada waktu WITA saat ini. */
export function shouldRunScheduledDriveBackup(params: {
  enabled: boolean;
  isConnected: boolean;
  scheduleHourWita: number;
  lastBackupDateWita?: string | null;
  now?: Date;
}): boolean {
  if (!params.enabled || !params.isConnected) return false;
  const now = params.now || new Date();
  const todayWita = getLocalDateString(now, DEFAULT_STORE_TIMEZONE);
  if (params.lastBackupDateWita === todayWita) return false;
  const clampedHour = Math.min(23, Math.max(0, Math.round(Number(params.scheduleHourWita) || 2)));
  const currentHourWita = Math.floor(getWitaTimeMinutes(now, DEFAULT_STORE_TIMEZONE) / 60);
  return currentHourWita >= clampedHour;
}

/** Membentuk payload RFC 2046 `multipart/related` untuk upload langsung ke Google Drive API v3. */
export function buildMultipartDriveUploadBody(params: {
  fileName: string;
  mimeType: string;
  folderId?: string | null;
  contentBuffer: Buffer;
}): { contentType: string; body: Buffer } {
  const boundary = `julias_drive_${crypto.randomBytes(12).toString("hex")}`;
  const metadata: Record<string, any> = {
    name: params.fileName,
    mimeType: params.mimeType,
  };
  if (params.folderId) {
    metadata.parents = [params.folderId];
  }

  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${params.mimeType}\r\n\r\n`,
    "utf8"
  );
  const closing = Buffer.from(`\r\n--${boundary}--`, "utf8");

  return {
    contentType: `multipart/related; boundary=${boundary}`,
    body: Buffer.concat([preamble, params.contentBuffer, closing]),
  };
}

function maskClientId(clientId: string): string {
  const trimmed = clientId.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 16) return `${trimmed.slice(0, 4)}••••`;
  return `${trimmed.slice(0, 8)}••••${trimmed.slice(-10)}`;
}

/** Membersihkan konfigurasi backup Drive sebelum dikirim ke UI (tanpa secret atau refresh token). */
export function sanitizeGoogleDriveConfigForClient(
  cfg: GoogleDriveBackupStoredConfig | null | undefined,
  opts: {
    envClientId?: string | null;
    envClientSecret?: string | null;
    redirectUri: string;
  }
): GoogleDriveBackupClientStatus {
  const merged: GoogleDriveBackupStoredConfig = {
    ...DEFAULT_DRIVE_BACKUP_CONFIG,
    ...(cfg || {}),
  };
  const envId = String(opts.envClientId || "").trim();
  const envSecret = String(opts.envClientSecret || "").trim();
  const usingEnvCredentials = Boolean(envId && envSecret);
  const effectiveClientId = envId || String(merged.clientId || "").trim();
  const hasStoredSecret = Boolean(merged.clientSecretEnc);
  const hasClientCredentials = usingEnvCredentials || Boolean(effectiveClientId && hasStoredSecret);

  return {
    enabled: Boolean(merged.enabled),
    isConnected: Boolean(merged.refreshTokenEnc),
    hasClientCredentials,
    usingEnvCredentials,
    clientIdPreview: effectiveClientId ? maskClientId(effectiveClientId) : "",
    scheduleHourWita: Math.min(23, Math.max(0, Math.round(Number(merged.scheduleHourWita) || 2))),
    retentionDays: Math.min(365, Math.max(3, Math.round(Number(merged.retentionDays) || 30))),
    folderName: String(merged.folderName || DEFAULT_DRIVE_BACKUP_CONFIG.folderName).trim() || DEFAULT_DRIVE_BACKUP_CONFIG.folderName,
    folderId: merged.folderId || null,
    connectedAt: merged.connectedAt || null,
    lastBackupAt: merged.lastBackupAt || null,
    lastBackupDateWita: merged.lastBackupDateWita || null,
    lastBackupStatus: merged.lastBackupStatus || null,
    lastBackupFileName: merged.lastBackupFileName || null,
    lastBackupFileUrl: merged.lastBackupFileUrl || null,
    lastBackupSizeBytes:
      merged.lastBackupSizeBytes !== null && merged.lastBackupSizeBytes !== undefined
        ? Number(merged.lastBackupSizeBytes)
        : null,
    lastBackupError: merged.lastBackupError || null,
    lastRetentionDeleted:
      merged.lastRetentionDeleted !== null && merged.lastRetentionDeleted !== undefined
        ? Number(merged.lastRetentionDeleted)
        : null,
    history: Array.isArray(merged.history) ? merged.history.slice(0, 10) : [],
    redirectUri: opts.redirectUri,
  };
}

// ─── Google OAuth2 & Drive API v3 Runtime Helpers (Native Fetch) ──────────────

export async function exchangeCodeForDriveTokens(params: {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Promise<{ accessToken: string; refreshToken?: string }> {
  const form = new URLSearchParams({
    code: params.code,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
  });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(data?.error_description || data?.error || "Gagal menukar kode OAuth Google.");
  }
  return {
    accessToken: String(data.access_token),
    refreshToken: data.refresh_token ? String(data.refresh_token) : undefined,
  };
}

export async function refreshDriveAccessToken(params: {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
}): Promise<string> {
  const form = new URLSearchParams({
    refresh_token: params.refreshToken,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    grant_type: "refresh_token",
  });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(
      data?.error_description ||
        data?.error ||
        "Token Google Drive kedaluwarsa atau dicabut. Silakan hubungkan ulang."
    );
  }
  return String(data.access_token);
}

export async function ensureDriveBackupFolder(params: {
  accessToken: string;
  folderName: string;
  existingFolderId?: string | null;
}): Promise<string> {
  const headers = {
    Authorization: `Bearer ${params.accessToken}`,
  };

  if (params.existingFolderId) {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(params.existingFolderId)}?fields=id,name,trashed`,
      { headers }
    );
    if (checkRes.ok) {
      const info: any = await checkRes.json().catch(() => ({}));
      if (info?.id && !info.trashed) {
        return String(info.id);
      }
    }
  }

  const safeName = params.folderName.replace(/'/g, "\\'");
  const q = encodeURIComponent(
    `name = '${safeName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=5`,
    { headers }
  );
  if (searchRes.ok) {
    const found: any = await searchRes.json().catch(() => ({}));
    if (Array.isArray(found?.files) && found.files[0]?.id) {
      return String(found.files[0].id);
    }
  }

  const createRes = await fetch("https://www.googleapis.com/drive/v3/files?fields=id,name", {
    method: "POST",
    headers: {
      ...headers,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: params.folderName,
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  const created: any = await createRes.json().catch(() => ({}));
  if (!createRes.ok || !created?.id) {
    throw new Error(created?.error?.message || "Gagal membuat folder backup di Google Drive.");
  }
  return String(created.id);
}

export async function uploadBackupBufferToDrive(params: {
  accessToken: string;
  fileName: string;
  mimeType: string;
  folderId: string;
  contentBuffer: Buffer;
}): Promise<{ id: string; name: string; webViewLink?: string; sizeBytes: number }> {
  const { contentType, body } = buildMultipartDriveUploadBody({
    fileName: params.fileName,
    mimeType: params.mimeType,
    folderId: params.folderId,
    contentBuffer: params.contentBuffer,
  });

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink,size",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": contentType,
      },
      body: new Uint8Array(body),
    }
  );
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    throw new Error(data?.error?.message || "Gagal mengunggah file backup ke Google Drive.");
  }
  return {
    id: String(data.id),
    name: String(data.name || params.fileName),
    webViewLink: data.webViewLink ? String(data.webViewLink) : undefined,
    sizeBytes: Number(data.size || params.contentBuffer.length),
  };
}

export async function pruneOldDriveBackups(params: {
  accessToken: string;
  folderId: string;
  retentionCount: number;
}): Promise<number> {
  const keep = Math.max(3, Math.round(Number(params.retentionCount) || 30));
  const q = encodeURIComponent(`'${params.folderId}' in parents and trashed = false`);
  const listRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime%20desc&fields=files(id,name,createdTime)&pageSize=100`,
    {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    }
  );
  if (!listRes.ok) return 0;
  const data: any = await listRes.json().catch(() => ({}));
  const files: any[] = Array.isArray(data?.files) ? data.files : [];
  if (files.length <= keep) return 0;

  let deleted = 0;
  for (const oldFile of files.slice(keep)) {
    if (!oldFile?.id) continue;
    const delRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(String(oldFile.id))}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${params.accessToken}` },
      }
    );
    if (delRes.ok || delRes.status === 204) {
      deleted += 1;
    }
  }
  return deleted;
}
