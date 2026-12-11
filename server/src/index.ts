import { config } from "./config.js";
import { openDb } from "./db.js";
import { createApp } from "./app.js";
import { warmup } from "./ingest/embed.js";

const db = openDb();
const { app, queue } = createApp(db);

app.listen(config.port, () => {
  console.log(`[server] listening on http://localhost:${config.port}`);
  if (!config.anthropicConfigured) console.warn("[server] ANTHROPIC_API_KEY is not set: uploads work, but answering questions will fail.");
  const resumed = queue.resume();
  if (resumed) console.log(`[server] resuming ${resumed} interrupted upload(s)`);
  // Load the embedding model in the background so the first upload/question isn't slow.
  warmup()
    .then(() => console.log("[server] embedding model ready"))
    .catch((e) => console.error("[server] embedding model failed to load:", e.message));
});
