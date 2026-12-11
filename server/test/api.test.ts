import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import request from "supertest";
import type { Express } from "express";

// Deterministic stand-in for the ONNX model: hashed bag-of-words vectors. Keeps tests fast and offline.
vi.mock("../src/ingest/embed.js", async (orig) => {
  const real = await orig<typeof import("../src/ingest/embed.js")>();
  const vec = (t: string) => {
    const v = new Float32Array(real.EMBED_DIM);
    for (const w of t.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      let h = 0;
      for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % real.EMBED_DIM] += 1;
    }
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  };
  return {
    ...real,
    embedTexts: async (ts: string[]) => ts.map(vec),
    embedQuery: async (q: string) => vec(q),
    warmup: async () => {},
  };
});

const { openDb } = await import("../src/db.js");
const { createApp } = await import("../src/app.js");
const { retrieve } = await import("../src/retrieval.js");
const { filePath } = await import("../src/ingest/pipeline.js");
const { textPdf } = await import("./fixtures.js");

const db = openDb(":memory:");
let app: Express;
let queue: import("../src/ingest/pipeline.js").IngestQueue;

async function signup(email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/signup").send({ email, password: "correct horse battery" });
  expect(res.status).toBe(201);
  return { agent, userId: res.body.user.id as string };
}

async function upload(agent: ReturnType<typeof request.agent>, name: string, body: Buffer, fields: Record<string, string> = {}) {
  let req = agent.post("/api/documents");
  for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
  const res = await req.attach("file", body, name);
  await queue.idle();
  return res;
}

beforeAll(() => {
  ({ app, queue } = createApp(db));
});

describe("auth", () => {
  it("rejects unauthenticated access and bad credentials", async () => {
    expect((await request(app).get("/api/documents")).status).toBe(401);
    await signup("auth@example.com");
    const bad = await request(app).post("/api/auth/login").send({ email: "auth@example.com", password: "wrong password" });
    expect(bad.status).toBe(401);
    const dup = await request(app).post("/api/auth/signup").send({ email: "AUTH@example.com", password: "another password" });
    expect(dup.status).toBe(409);
  });
});

describe("privacy between users", () => {
  it("never exposes one user's documents, passages or search results to another", async () => {
    const alice = await signup("alice@example.com");
    const bob = await signup("bob@example.com");
    const up = await upload(alice.agent, "salaries.txt", Buffer.from("Alice confidential: the CEO salary is 950000 dollars per year."));
    expect(up.status).toBe(202);
    const docId = up.body.documentId;

    const list = await alice.agent.get("/api/documents");
    expect(list.body.documents[0].current.status).toBe("ready");
    const chunkId = (db.prepare("SELECT id FROM chunks WHERE document_id = ?").get(docId) as { id: number }).id;

    expect((await bob.agent.get("/api/documents")).body.documents).toEqual([]);
    expect((await bob.agent.get(`/api/documents/${docId}`)).status).toBe(404);
    expect((await bob.agent.get(`/api/documents/${docId}/chunks/${chunkId}`)).status).toBe(410);
    expect((await bob.agent.delete(`/api/documents/${docId}`)).status).toBe(404);
    expect((await bob.agent.post("/api/documents").field("documentId", docId).attach("file", Buffer.from("x"), "a.txt")).status).toBe(404);

    const bobSearch = await retrieve(db, bob.userId, "CEO salary 950000");
    expect(bobSearch.chunks).toHaveLength(0);
    const aliceSearch = await retrieve(db, alice.userId, "CEO salary");
    expect(aliceSearch.chunks[0].text).toContain("950000");

    // Bob can't smuggle Alice's document id into the chat filter either.
    const conv = await bob.agent.post("/api/conversations");
    const ask = await bob.agent.post(`/api/conversations/${conv.body.id}/messages`).send({ question: "CEO salary?", documentIds: [docId] });
    expect(ask.status).toBe(400);
    // ...or read her conversations.
    const aliceConv = await alice.agent.post("/api/conversations");
    expect((await bob.agent.get(`/api/conversations/${aliceConv.body.id}`)).status).toBe(404);
  });
});

describe("versions", () => {
  it("answers only from the newest version once it is ready, and purges the old one", async () => {
    const { agent, userId } = await signup("versions@example.com");
    const v1 = await upload(agent, "policy.txt", Buffer.from("Refund window: customers may return items within 14 days."));
    const docId = v1.body.documentId;

    // Same name again: the server asks instead of guessing.
    const clash = await upload(agent, "policy.txt", Buffer.from("Refund window: customers may return items within 30 days."));
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("name_conflict");

    const v2 = await upload(agent, "policy.txt", Buffer.from("Refund window: customers may return items within 30 days."), { documentId: docId, mode: "version" });
    expect(v2.status).toBe(202);

    const hits = await retrieve(db, userId, "refund window days");
    expect(hits.chunks.map((c) => c.text).join(" ")).toContain("30 days");
    expect(hits.chunks.map((c) => c.text).join(" ")).not.toContain("14 days");
    expect(hits.chunks[0].version).toBe(2);

    const v1Row = db.prepare("SELECT status, is_current, overview FROM versions WHERE id = ?").get(v1.body.versionId) as Record<string, unknown>;
    expect(v1Row).toMatchObject({ status: "superseded", is_current: 0, overview: null });
    expect(db.prepare("SELECT COUNT(*) n FROM chunks WHERE version_id = ?").get(v1.body.versionId)).toEqual({ n: 0 });
    expect(fs.existsSync(filePath(userId, v1.body.versionId))).toBe(false);

    const dupe = await upload(agent, "policy.txt", Buffer.from("Refund window: customers may return items within 30 days."), { documentId: docId, mode: "version" });
    expect(dupe.body.code).toBe("duplicate");
  });

  it("keeps the old version searchable if the new upload fails", async () => {
    const { agent, userId } = await signup("failing@example.com");
    const v1 = await upload(agent, "manual.txt", Buffer.from("The boiler pressure should be 1.5 bar."));
    // A blank PDF has no text: processing fails.
    const bad = await upload(agent, "manual.pdf", await textPdf([""]), { documentId: v1.body.documentId, mode: "version" });
    expect(bad.status).toBe(202);
    const row = db.prepare("SELECT status, error FROM versions WHERE id = ?").get(bad.body.versionId) as { status: string; error: string };
    expect(row.status).toBe("failed");
    expect(row.error).toMatch(/scanned|text/i);
    const hits = await retrieve(db, userId, "boiler pressure");
    expect(hits.chunks[0].text).toContain("1.5 bar");
  });
});

describe("deletion", () => {
  it("removes the document, its passages, its file, its search index entries and answers derived from it", async () => {
    const { agent, userId } = await signup("delete@example.com");
    const up = await upload(agent, "secret-plan.txt", Buffer.from("Project Nightingale launches on 4 March with a budget of 2 million."));
    const { documentId, versionId } = up.body;

    // Simulate an earlier answer that drew on this document.
    const conv = (await agent.post("/api/conversations")).body.id;
    db.prepare("INSERT INTO messages (id, conversation_id, user_id, role, content, created_at) VALUES ('q1', ?, ?, 'user', 'When is launch?', 1)").run(conv, userId);
    db.prepare(
      "INSERT INTO messages (id, conversation_id, user_id, role, content, status, citations, created_at) VALUES ('a1', ?, ?, 'assistant', 'It launches on 4 March.[1]', 'answered', '[]', 2)",
    ).run(conv, userId);
    db.prepare("INSERT INTO message_sources (message_id, document_id) VALUES ('a1', ?)").run(documentId);

    const del = await agent.delete(`/api/documents/${documentId}`);
    expect(del.body).toMatchObject({ ok: true, removedAnswers: 1 });

    expect(db.prepare("SELECT COUNT(*) n FROM chunks WHERE document_id = ?").get(documentId)).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM versions WHERE document_id = ?").get(documentId)).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM chunks_fts WHERE chunks_fts MATCH 'nightingale'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) n FROM messages WHERE id IN ('q1','a1')").get()).toEqual({ n: 0 });
    expect(fs.existsSync(filePath(userId, versionId))).toBe(false);
    expect((await retrieve(db, userId, "Nightingale launch budget")).chunks).toHaveLength(0);
  });

  it("deleting an account removes everything the user owned", async () => {
    const { agent, userId } = await signup("leaving@example.com");
    await upload(agent, "notes.txt", Buffer.from("Personal notes about my tax return."));
    expect((await agent.delete("/api/account")).status).toBe(200);
    for (const t of ["documents", "versions", "chunks", "conversations", "messages"]) {
      expect(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(userId)).toEqual({ n: 0 });
    }
    expect((await agent.get("/api/documents")).status).toBe(401);
  });
});

describe("answering", () => {
  it("says it can't find an answer instead of guessing when nothing is relevant", async () => {
    const { agent } = await signup("chat@example.com");
    await upload(agent, "garden.txt", Buffer.from("Tomatoes need full sun and regular watering."));
    const conv = (await agent.post("/api/conversations")).body.id;
    const res = await agent.post(`/api/conversations/${conv}/messages`).send({ question: "What is the quarterly EBITDA margin?" });
    expect(res.text).toContain("event: done");
    expect(res.text).toContain("couldn't find this in your documents");
    const saved = (await agent.get(`/api/conversations/${conv}`)).body.messages;
    expect(saved.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
    expect(saved[1].status).toBe("not_found");
  });
});
