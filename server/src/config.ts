import path from "node:path";
import { randomBytes } from "node:crypto";

const isTest = process.env.NODE_ENV === "test" || !!process.env.VITEST;
const isProd = process.env.NODE_ENV === "production";

function jwtSecret(): string {
  const s = process.env.JWT_SECRET;
  if (s && s.length >= 32) return s;
  if (isProd) throw new Error("JWT_SECRET must be set (32+ chars) in production. Run `npm run setup`.");
  if (!isTest) console.warn("[config] JWT_SECRET missing or short; using a random per-process secret (sessions reset on restart).");
  return randomBytes(48).toString("hex");
}

// Resolve relative DATA_DIR against the repo root (one level above server/), so dev and prod agree.
const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const dataDir = path.resolve(repoRoot, process.env.DATA_DIR ?? "./data");

export const config = {
  isProd,
  isTest,
  port: Number(process.env.PORT ?? 4000),
  webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:3000",
  jwtSecret: jwtSecret(),
  cookieSecure: process.env.COOKIE_SECURE === "1",
  dataDir,
  uploadDir: path.join(dataDir, "uploads"),
  modelCacheDir: path.join(dataDir, "models"),
  dbPath: process.env.DB_PATH ?? path.join(dataDir, "app.db"),
  anthropicConfigured: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
  chatModel: process.env.CHAT_MODEL ?? "claude-opus-5-5",
  maxUploadBytes: 30 * 1024 * 1024,
  maxPdfPages: 1500,
};
