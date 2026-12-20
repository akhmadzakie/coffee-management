import "dotenv/config";
import express from "express";
import compression from "compression";
import cors from "cors";
import path from "path";
import { createServer as createViteServer } from "vite";
import { ensureTables } from "./server/dbInit.ts";
import { createServerContext } from "./server/context.ts";
import { createCorsOptionsDelegate, securityHeadersMiddleware } from "./server/security.ts";
import { registerAuthRoutes } from "./server/routes/auth.ts";
import { registerSyncRoutes, registerGenericCrudRoutes } from "./server/routes/sync.ts";
import { registerAiRoutes } from "./server/routes/ai.ts";
import { registerPosRoutes } from "./server/routes/pos.ts";
import { registerKdsRoutes } from "./server/routes/kds.ts";
import { registerGoogleDriveRoutes } from "./server/routes/googleDrive.ts";
import { registerAdminRoutes } from "./server/routes/admin.ts";
import { registerGranularRoutes } from "./server/routes/granular.ts";

async function startServer() {
  const isDbConnected = await ensureTables();
  const ctx = createServerContext(isDbConnected);

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const PORT = Number(process.env.PORT) || 3000;

  app.use(securityHeadersMiddleware);
  app.use(compression({ threshold: 1024 }));
  app.use(cors(createCorsOptionsDelegate()));
  app.use(express.json({ limit: "50mb" }));

  // Rate limiting khusus endpoint sync
  app.use("/api/sync", ctx.syncLimiter);

  // Health check publik
  app.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      isDbConnected: ctx.isDbConnected,
      timestamp: new Date().toISOString(),
    });
  });

  // Feature flag modul operasional (POS & KDS nonaktif default kecuali ENABLE_POS/ENABLE_KDS=true)
  const POS_MODULE_ENABLED = process.env.ENABLE_POS === "true";
  const KDS_MODULE_ENABLED = process.env.ENABLE_KDS === "true";
  app.use("/api/pos", (_req, res, next) => {
    if (POS_MODULE_ENABLED) return next();
    return res.status(410).json({
      error: "Modul POS dinonaktifkan. Sistem ini hanya untuk kebutuhan management.",
    });
  });
  app.use("/api/kds", (_req, res, next) => {
    if (KDS_MODULE_ENABLED) return next();
    return res.status(410).json({
      error: "Modul KDS dinonaktifkan. Sistem ini hanya untuk kebutuhan management.",
    });
  });

  // Registrasi seluruh domain routes (urutan penting: generic CRUD terakhir agar tidak membayangi route spesifik)
  registerAuthRoutes(app, ctx);
  registerSyncRoutes(app, ctx);
  registerAiRoutes(app, ctx);
  registerPosRoutes(app, ctx);
  registerKdsRoutes(app, ctx);
  const driveBackup = registerGoogleDriveRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerGranularRoutes(app, ctx);
  registerGenericCrudRoutes(app, ctx);

  // Vite middleware for development (skip during isolated HTTP API tests unless SERVE_STATIC_IN_TEST=1)
  const isForceOfflineTest = process.env.FORCE_OFFLINE_TEST_MODE === "1";
  if (isForceOfflineTest && process.env.SERVE_STATIC_IN_TEST !== "1") {
    // No static/Vite middleware needed for API integration tests
  } else if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(
      express.static(distPath, {
        maxAge: "1d",
        setHeaders: (res, filePath) => {
          const normalized = filePath.replace(/\\/g, "/");
          const baseName = path.basename(normalized);
          if (normalized.includes("/assets/")) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          } else if (
            normalized.endsWith(".html") ||
            baseName === "sw.js" ||
            baseName === "manifest.json" ||
            baseName.startsWith("logo-") ||
            baseName === "favicon.png" ||
            baseName === "apple-touch-icon.png" ||
            baseName.startsWith("icon-")
          ) {
            res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
          }
        },
      })
    );
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT} at localhost and local network`);
  });

  // Scheduler backup otomatis Google Drive harian (cek setiap 15 menit pada jam WITA)
  if (!isForceOfflineTest) {
    driveBackup.startScheduler();
  }
}

startServer();
