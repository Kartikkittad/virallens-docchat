import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { checkpoint, now, type DB } from "../db.js";
import { generateOverview } from "../llm.js";
import { invalidateIndex } from "../retrieval.js";
import { chunkBlocks, renderRow } from "./chunk.js";
import { embedTexts, toBlob } from "./embed.js";
import { extract, type FileKind } from "./extract.js";
import type { Block } from "./types.js";

export const filePath = (userId: string, versionId: string) => path.join(config.uploadDir, userId, versionId);

export async function removeFile(userId: string, versionId: string) {
  await fs.rm(filePath(userId, versionId), { force: true });
}

function plainText(blocks: Block[]): string {
  let page: number | undefined;
  const out: string[] = [];
  for (const b of blocks) {
    if (b.page && b.page !== page) out.push(`\n[page ${(page = b.page)}]`);
    if (b.kind === "heading") out.push(`\n## ${b.text}`);
    else if (b.kind === "text") out.push(b.text);
    else out.push(b.rows.map(renderRow).join("\n"));
  }
  return out.join("\n");
}

interface VersionRow {
  id: string;
  document_id: string;
  user_id: string;
  filename: string;
  mime: string;
  name: string;
}

/**
 * Process one uploaded version: extract -> chunk -> embed -> overview -> swap in as current.
 * The new version's chunks are written while it is still not current, then a single transaction
 * makes it current and deletes the previous version's chunks and file. Questions asked during
 * processing keep using the old version; there is never a moment where both or neither are searchable.
 */
export async function processVersion(db: DB, versionId: string) {
  const v = db
    .prepare(
      `SELECT v.id, v.document_id, v.user_id, v.filename, v.mime, d.name FROM versions v JOIN documents d ON d.id = v.document_id WHERE v.id = ?`,
    )
    .get(versionId) as VersionRow | undefined;
  if (!v) return;
  db.prepare("UPDATE versions SET status = 'processing', error = NULL WHERE id = ?").run(versionId);

  try {
    const buf = await fs.readFile(filePath(v.user_id, v.id));
    const extracted = await extract(v.mime as FileKind, buf, config.maxPdfPages);
    const chunks = chunkBlocks(extracted.blocks);
    if (!chunks.length) throw new Error("No readable text was found in this file.");

    const vectors = await embedTexts(
      chunks.map((c) => `Document: ${v.name}\n${c.heading ? `Section: ${c.heading}\n` : ""}${c.text}`),
    );

    const warnings = [...extracted.warnings];
    let overview: string | null = null;
    if (config.anthropicConfigured) {
      try {
        overview = JSON.stringify(await generateOverview(v.name, plainText(extracted.blocks)));
      } catch (e) {
        console.error("[ingest] overview failed", (e as Error).message);
        warnings.push("Couldn't generate an overview for this document. Questions still work.");
      }
    }

    const stillExists = () => !!db.prepare("SELECT 1 FROM versions WHERE id = ?").get(versionId);
    const insert = db.prepare(
      `INSERT INTO chunks (version_id, document_id, user_id, ord, page_start, page_end, heading, kind, text, embedding)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const superseded: string[] = [];
    db.transaction(() => {
      if (!stillExists()) return; // deleted while we were processing
      chunks.forEach((c, i) =>
        insert.run(v.id, v.document_id, v.user_id, c.ord, c.pageStart, c.pageEnd, c.heading, c.kind, c.text, toBlob(vectors[i])),
      );
      const old = db
        .prepare("SELECT id FROM versions WHERE document_id = ? AND id != ? AND status IN ('ready','superseded','failed')")
        .all(v.document_id, v.id) as { id: string }[];
      for (const o of old) {
        db.prepare("DELETE FROM chunks WHERE version_id = ?").run(o.id);
        superseded.push(o.id);
      }
      db.prepare(
        "UPDATE versions SET is_current = 0, status = CASE WHEN status = 'failed' THEN 'failed' ELSE 'superseded' END, overview = NULL WHERE document_id = ? AND id != ? AND status IN ('ready','superseded','failed')",
      ).run(v.document_id, v.id);
      db.prepare(
        `UPDATE versions SET status = 'ready', is_current = 1, page_count = ?, chunk_count = ?, overview = ?, warnings = ?, processed_at = ? WHERE id = ?`,
      ).run(extracted.pageCount, chunks.length, overview, JSON.stringify(warnings), now(), v.id);
      db.prepare("UPDATE documents SET updated_at = ? WHERE id = ?").run(now(), v.document_id);
    })();

    if (!stillExists()) {
      await removeFile(v.user_id, v.id);
      return;
    }
    // Superseded versions keep only their metadata (name, date, size) as a history record; content is purged.
    await Promise.all(superseded.map((id) => removeFile(v.user_id, id)));
    invalidateIndex(v.user_id);
    checkpoint(db);
  } catch (e) {
    const msg = (e as Error).message || "Processing failed.";
    console.error(`[ingest] ${v.filename}: ${msg}`);
    db.prepare("DELETE FROM chunks WHERE version_id = ?").run(versionId);
    db.prepare("UPDATE versions SET status = 'failed', error = ?, processed_at = ? WHERE id = ?").run(msg.slice(0, 500), now(), versionId);
    await removeFile(v.user_id, v.id);
  }
}

/** Single-worker in-process queue. Good enough for one server; swap for a real job queue to scale out. */
export class IngestQueue {
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  constructor(private db: DB) {}

  enqueue(versionId: string) {
    this.pending++;
    this.chain = this.chain
      .then(() => processVersion(this.db, versionId))
      .catch((e) => console.error("[ingest] unexpected", e))
      .finally(() => {
        this.pending--;
      });
    return this.chain;
  }

  get size() {
    return this.pending;
  }

  /** Resume work interrupted by a restart. */
  resume() {
    const rows = this.db.prepare("SELECT id FROM versions WHERE status IN ('queued','processing') ORDER BY created_at").all() as { id: string }[];
    for (const r of rows) this.enqueue(r.id);
    return rows.length;
  }

  idle() {
    return this.chain;
  }
}
