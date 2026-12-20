import type express from "express";
import type { CorsOptionsDelegate } from "cors";

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://juliacoffeemanagement.up.railway.app",
];

export interface OriginCheckOptions {
  host?: string | null;
  proto?: string | null;
  nodeEnv?: string | null;
  allowedOriginsEnv?: string | null;
  railwayPublicDomain?: string | null;
}

function firstForwardedValue(raw: string | string[] | undefined | null): string {
  if (!raw) return "";
  const str = Array.isArray(raw) ? raw[0] || "" : raw;
  return str.split(",")[0].trim();
}

function normalizeOriginUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function isLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]") {
    return true;
  }
  // RFC1918 LAN IPs for local testing on phones/tablets
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * Pure origin allowlist evaluator for CORS.
 * Safe to unit test without Express or network state.
 */
export function isOriginAllowed(
  origin: string | undefined | null,
  opts: OriginCheckOptions = {}
): boolean {
  if (!origin || !origin.trim()) {
    // Same-origin / non-browser clients (curl, server-to-server, mobile webviews without Origin)
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin.trim());
  } catch {
    return false;
  }
  if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
    return false;
  }

  const normalizedOrigin = parsedOrigin.origin.toLowerCase();
  const originHost = parsedOrigin.host.toLowerCase();

  // Same-host request (handles reverse proxy X-Forwarded-Host cleanly)
  const reqHost = firstForwardedValue(opts.host).toLowerCase();
  if (reqHost && originHost === reqHost) {
    return true;
  }

  // Explicit allowlist from defaults + env + Railway domain
  const allowlist = new Set<string>();
  for (const def of DEFAULT_ALLOWED_ORIGINS) {
    const norm = normalizeOriginUrl(def);
    if (norm) allowlist.add(norm);
  }
  if (opts.railwayPublicDomain) {
    const cleanDomain = opts.railwayPublicDomain
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\/+$/, "");
    const norm = normalizeOriginUrl(`https://${cleanDomain}`);
    if (norm) allowlist.add(norm);
  }
  if (opts.allowedOriginsEnv) {
    for (const part of opts.allowedOriginsEnv.split(",")) {
      const norm = normalizeOriginUrl(part);
      if (norm) allowlist.add(norm);
    }
  }
  if (allowlist.has(normalizedOrigin)) {
    return true;
  }

  // Development / non-production allows localhost and local LAN IPs
  const isProd = String(opts.nodeEnv || "").trim().toLowerCase() === "production";
  if (!isProd && isLocalHostname(parsedOrigin.hostname)) {
    return true;
  }

  return false;
}

/**
 * Express CORS options delegate that rejects unknown cross-origin requests gracefully
 * without throwing HTTP 500.
 */
export function createCorsOptionsDelegate(): CorsOptionsDelegate<express.Request> {
  return (req, callback) => {
    const origin = req.headers.origin;
    const host = firstForwardedValue(req.headers["x-forwarded-host"] || req.get("host"));
    const proto = firstForwardedValue(req.headers["x-forwarded-proto"] || req.protocol);

    const allowed = isOriginAllowed(origin, {
      host,
      proto,
      nodeEnv: process.env.NODE_ENV,
      allowedOriginsEnv: process.env.ALLOWED_ORIGINS,
      railwayPublicDomain: process.env.RAILWAY_PUBLIC_DOMAIN,
    });

    callback(null, {
      origin: allowed,
      credentials: true,
    });
  };
}

/**
 * Standard defensive HTTP security headers for Express responses.
 */
export function securityHeadersMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

  const forwardedProto = firstForwardedValue(req.headers["x-forwarded-proto"]).toLowerCase();
  const isHttps = req.secure || forwardedProto === "https";
  if (process.env.NODE_ENV === "production" && isHttps) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }

  next();
}
