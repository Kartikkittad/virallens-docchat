import { Router, type Response } from "express";
import { nanoid } from "nanoid";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { config } from "../config.js";
import { now, type DB } from "../db.js";
import { HttpError } from "../lib/http.js";
import { NOT_FOUND, streamAnswer, type CitationOut, type HistoryTurn } from "../llm.js";
import { retrieve } from "../retrieval.js";

// Below this cosine similarity with no keyword overlap, nothing in the library is plausibly relevant:
// answer "not found" without calling the model rather than give it weak context to improvise from.
export const MIN_SIMILARITY = 0.45;

interface MessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: string | null;
  citations: string | null;
  created_at: number;
}

const publicMessage = (m: MessageRow) => ({
  id: m.id,
  role: m.role,
  content: m.content,
  status: m.status,
  citations: m.citations ? JSON.parse(m.citations) : [],
  createdAt: m.created_at,
});

function sse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function chatRouter(db: DB) {
  const r = Router();
  const askLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: config.isTest ? 10_000 : 20,
    keyGenerator: (req) => req.userId ?? "anon",
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "You're asking questions too quickly. Wait a moment and try again." },
  });

  const ownConversation = (id: string, userId: string) => {
    const c = db.prepare("SELECT id, title FROM conversations WHERE id = ? AND user_id = ?").get(id, userId);
    if (!c) throw new HttpError(404, "Conversation not found.");
    return c as { id: string; title: string };
  };

  r.get("/", (req, res) => {
    const rows = db
      .prepare("SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200")
      .all(req.userId) as { id: string; title: string; created_at: number; updated_at: number }[];
    res.json({ conversations: rows.map((c) => ({ id: c.id, title: c.title, createdAt: c.created_at, updatedAt: c.updated_at })) });
  });

  r.post("/", (req, res) => {
    const id = nanoid();
    const t = now();
    db.prepare("INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, req.userId, "New chat", t, t);
    res.status(201).json({ id, title: "New chat", createdAt: t, updatedAt: t });
  });

  r.get("/:id", (req, res) => {
    const c = ownConversation(req.params.id, req.userId!);
    const msgs = db
      .prepare("SELECT id, role, content, status, citations, created_at FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at, rowid")
      .all(c.id, req.userId) as MessageRow[];
    // Flag citations whose passage no longer exists (document deleted or replaced by a newer version).
    const live = new Set(
      (
        db
          .prepare("SELECT c.id FROM chunks c JOIN versions v ON v.id = c.version_id WHERE c.user_id = ? AND v.is_current = 1")
          .all(req.userId) as { id: number }[]
      ).map((r) => r.id),
    );
    const messages = msgs.map(publicMessage).map((m) => ({
      ...m,
      citations: (m.citations as { chunkId: number }[]).map((ct) => ({ ...ct, stale: !live.has(ct.chunkId) })),
    }));
    res.json({ ...c, messages });
  });

  r.delete("/:id", (req, res) => {
    ownConversation(req.params.id, req.userId!);
    db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(req.params.id, req.userId);
    res.json({ ok: true });
  });

  r.post("/:id/messages", askLimiter, async (req, res) => {
    const userId = req.userId!;
    const conv = ownConversation(req.params.id, userId);
    const body = z
      .object({
        question: z.string().trim().min(1, "Ask a question.").max(4000, "Question is too long (max 4000 characters)."),
        documentIds: z.array(z.string().max(64)).max(200).optional(),
      })
      .parse(req.body);

    // Validate the document filter against ownership so it can never widen scope.
    let documentIds = body.documentIds?.length ? body.documentIds : undefined;
    if (documentIds) {
      const owned = new Set(
        (db.prepare("SELECT id FROM documents WHERE user_id = ?").all(userId) as { id: string }[]).map((d) => d.id),
      );
      documentIds = documentIds.filter((id) => owned.has(id));
      if (!documentIds.length) throw new HttpError(400, "None of the selected documents exist.");
    }

    const history = (
      db
        .prepare(
          "SELECT role, content, status FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 6",
        )
        .all(conv.id, userId) as { role: "user" | "assistant"; content: string; status: string | null }[]
    )
      .reverse()
      .filter((m) => m.status !== "error");
    // The API needs alternating turns starting with a user turn.
    while (history.length && history[0].role !== "user") history.shift();
    const turns: HistoryTurn[] = history.map((h) => ({ role: h.role, content: h.content.replace(/\[\d+\]/g, "") }));

    const userMsgId = nanoid();
    const t = now();
    db.prepare("INSERT INTO messages (id, conversation_id, user_id, role, content, created_at) VALUES (?, ?, ?, 'user', ?, ?)").run(
      userMsgId,
      conv.id,
      userId,
      body.question,
      t,
    );
    if (conv.title === "New chat") {
      db.prepare("UPDATE conversations SET title = ? WHERE id = ?").run(body.question.slice(0, 80), conv.id);
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    sse(res, "start", { userMessageId: userMsgId });

    const abort = new AbortController();
    res.on("close", () => abort.abort());

    const save = (content: string, status: string, citations: CitationOut[], sourceDocs: string[]) => {
      const id = nanoid();
      const at = Math.max(now(), t + 1);
      db.transaction(() => {
        db.prepare(
          "INSERT INTO messages (id, conversation_id, user_id, role, content, status, citations, created_at) VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?)",
        ).run(id, conv.id, userId, content, status, JSON.stringify(citations), at);
        for (const d of new Set(sourceDocs)) db.prepare("INSERT OR IGNORE INTO message_sources (message_id, document_id) VALUES (?, ?)").run(id, d);
        db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(at, conv.id);
      })();
      return { id, role: "assistant", content, status, citations, createdAt: at };
    };

    try {
      const ready = db
        .prepare("SELECT COUNT(*) AS n FROM versions WHERE user_id = ? AND is_current = 1 AND status = 'ready'")
        .get(userId) as { n: number };
      if (!ready.n) {
        const msg = "You don't have any processed documents yet. Upload a document first, then ask about it.";
        sse(res, "text", { text: msg });
        sse(res, "done", { message: save(msg, "not_found", [], []) });
        return res.end();
      }

      // Short follow-ups ("and in 2023?") are retrieved together with the previous question.
      const lastQ = [...turns].reverse().find((h) => h.role === "user")?.content;
      const words = body.question.split(/\s+/).length;
      const retrievalQuery = lastQ && words < 12 ? `${lastQ}\n${body.question}` : body.question;
      const found = await retrieve(db, userId, retrievalQuery, { k: 8, documentIds });
      sse(res, "retrieved", { count: found.chunks.length, searched: found.searchedChunks });

      if (!found.chunks.length || (found.bestSimilarity < MIN_SIMILARITY && found.keywordHits === 0)) {
        const msg = `${NOT_FOUND} Nothing in ${documentIds ? "the selected documents" : "your documents"} looks related to this question.`;
        sse(res, "text", { text: msg });
        sse(res, "done", { message: save(msg, "not_found", [], []) });
        return res.end();
      }

      if (!config.anthropicConfigured) throw new HttpError(503, "The server has no ANTHROPIC_API_KEY configured, so it can't answer questions.");

      let final: { content: string; citations: CitationOut[]; stopReason: string | null } | null = null;
      for await (const ev of streamAnswer(body.question, found.chunks, turns, abort.signal)) {
        if (ev.type === "text") sse(res, "text", { text: ev.text });
        else if (ev.type === "citation") sse(res, "citation", ev.citation);
        else final = ev;
      }
      if (!final) throw new Error("No answer produced.");

      let status: string;
      let content = final.content;
      if (final.stopReason === "refusal") {
        status = "error";
        content = content || "This request couldn't be answered.";
      } else if (content.startsWith(NOT_FOUND)) status = "not_found";
      else if (!final.citations.length) status = "unverified"; // the model answered without pointing to any source
      else status = "answered";
      if (final.stopReason === "max_tokens") content += "\n\n(Answer was cut off because it was too long.)";

      // Record every document that was in context, not only cited ones: uncited text can still have come from it.
      const message = save(content, status, final.citations, found.chunks.map((c) => c.documentId));
      sse(res, "done", { message });
      res.end();
    } catch (e) {
      if (abort.signal.aborted) {
        return;
      }
      const msg = e instanceof HttpError ? e.message : "Something went wrong while answering. Please try again.";
      console.error("[chat]", e);
      const message = save(msg, "error", [], []);
      sse(res, "error", { error: msg, message });
      res.end();
    }
  });

  return r;
}
