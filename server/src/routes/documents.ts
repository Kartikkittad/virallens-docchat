import { Router } from "express";
import multer from "multer";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import { z } from "zod";
import { config } from "../config.js";
import { checkpoint, now, type DB } from "../db.js";
import { HttpError } from "../lib/http.js";
import { detectKind } from "../ingest/extract.js";
import { filePath, removeFile, type IngestQueue } from "../ingest/pipeline.js";
import { invalidateIndex } from "../retrieval.js";

interface VersionRow {
  id: string;
  document_id: string;
  version: number;
  filename: string;
  size_bytes: number;
  status: string;
  error: string | null;
  page_count: number | null;
  chunk_count: number | null;
  overview: string | null;
  warnings: string | null;
  is_current: number;
  created_at: number;
  processed_at: number | null;
  sha256: string;
}

const publicVersion = (v: VersionRow) => ({
  id: v.id,
  version: v.version,
  filename: v.filename,
  sizeBytes: v.size_bytes,
  status: v.status,
  error: v.error,
  pageCount: v.page_count,
  chunkCount: v.chunk_count,
  isCurrent: !!v.is_current,
  overview: v.overview ? JSON.parse(v.overview) : null,
  warnings: v.warnings ? (JSON.parse(v.warnings) as string[]) : [],
  createdAt: v.created_at,
  processedAt: v.processed_at,
});

const baseName = (filename: string) => filename.replace(/\.[^.]+$/, "").trim() || filename;

/** Deletes a document everywhere: chunks, versions, original files, and (optionally) chat answers derived from it. */
export async function deleteDocument(db: DB, userId: string, documentId: string, purgeAnswers: boolean) {
  const doc = db.prepare("SELECT id FROM documents WHERE id = ? AND user_id = ?").get(documentId, userId);
  if (!doc) throw new HttpError(404, "Document not found.");
  const versions = db.prepare("SELECT id FROM versions WHERE document_id = ?").all(documentId) as { id: string }[];

  let removedAnswers = 0;
  db.transaction(() => {
    const derived = db
      .prepare(
        `SELECT m.id, m.conversation_id, m.created_at FROM messages m JOIN message_sources s ON s.message_id = m.id
         WHERE s.document_id = ? AND m.user_id = ?`,
      )
      .all(documentId, userId) as { id: string; conversation_id: string; created_at: number }[];
    if (purgeAnswers) {
      for (const m of derived) {
        // Remove the answer and the question that produced it.
        const q = db
          .prepare(
            "SELECT id FROM messages WHERE conversation_id = ? AND role = 'user' AND created_at <= ? ORDER BY created_at DESC LIMIT 1",
          )
          .get(m.conversation_id, m.created_at) as { id: string } | undefined;
        db.prepare("DELETE FROM messages WHERE id = ?").run(m.id);
        if (q) db.prepare("DELETE FROM messages WHERE id = ?").run(q.id);
        removedAnswers++;
      }
      db.prepare(
        "DELETE FROM conversations WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM messages WHERE conversation_id = conversations.id)",
      ).run(userId);
    } else {
      // Keep the answers but strip every quoted snippet that came from this document.
      for (const m of derived) {
        const row = db.prepare("SELECT citations FROM messages WHERE id = ?").get(m.id) as { citations: string | null };
        const cites = row.citations ? (JSON.parse(row.citations) as { documentId: string }[]) : [];
        const redacted = cites.map((c) =>
          c.documentId === documentId ? { ...c, citedText: "", documentName: "Deleted document", deleted: true } : c,
        );
        db.prepare("UPDATE messages SET citations = ? WHERE id = ?").run(JSON.stringify(redacted), m.id);
      }
      db.prepare("DELETE FROM message_sources WHERE document_id = ?").run(documentId);
    }
    db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(documentId, userId); // cascades versions + chunks (+ FTS via trigger)
  })();

  await Promise.all(versions.map((v) => removeFile(userId, v.id)));
  invalidateIndex(userId);
  checkpoint(db);
  return { removedAnswers };
}

export function documentsRouter(db: DB, queue: IngestQueue) {
  const r = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });

  r.get("/", (req, res) => {
    const docs = db
      .prepare("SELECT id, name, created_at, updated_at FROM documents WHERE user_id = ? ORDER BY updated_at DESC")
      .all(req.userId) as { id: string; name: string; created_at: number; updated_at: number }[];
    const versions = db
      .prepare("SELECT * FROM versions WHERE user_id = ? ORDER BY version DESC")
      .all(req.userId) as VersionRow[];
    const byDoc = new Map<string, VersionRow[]>();
    for (const v of versions) byDoc.set(v.document_id, [...(byDoc.get(v.document_id) ?? []), v]);
    res.json({
      documents: docs.map((d) => {
        const vs = byDoc.get(d.id) ?? [];
        return {
          id: d.id,
          name: d.name,
          createdAt: d.created_at,
          updatedAt: d.updated_at,
          current: vs.find((v) => v.is_current) ? publicVersion(vs.find((v) => v.is_current)!) : null,
          latest: vs[0] ? publicVersion(vs[0]) : null,
          versions: vs.map(publicVersion),
        };
      }),
      queue: queue.size,
    });
  });

  r.post("/", upload.single("file"), async (req, res) => {
    const file = req.file;
    if (!file) throw new HttpError(400, "No file uploaded.");
    const body = z
      .object({ documentId: z.string().max(64).optional(), mode: z.enum(["auto", "new", "version"]).default("auto") })
      .parse(req.body ?? {});
    // Multer decodes the multipart filename as latin1; restore UTF-8 names.
    const filename = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200);
    const kind = detectKind(filename, file.buffer);
    if (!kind) throw new HttpError(415, "Unsupported file type. Upload PDF, Word (.docx), Markdown, CSV or plain text.");
    const sha256 = createHash("sha256").update(file.buffer).digest("hex");
    const userId = req.userId!;

    let documentId = body.documentId;
    if (documentId) {
      const d = db.prepare("SELECT id FROM documents WHERE id = ? AND user_id = ?").get(documentId, userId);
      if (!d) throw new HttpError(404, "Document not found.");
    } else if (body.mode === "auto") {
      const existing = db
        .prepare("SELECT id, name FROM documents WHERE user_id = ? AND lower(name) = lower(?)")
        .get(userId, baseName(filename)) as { id: string; name: string } | undefined;
      if (existing) {
        // Same name as an existing document: let the user decide whether this is a new version.
        throw new HttpError(409, `You already have a document called "${existing.name}".`, "name_conflict", existing);
      }
    } else if (body.mode === "version") {
      throw new HttpError(400, "documentId is required to upload a new version.");
    }

    if (documentId) {
      const latest = db
        .prepare("SELECT sha256, version FROM versions WHERE document_id = ? AND status != 'failed' ORDER BY version DESC LIMIT 1")
        .get(documentId) as { sha256: string; version: number } | undefined;
      if (latest?.sha256 === sha256) throw new HttpError(409, "This file is identical to the latest version.", "duplicate");
    }

    const t = now();
    const versionId = nanoid();
    db.transaction(() => {
      if (!documentId) {
        documentId = nanoid();
        let name = baseName(filename);
        const taken = (n: string) => db.prepare("SELECT 1 FROM documents WHERE user_id = ? AND lower(name) = lower(?)").get(userId, n);
        for (let i = 2; taken(name); i++) name = `${baseName(filename)} (${i})`;
        db.prepare("INSERT INTO documents (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(documentId, userId, name, t, t);
      }
      const { n } = db.prepare("SELECT COALESCE(MAX(version), 0) + 1 AS n FROM versions WHERE document_id = ?").get(documentId) as { n: number };
      db.prepare(
        `INSERT INTO versions (id, document_id, user_id, version, filename, mime, size_bytes, sha256, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)`,
      ).run(versionId, documentId, userId, n, filename, kind, file.size, sha256, t);
      db.prepare("UPDATE documents SET updated_at = ? WHERE id = ?").run(t, documentId);
    })();

    await fs.mkdir(path.dirname(filePath(userId, versionId)), { recursive: true });
    await fs.writeFile(filePath(userId, versionId), file.buffer);
    void queue.enqueue(versionId);
    res.status(202).json({ documentId, versionId });
  });

  r.get("/:id", (req, res) => {
    const d = db.prepare("SELECT id, name, created_at, updated_at FROM documents WHERE id = ? AND user_id = ?").get(req.params.id, req.userId) as
      | { id: string; name: string; created_at: number; updated_at: number }
      | undefined;
    if (!d) throw new HttpError(404, "Document not found.");
    const vs = db.prepare("SELECT * FROM versions WHERE document_id = ? ORDER BY version DESC").all(d.id) as VersionRow[];
    res.json({ id: d.id, name: d.name, createdAt: d.created_at, updatedAt: d.updated_at, versions: vs.map(publicVersion) });
  });

  r.patch("/:id", (req, res) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(200) }).parse(req.body);
    const info = db.prepare("UPDATE documents SET name = ? WHERE id = ? AND user_id = ?").run(name, req.params.id, req.userId);
    if (!info.changes) throw new HttpError(404, "Document not found.");
    invalidateIndex(req.userId!);
    res.json({ ok: true });
  });

  /** Full text of a cited passage, so the user can read the source around a quote. */
  r.get("/:id/chunks/:chunkId", (req, res) => {
    const c = db
      .prepare(
        `SELECT c.id, c.text, c.heading, c.page_start, c.page_end, c.kind, v.version, v.is_current, d.name
         FROM chunks c JOIN versions v ON v.id = c.version_id JOIN documents d ON d.id = c.document_id
         WHERE c.id = ? AND c.document_id = ? AND c.user_id = ?`,
      )
      .get(Number(req.params.chunkId), req.params.id, req.userId) as
      | { id: number; text: string; heading: string | null; page_start: number | null; page_end: number | null; kind: string; version: number; is_current: number; name: string }
      | undefined;
    if (!c) throw new HttpError(410, "This passage is no longer available: the document was deleted or replaced by a newer version.");
    res.json({
      id: c.id,
      text: c.text,
      heading: c.heading,
      pageStart: c.page_start,
      pageEnd: c.page_end,
      kind: c.kind,
      version: c.version,
      isCurrent: !!c.is_current,
      documentName: c.name,
    });
  });

  r.delete("/:id", async (req, res) => {
    const purgeAnswers = req.query.purgeAnswers !== "0";
    const out = await deleteDocument(db, req.userId!, req.params.id, purgeAnswers);
    res.json({ ok: true, ...out });
  });

  return r;
}
