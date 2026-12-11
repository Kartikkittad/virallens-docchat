import express from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import fs from "node:fs/promises";
import path from "node:path";
import { authRouter, requireAuth } from "./auth.js";
import { config } from "./config.js";
import { checkpoint, type DB } from "./db.js";
import { HttpError, errorHandler } from "./lib/http.js";
import { IngestQueue } from "./ingest/pipeline.js";
import { invalidateIndex } from "./retrieval.js";
import { documentsRouter } from "./routes/documents.js";
import { chatRouter } from "./routes/chat.js";

export function createApp(db: DB, queue = new IngestQueue(db)) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(express.json({ limit: "200kb" }));
  app.use(cookieParser());

  // CSRF defence in depth on top of SameSite=Lax cookies: state-changing requests must come from our web origin.
  app.use((req, _res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.get("origin");
    if (origin && origin !== config.webOrigin && !config.isTest) return next(new HttpError(403, "Cross-origin request blocked."));
    next();
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.use("/api/auth", authRouter(db));

  const auth = requireAuth(db);
  app.use("/api/documents", auth, documentsRouter(db, queue));
  app.use("/api/conversations", auth, chatRouter(db));

  // "Delete my account": removes the user row (cascading to everything they own) and all their files.
  app.delete("/api/account", auth, async (req, res) => {
    const userId = req.userId!;
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    await fs.rm(path.join(config.uploadDir, userId), { recursive: true, force: true });
    invalidateIndex(userId);
    checkpoint(db);
    res.clearCookie("session", { path: "/" });
    res.json({ ok: true });
  });

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found.")));
  app.use(errorHandler);
  return { app, queue };
}
