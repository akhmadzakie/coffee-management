import type express from "express";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { eq, sql } from "drizzle-orm";
import { db } from "../src/db/db.ts";
import * as schema from "../src/db/schema.ts";
import {
  evaluateApiAccess,
  evaluateSessionHeartbeat,
  evaluateGenericTableAccess,
} from "../src/utils/syncSanitizers.ts";
import { initialUsers, createInitialOfflineState } from "./seeds.ts";
import { formatRecipesForClient, INVENTORY_TABLE_MAP } from "./sanitizers.ts";

export function createServerContext(isDbConnected: boolean) {
  const offlineState: any = createInitialOfflineState(formatRecipesForClient);

  let serverDataVersion = Date.now();
  const getServerDataVersion = () => serverDataVersion;
  const bumpDataVersion = () => {
    serverDataVersion = Date.now();
  };

  const syncLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    max: 120, // limit each IP to 120 requests per windowMs
    message: { error: "Too many requests from this IP, please try again later." },
  });

  const getActiveClosedPeriodSet = async (txOrNull?: any): Promise<Set<string>> => {
    if (!isDbConnected && offlineState) {
      return new Set(
        (offlineState.closed_periods || []).map((p: any) => String(p?.period || "").trim()).filter(Boolean)
      );
    }
    try {
      const executor = txOrNull || db;
      const rows = await executor.select().from(schema.closedPeriods);
      return new Set(rows.map((p: any) => String(p?.period || "").trim()).filter(Boolean));
    } catch {
      return new Set();
    }
  };

  const resolveAuthUser = async (req: express.Request) => {
    const authHeader = req.headers["authorization"] as string | undefined;
    const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : authHeader?.split(" ")[1];
    if (!token) return null;

    if (isDbConnected) {
      try {
        const sessions = await db
          .select()
          .from(schema.deviceSessions)
          .where(eq(schema.deviceSessions.id, token))
          .limit(1);
        const session = sessions[0];
        if (session && session.status === "ACTIVE") {
          const userRows = await db
            .select()
            .from(schema.users)
            .where(eq(schema.users.id, session.userId))
            .limit(1);
          const foundUser = userRows[0];
          const evalRes = evaluateSessionHeartbeat(session, foundUser, Date.now());
          if (!evalRes.allow) {
            if (evalRes.status === "EXPIRED") {
              await db
                .update(schema.deviceSessions)
                .set({ status: "EXPIRED" })
                .where(eq(schema.deviceSessions.id, session.id));
            }
            return null;
          }
          if (foundUser) return foundUser;
        }
      } catch { }
    }

    if (offlineState) {
      const session = (offlineState.device_sessions || []).find(
        (s: any) => s.id === token && s.status !== "REVOKED" && s.status !== "EXPIRED"
      );
      if (session) {
        const u = (offlineState.users || []).find((usr: any) => usr.id === session.userId);
        const evalRes = evaluateSessionHeartbeat(session, u, Date.now());
        if (!evalRes.allow) {
          if (evalRes.status === "EXPIRED") {
            session.status = "EXPIRED";
          }
          return null;
        }
        if (u) return u;
      }
    }
    return null;
  };

  const requireAuth = async (
    req: express.Request,
    res: express.Response,
    allowedRoles?: readonly string[]
  ) => {
    const authUser = await resolveAuthUser(req);
    const check = evaluateApiAccess(authUser, allowedRoles);
    if ("error" in check) {
      res.status(check.status).json({ error: check.error });
      return null;
    }
    return authUser;
  };

  // Helper verifikasi PIN Supervisor / Manager / Unlock Layar POS dengan dukungan penuh SHA-256
  const verifyPosPin = async (
    rawPin: string,
    purpose: "SUPERVISOR" | "UNLOCK" = "SUPERVISOR",
    currentUserId?: string
  ): Promise<{ ok: boolean; status: number; approver?: any; error?: string }> => {
    const cleanPin = String(rawPin || "").trim();
    if (!cleanPin) {
      return { ok: false, status: 400, error: "PIN wajib diisi." };
    }
    const pinHash =
      cleanPin.length === 64
        ? cleanPin
        : crypto.createHash("sha256").update(cleanPin).digest("hex");

    let configuredSupervisorPin = "1234";
    let allUsers: any[] = [];

    if (isDbConnected) {
      try {
        const stRows = await db.select().from(schema.settings).limit(1);
        configuredSupervisorPin = String(stRows[0]?.posSupervisorPin || "1234").trim();
        allUsers = await db.select().from(schema.users);
      } catch { }
    }
    if (allUsers.length === 0 && offlineState) {
      const rawSt = Array.isArray(offlineState.settings) ? offlineState.settings[0] : offlineState.settings;
      configuredSupervisorPin = String(rawSt?.posSupervisorPin || "1234").trim();
      allUsers = offlineState.users || initialUsers;
    }

    const supPinHash =
      configuredSupervisorPin.length === 64
        ? configuredSupervisorPin
        : crypto.createHash("sha256").update(configuredSupervisorPin).digest("hex");

    // 1. Jika tujuan UNLOCK layar kasir: cek juga PIN akun kasir yang sedang aktif
    if (purpose === "UNLOCK" && currentUserId) {
      const activeOperator = allUsers.find((u: any) => u.id === currentUserId && !u.isSuspended);
      if (activeOperator && (activeOperator.pin === pinHash || activeOperator.pin === cleanPin)) {
        return {
          ok: true,
          status: 200,
          approver: { id: activeOperator.id, name: activeOperator.name, role: activeOperator.role },
        };
      }
    }

    // 2. Cek PIN Supervisor POS khusus yang disetel Manager di Pengaturan
    if (cleanPin === configuredSupervisorPin || pinHash === supPinHash) {
      return {
        ok: true,
        status: 200,
        approver: { id: "pos_supervisor", name: "Supervisor POS", role: "MANAGER" },
      };
    }

    // 3. Cek apakah PIN milik akun OWNER
    const matchedOwner = allUsers.find(
      (u: any) => !u.isSuspended && u.role === "OWNER" && (u.pin === pinHash || u.pin === cleanPin)
    );
    if (matchedOwner) {
      if (purpose === "SUPERVISOR") {
        return {
          ok: false,
          status: 403,
          error: "Akun Owner berstatus Read-Only (Pengawasan). Otorisasi harus dilakukan oleh Manager atau Super Admin.",
        };
      }
      // Untuk keluar POS (EXIT_POS) atau Unlock Terminal, PIN Owner sah dan diizinkan penuh
      return {
        ok: true,
        status: 200,
        approver: { id: matchedOwner.id, name: matchedOwner.name, role: matchedOwner.role },
      };
    }

    // 4. Cek apakah PIN cocok dengan akun MANAGER atau SUPER_ADMIN (mendukung SHA-256 maupun plaintext di offline seed)
    const matchedMgr = allUsers.find(
      (u: any) =>
        !u.isSuspended &&
        (u.role === "MANAGER" || u.role === "SUPER_ADMIN") &&
        (u.pin === pinHash || u.pin === cleanPin)
    );
    if (matchedMgr) {
      return {
        ok: true,
        status: 200,
        approver: { id: matchedMgr.id, name: matchedMgr.name, role: matchedMgr.role },
      };
    }

    return {
      ok: false,
      status: 403,
      error: "PIN Supervisor / Manager tidak valid atau tidak memiliki wewenang otorisasi.",
    };
  };

  const pinVerifyLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 15,
    message: { error: "Terlalu banyak percobaan PIN. Coba lagi dalam 1 menit." },
  });

  const rbacMiddleware = async (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction,
  ) => {
    try {
      const requestUser = await resolveAuthUser(req);
      const check = evaluateGenericTableAccess(requestUser, req.params.table);
      if ("error" in check) {
        return res.status(check.status).json({ error: check.error });
      }
      (req as any).authUser = requestUser;
      return next();
    } catch (e) {
      console.error("RBAC Error:", e);
      return res.status(500).json({ error: "Internal server error" });
    }
  };

  const requireSuperAdminAuth = async (req: express.Request, res: express.Response) => {
    const requestUser: any = await resolveAuthUser(req);
    if (!requestUser) {
      res.status(401).json({ error: "Sesi tidak valid. Silakan login ulang." });
      return null;
    }
    if (requestUser.isSuspended) {
      res.status(403).json({ error: "Akun sedang ditangguhkan (suspended)." });
      return null;
    }
    if (requestUser.role !== "SUPER_ADMIN") {
      res.status(403).json({ error: "Hanya Super Admin yang berhak mengakses fitur cleaning data." });
      return null;
    }
    return requestUser;
  };

  const getDatabaseTableCounts = async (executor: any = db): Promise<Record<string, number>> => {
    const counts: Record<string, number> = {};
    if (!isDbConnected && offlineState) {
      for (const item of INVENTORY_TABLE_MAP) {
        const val = offlineState[item.offlineKey];
        counts[item.name] = Array.isArray(val) ? val.length : val ? 1 : 0;
      }
      return counts;
    }
    const results = await Promise.all(
      INVENTORY_TABLE_MAP.map(async (item) => {
        try {
          const rows = await executor
            .select({ cnt: sql<number>`count(*)::int` })
            .from(item.table);
          return [item.name, Number(rows?.[0]?.cnt || 0)] as const;
        } catch {
          return [item.name, 0] as const;
        }
      })
    );
    for (const [name, cnt] of results) {
      counts[name] = cnt;
    }
    return counts;
  };

  return {
    isDbConnected,
    offlineState,
    getServerDataVersion,
    bumpDataVersion,
    syncLimiter,
    pinVerifyLimiter,
    getActiveClosedPeriodSet,
    resolveAuthUser,
    requireAuth,
    requireSuperAdminAuth,
    verifyPosPin,
    rbacMiddleware,
    getDatabaseTableCounts,
  };
}

export type ServerContext = ReturnType<typeof createServerContext>;
