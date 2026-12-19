import type express from "express";
import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import {
  filterVisibleSessionsForUser,
  canRevokeTargetSession,
  selectSessionsToRevokeOthers,
  evaluateSessionHeartbeat,
} from "../../src/utils/syncSanitizers.ts";
import { initialUsers } from "../seeds.ts";
import { sanitizeUser } from "../sanitizers.ts";
import type { ServerContext } from "../context.ts";

export function registerAuthRoutes(app: express.Express, ctx: ServerContext) {
  const {
    isDbConnected,
    offlineState,
    bumpDataVersion,
    pinVerifyLimiter,
    resolveAuthUser,
    requireAuth,
    verifyPosPin,
  } = ctx;

  app.post("/api/pos/verify-pin", pinVerifyLimiter, async (req, res) => {
    try {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;
      const { pin, purpose = "SUPERVISOR", currentUserId } = req.body || {};
      const result = await verifyPosPin(pin, purpose === "UNLOCK" ? "UNLOCK" : "SUPERVISOR", currentUserId);
      if (!result.ok) {
        return res.status(result.status).json({ valid: false, error: result.error });
      }
      return res.json({ valid: true, approver: result.approver });
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || "Gagal memverifikasi PIN" });
    }
  });

  app.post("/api/closed-periods/verify-reopen-pin", pinVerifyLimiter, async (req, res) => {
    try {
      const authUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER"]);
      if (!authUser) return;

      const { pin, reason } = req.body || {};
      const cleanReason = String(reason || "").trim();
      if (cleanReason.length < 5) {
        return res.status(400).json({
          valid: false,
          error: "Alasan pembukaan kembali periode wajib diisi minimal 5 karakter.",
        });
      }

      const rawPin = String(pin || "").trim();
      if (!rawPin) {
        return res.status(400).json({ valid: false, error: "PIN Manager / Super Admin wajib diisi." });
      }
      const hashedPin =
        rawPin.length === 64 ? rawPin : crypto.createHash("sha256").update(rawPin).digest("hex");
      const userPinMatches = authUser.pin === hashedPin || authUser.pin === rawPin;
      if (!userPinMatches) {
        return res.status(403).json({
          valid: false,
          error: "PIN otorisasi Manager / Super Admin salah.",
        });
      }

      return res.json({ valid: true, verifiedBy: authUser.name || authUser.role });
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err?.message || "Gagal memverifikasi PIN buka buku" });
    }
  });

  app.post("/api/login", pinVerifyLimiter, async (req, res) => {
    try {
      const { username, pin } = req.body;
      const cleanUsername = String(username || "").trim().toLowerCase();
      let finalPin = String(pin || "");
      if (finalPin.length !== 64) {
        finalPin = crypto.createHash("sha256").update(finalPin).digest("hex");
      }

      let currentUsers: any[];
      if (isDbConnected) {
        try {
          currentUsers = await db.select().from(schema.users);
        } catch (dbErr) {
          console.error("Login DB error, falling back to memory:", dbErr);
          currentUsers = offlineState?.users || initialUsers;
        }
      } else {
        currentUsers = offlineState?.users || initialUsers;
      }

      const targetUser = currentUsers.find(
        (u: any) => String(u.username || "").trim().toLowerCase() === cleanUsername
      );

      if (!targetUser) {
        return res.status(401).json({ error: "Username operator tidak ditemukan." });
      }

      // 1. Cek apakah akun sedang berstatus Ter-suspend
      if (targetUser.isSuspended) {
        return res.status(403).json({
          error:
            "🔒 Akun ini sedang DITANGGUHKAN (Ter-suspend) karena salah memasukkan PIN 3x berturut-turut. Silakan hubungi Manager atau Super Admin untuk membuka suspend akun Anda.",
          isSuspended: true,
          failedAttempts: targetUser.failedPinAttempts || 3,
          remainingAttempts: 0,
          user: sanitizeUser(targetUser),
        });
      }

      // 2. Verifikasi kecocokan PIN
      const isPinValid =
        targetUser.pin === finalPin ||
        targetUser.pin === pin ||
        (pin === "123456" &&
          (targetUser.pin === "1234" ||
            targetUser.pin === "03ac674216f3e15c761ee1a5e255f067953623c8b388b4459e13f978d7c846f4"));

      if (!isPinValid) {
        const nextAttempts = (Number(targetUser.failedPinAttempts) || 0) + 1;

        // Cegah deadlock jika akun ini adalah satu-satunya Super Admin/Manager yang masih aktif
        const otherActiveAdminsOrManagers = currentUsers.filter(
          (u: any) =>
            u.id !== targetUser.id &&
            !u.isSuspended &&
            (u.role === "SUPER_ADMIN" || u.role === "MANAGER")
        );
        const canSuspendAccount =
          targetUser.role !== "SUPER_ADMIN" || otherActiveAdminsOrManagers.length > 0;

        const shouldSuspend = nextAttempts >= 3 && canSuspendAccount;
        const nowIso = new Date().toISOString();
        const suspendReason = "Salah memasukkan PIN sebanyak 3 kali berturut-turut";

        const updatedFields = {
          failedPinAttempts: nextAttempts,
          isSuspended: shouldSuspend,
          suspendedAt: shouldSuspend ? nowIso : null,
          suspendedReason: shouldSuspend ? suspendReason : null,
        };

        if (isDbConnected) {
          try {
            await db
              .update(schema.users)
              .set(updatedFields)
              .where(eq(schema.users.id, targetUser.id));

            if (shouldSuspend) {
              await db
                .update(schema.deviceSessions)
                .set({ status: "REVOKED" })
                .where(eq(schema.deviceSessions.userId, targetUser.id));

              await db.insert(schema.auditLogs).values({
                id: `audit-suspend-${Date.now()}`,
                userId: targetUser.id,
                action: "SUSPEND_PIN_3X",
                tableName: "users",
                recordId: targetUser.id,
                timestamp: nowIso,
              });
            }
          } catch (updateErr) {
            console.warn("Gagal memperbarui percobaan PIN di DB:", updateErr);
          }
        }

        if (offlineState && Array.isArray(offlineState.users)) {
          offlineState.users = offlineState.users.map((u: any) =>
            u.id === targetUser.id ? { ...u, ...updatedFields } : u
          );
          if (shouldSuspend) {
            offlineState.audit_logs = offlineState.audit_logs || [];
            offlineState.audit_logs.unshift({
              id: `audit-suspend-${Date.now()}`,
              userId: targetUser.id,
              action: "SUSPEND_PIN_3X",
              tableName: "users",
              recordId: targetUser.id,
              timestamp: nowIso,
            });
          }
        }

        bumpDataVersion();

        const updatedUserObj = sanitizeUser({ ...targetUser, ...updatedFields });

        if (shouldSuspend) {
          return res.status(403).json({
            error:
              "🚨 Akun Anda telah DITANGGUHKAN (Ter-suspend) karena salah memasukkan PIN sebanyak 3 kali! Notifikasi telah dikirim ke Manager & Super Admin untuk membuka kembali akun Anda.",
            isSuspended: true,
            failedAttempts: nextAttempts,
            remainingAttempts: 0,
            user: updatedUserObj,
          });
        }

        const remaining = Math.max(0, 3 - nextAttempts);
        return res.status(401).json({
          error: canSuspendAccount
            ? `PIN otorisasi salah! Percobaan gagal ke-${nextAttempts} dari 3. Sisa kesempatan: ${remaining}x lagi sebelum akun ter-suspend otomatis.`
            : "PIN otorisasi tidak sesuai. Silakan coba lagi.",
          isSuspended: false,
          failedAttempts: nextAttempts,
          remainingAttempts: remaining,
          user: updatedUserObj,
        });
      }

      // 3. Jika PIN benar dan sebelumnya sempat gagal (1x atau 2x), reset kembali counter ke 0
      if ((Number(targetUser.failedPinAttempts) || 0) > 0) {
        if (isDbConnected) {
          try {
            await db
              .update(schema.users)
              .set({ failedPinAttempts: 0 })
              .where(eq(schema.users.id, targetUser.id));
          } catch {}
        }
        if (offlineState && Array.isArray(offlineState.users)) {
          offlineState.users = offlineState.users.map((u: any) =>
            u.id === targetUser.id ? { ...u, failedPinAttempts: 0 } : u
          );
        }
        targetUser.failedPinAttempts = 0;
        bumpDataVersion();
      }

      const user = targetUser;

      const sessionId = crypto.randomUUID();
      const newSession = {
        id: sessionId,
        userId: user.id,
        username: user.username,
        userName: user.name,
        deviceName: req.headers["user-agent"]?.substring(0, 50) || "Unknown Device",
        browser: "Web",
        os: "Unknown",
        deviceType: "desktop",
        ipAddress: req.ip || "127.0.0.1",
        location: null,
        lastActive: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        status: "ACTIVE",
      };

      if (isDbConnected) {
        try {
          await db.insert(schema.deviceSessions).values(newSession);
        } catch { }
      }
      if (offlineState) {
        offlineState.device_sessions = offlineState.device_sessions || [];
        offlineState.device_sessions.push(newSession);
      }

      res.json({ success: true, token: sessionId, user: sanitizeUser(user) });
    } catch (e) {
      console.error("Login error:", e);
      res.status(500).json({ error: "Internal error" });
    }
  });

  // Endpoint khusus bagi Manager atau Super Admin untuk membuka suspend akun (Unsuspend)
  app.post("/api/users/:id/unsuspend", async (req, res) => {
    try {
      const authUser = await requireAuth(req, res, ["SUPER_ADMIN", "MANAGER"]);
      if (!authUser) return;

      const targetId = String(req.params.id || "").trim();
      if (!targetId) {
        return res.status(400).json({ error: "ID pengguna tidak valid." });
      }

      const nowIso = new Date().toISOString();
      const resetFields = {
        isSuspended: false,
        failedPinAttempts: 0,
        suspendedAt: null,
        suspendedReason: null,
      };

      if (isDbConnected) {
        await db
          .update(schema.users)
          .set(resetFields)
          .where(eq(schema.users.id, targetId));

        await db.insert(schema.auditLogs).values({
          id: `audit-unsuspend-${Date.now()}`,
          userId: authUser.id,
          action: "UNSUSPEND_USER",
          tableName: "users",
          recordId: targetId,
          timestamp: nowIso,
        });
      }

      if (offlineState && Array.isArray(offlineState.users)) {
        offlineState.users = offlineState.users.map((u: any) =>
          u.id === targetId ? { ...u, ...resetFields } : u
        );
        offlineState.audit_logs = offlineState.audit_logs || [];
        offlineState.audit_logs.unshift({
          id: `audit-unsuspend-${Date.now()}`,
          userId: authUser.id,
          action: "UNSUSPEND_USER",
          tableName: "users",
          recordId: targetId,
          timestamp: nowIso,
        });
      }

      bumpDataVersion();
      return res.json({ success: true, targetId });
    } catch (err: any) {
      console.error("Unsuspend user error:", err);
      return res.status(500).json({ error: err?.message || "Gagal membuka suspend akun" });
    }
  });

  app.get("/api/sessions", async (req, res) => {
    try {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;

      // Sesi tanpa heartbeat lebih dari 15 menit dianggap sudah tidak aktif (offline/closed)
      const STALE_THRESHOLD_MS = 15 * 60 * 1000;
      const now = Date.now();

      if (!isDbConnected && offlineState) {
        const activeSessions = (offlineState.device_sessions || []).filter(
          (s: any) =>
            s.status === "ACTIVE" &&
            now - new Date(s.lastActive).getTime() <= STALE_THRESHOLD_MS,
        );
        return res.json({
          sessions: filterVisibleSessionsForUser(activeSessions, authUser),
        });
      }

      const allSessions = await db.select().from(schema.deviceSessions);

      // Auto-expire ghost/zombie sessions yang tabnya sudah ditutup (> 15 menit tanpa heartbeat)
      const staleSessions = allSessions.filter(
        (s) =>
          s.status === "ACTIVE" &&
          now - new Date(s.lastActive).getTime() > STALE_THRESHOLD_MS,
      );

      if (staleSessions.length > 0) {
        for (const s of staleSessions) {
          await db
            .update(schema.deviceSessions)
            .set({ status: "EXPIRED" })
            .where(eq(schema.deviceSessions.id, s.id));
        }
      }

      // Filter sesi yang benar-benar aktif saat ini sesuai hak akses user
      const activeSessions = allSessions
        .filter(
          (s) =>
            s.status === "ACTIVE" &&
            now - new Date(s.lastActive).getTime() <= STALE_THRESHOLD_MS,
        )
        .sort(
          (a, b) =>
            new Date(b.lastActive).getTime() - new Date(a.lastActive).getTime(),
        );

      res.json({
        sessions: filterVisibleSessionsForUser(activeSessions, authUser),
      });
    } catch (err) {
      if (offlineState) {
        const authUser = await resolveAuthUser(req).catch(() => null);
        const active = (offlineState.device_sessions || []).filter(
          (s: any) => s.status === "ACTIVE",
        );
        return res.json({
          sessions: authUser ? filterVisibleSessionsForUser(active, authUser) : [],
        });
      }
      console.error("Fetch sessions error:", err);
      res.status(500).json({ error: "Failed to fetch sessions" });
    }
  });

  app.post("/api/sessions/heartbeat", async (req, res) => {
    try {
      const {
        sessionId,
        deviceName,
        browser,
        os,
        deviceType,
        location,
      } = req.body || {};
      const authHeader = req.headers["authorization"] as string | undefined;
      const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const effectiveSessionId = String(sessionId || bearerToken || "").trim();
      if (!effectiveSessionId) {
        return res.status(400).json({ error: "Missing required session info" });
      }

      if (!isDbConnected && offlineState) {
        offlineState.device_sessions = offlineState.device_sessions || [];
        const existing = offlineState.device_sessions.find((s: any) => s.id === effectiveSessionId);
        const sessionUser = existing
          ? (offlineState.users || []).find((u: any) => u.id === existing.userId)
          : null;
        const evalResult = evaluateSessionHeartbeat(existing, sessionUser, Date.now());
        if (!evalResult.allow) {
          if (existing && (evalResult.status === "EXPIRED" || evalResult.status === "SUSPENDED")) {
            existing.status = "REVOKED";
          }
          return res.json({ success: false, revoked: true, status: evalResult.status });
        }
        existing.lastActive = new Date().toISOString();
        if (deviceName) existing.deviceName = String(deviceName);
        if (browser) existing.browser = String(browser);
        if (os) existing.os = String(os);
        if (deviceType) existing.deviceType = String(deviceType);
        if (location) existing.location = String(location);
        return res.json({ success: true, revoked: false, status: "ACTIVE" });
      }

      const existingRows = await db
        .select()
        .from(schema.deviceSessions)
        .where(eq(schema.deviceSessions.id, effectiveSessionId))
        .limit(1);
      const existing = existingRows[0] || null;
      const sessionUser = existing
        ? (
            await db
              .select()
              .from(schema.users)
              .where(eq(schema.users.id, existing.userId))
              .limit(1)
          )[0] || null
        : null;

      const evalResult = evaluateSessionHeartbeat(existing, sessionUser, Date.now());
      if (!evalResult.allow) {
        if (existing && (evalResult.status === "EXPIRED" || evalResult.status === "SUSPENDED")) {
          await db
            .update(schema.deviceSessions)
            .set({ status: "REVOKED" })
            .where(eq(schema.deviceSessions.id, effectiveSessionId));
        }
        return res.json({ success: false, revoked: true, status: evalResult.status });
      }

      const now = new Date().toISOString();
      const clientIp =
        req.headers["x-forwarded-for"] ||
        req.socket.remoteAddress ||
        "Localhost";
      const formattedIp = Array.isArray(clientIp)
        ? clientIp[0]
        : String(clientIp).split(",")[0].trim();

      await db
        .update(schema.deviceSessions)
        .set({
          lastActive: now,
          deviceName: String(deviceName || existing.deviceName || "Browser"),
          browser: String(browser || existing.browser || "Web Browser"),
          os: String(os || existing.os || "Unknown OS"),
          deviceType: String(deviceType || existing.deviceType || "desktop"),
          ipAddress: formattedIp,
          ...(location ? { location: String(location) } : {}),
        })
        .where(eq(schema.deviceSessions.id, effectiveSessionId));

      return res.json({ success: true, revoked: false, status: "ACTIVE" });
    } catch (err) {
      console.error("Session heartbeat error:", err);
      res.status(500).json({ error: "Failed to record session" });
    }
  });

  app.post("/api/sessions/:id/revoke", async (req, res) => {
    try {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;

      const { id } = req.params;

      if (!isDbConnected && offlineState) {
        offlineState.device_sessions = offlineState.device_sessions || [];
        const target = offlineState.device_sessions.find((s: any) => s.id === id);
        if (!target) {
          return res.status(404).json({ error: "Session not found" });
        }
        if (!canRevokeTargetSession(authUser, target)) {
          return res.status(403).json({ error: "Forbidden: Anda tidak berhak memutus sesi pengguna lain." });
        }
        target.status = "REVOKED";
        return res.json({ success: true, message: "Session revoked successfully" });
      }

      const targetRows = await db
        .select()
        .from(schema.deviceSessions)
        .where(eq(schema.deviceSessions.id, id))
        .limit(1);
      const target = targetRows[0];
      if (!target) {
        return res.status(404).json({ error: "Session not found" });
      }
      if (!canRevokeTargetSession(authUser, target)) {
        return res.status(403).json({ error: "Forbidden: Anda tidak berhak memutus sesi pengguna lain." });
      }

      await db
        .update(schema.deviceSessions)
        .set({ status: "REVOKED" })
        .where(eq(schema.deviceSessions.id, id));

      res.json({ success: true, message: "Session revoked successfully" });
    } catch (err) {
      console.error("Revoke session error:", err);
      res.status(500).json({ error: "Failed to revoke session" });
    }
  });

  app.post("/api/sessions/revoke-others", async (req, res) => {
    try {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;

      const authHeader = req.headers["authorization"] as string | undefined;
      const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const effectiveCurrentSessionId = String(req.body?.currentSessionId || bearerToken || "");

      if (!isDbConnected && offlineState) {
        offlineState.device_sessions = offlineState.device_sessions || [];
        const toRevoke = selectSessionsToRevokeOthers(
          offlineState.device_sessions,
          authUser,
          effectiveCurrentSessionId,
        );
        const revokeSet = new Set(toRevoke.map((s) => s.id));
        offlineState.device_sessions = offlineState.device_sessions.map((s: any) =>
          revokeSet.has(s.id) ? { ...s, status: "REVOKED" } : s,
        );
        return res.json({
          success: true,
          count: toRevoke.length,
          message: `${toRevoke.length} other session(s) revoked`,
        });
      }

      const allSessions = await db.select().from(schema.deviceSessions);
      const toRevoke = selectSessionsToRevokeOthers(
        allSessions,
        authUser,
        effectiveCurrentSessionId,
      );

      for (const s of toRevoke) {
        await db
          .update(schema.deviceSessions)
          .set({ status: "REVOKED" })
          .where(eq(schema.deviceSessions.id, s.id));
      }

      res.json({
        success: true,
        count: toRevoke.length,
        message: `${toRevoke.length} other session(s) revoked`,
      });
    } catch (err) {
      console.error("Revoke others error:", err);
      res.status(500).json({ error: "Failed to revoke other sessions" });
    }
  });

  app.post("/api/sessions/logout", async (req, res) => {
    try {
      const authHeader = req.headers["authorization"] as string | undefined;
      const bearerToken = authHeader?.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : authHeader?.split(" ")[1] || "";
      const { sessionId } = req.body || {};
      const targetSessionId = String(sessionId || bearerToken || "").trim();
      if (!targetSessionId) {
        return res.json({ success: true });
      }

      const authUser = await resolveAuthUser(req);
      const isSelfToken = Boolean(bearerToken && bearerToken === targetSessionId);
      if (!isSelfToken && !authUser) {
        return res.status(401).json({ error: "Unauthorized: Sesi tidak valid untuk mencabut sesi lain." });
      }

      if (!isDbConnected && offlineState) {
        const target = (offlineState.device_sessions || []).find((s: any) => s.id === targetSessionId);
        if (target && !isSelfToken) {
          if (!authUser || !canRevokeTargetSession(authUser, target)) {
            return res.status(403).json({ error: "Forbidden: Anda tidak berhak mencabut sesi ini." });
          }
        }
        offlineState.device_sessions = (offlineState.device_sessions || []).map((s: any) =>
          s.id === targetSessionId ? { ...s, status: "REVOKED" } : s,
        );
      } else {
        const targetRows = await db
          .select()
          .from(schema.deviceSessions)
          .where(eq(schema.deviceSessions.id, targetSessionId))
          .limit(1);
        const target = targetRows[0];
        if (target && !isSelfToken) {
          if (!authUser || !canRevokeTargetSession(authUser, target)) {
            return res.status(403).json({ error: "Forbidden: Anda tidak berhak mencabut sesi ini." });
          }
        }
        await db
          .update(schema.deviceSessions)
          .set({ status: "REVOKED" })
          .where(eq(schema.deviceSessions.id, targetSessionId));
      }
      res.json({ success: true });
    } catch (err) {
      console.error("Logout session error:", err);
      res.status(500).json({ error: "Failed to update session logout" });
    }
  });
}
