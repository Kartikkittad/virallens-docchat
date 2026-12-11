import { Router, type NextFunction, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { nanoid } from "nanoid";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "./config.js";
import { HttpError } from "./lib/http.js";
import type { DB } from "./db.js";
import { now } from "./db.js";

const COOKIE = "session";
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(200),
});

function setSession(res: Response, userId: string) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: MAX_AGE_MS / 1000, algorithm: "HS256" });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    maxAge: MAX_AGE_MS,
    path: "/",
  });
}

/** Rejects unauthenticated requests. Every data route sits behind this and filters by req.userId. */
export function requireAuth(db: DB) {
  const exists = db.prepare("SELECT 1 FROM users WHERE id = ?");
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[COOKIE];
    if (!token) return next(new HttpError(401, "Please sign in."));
    try {
      const payload = jwt.verify(token, config.jwtSecret, { algorithms: ["HS256"] }) as { sub?: string };
      if (!payload.sub || !exists.get(payload.sub)) throw new Error("unknown user");
      req.userId = payload.sub;
      next();
    } catch {
      next(new HttpError(401, "Your session has expired. Please sign in again."));
    }
  };
}

export function authRouter(db: DB) {
  const r = Router();
  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: config.isTest ? 10_000 : 30, standardHeaders: true, legacyHeaders: false });

  // A fixed hash so a login for an unknown email costs the same time as a wrong password.
  const dummyHash = bcrypt.hashSync("not-a-real-password", 12);

  r.post("/signup", limiter, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
      throw new HttpError(409, "An account with this email already exists.");
    }
    const id = nanoid();
    const hash = await bcrypt.hash(password, 12);
    db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").run(id, email, hash, now());
    setSession(res, id);
    res.status(201).json({ user: { id, email } });
  });

  r.post("/login", limiter, async (req, res) => {
    const body = z.object({ email: z.string().trim().toLowerCase(), password: z.string() }).parse(req.body);
    const user = db.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").get(body.email) as
      | { id: string; email: string; password_hash: string }
      | undefined;
    const ok = await bcrypt.compare(body.password, user?.password_hash ?? dummyHash);
    if (!user || !ok) throw new HttpError(401, "Email or password is incorrect.");
    setSession(res, user.id);
    res.json({ user: { id: user.id, email: user.email } });
  });

  r.post("/logout", (_req, res) => {
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  r.get("/me", requireAuth(db), (req, res) => {
    const user = db.prepare("SELECT id, email FROM users WHERE id = ?").get(req.userId);
    res.json({ user, aiConfigured: config.anthropicConfigured });
  });

  return r;
}
