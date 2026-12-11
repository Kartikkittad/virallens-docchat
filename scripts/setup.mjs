// Creates .env from .env.example with a fresh random JWT secret. Never overwrites an existing .env.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

if (existsSync(".env")) {
  console.log(".env already exists, leaving it alone.");
} else {
  const env = readFileSync(".env.example", "utf8").replace(
    /^JWT_SECRET=.*$/m,
    `JWT_SECRET=${randomBytes(48).toString("hex")}`,
  );
  writeFileSync(".env", env);
  console.log("Created .env. Add your ANTHROPIC_API_KEY to it before chatting.");
}
