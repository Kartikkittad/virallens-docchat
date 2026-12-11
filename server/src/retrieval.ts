import type { DB } from "./db.js";
import { dot, embedQuery, fromBlob } from "./ingest/embed.js";

export interface RetrievedChunk {
  chunkId: number;
  documentId: string;
  versionId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  kind: "text" | "table";
  text: string;
  score: number;
}

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  bestSimilarity: number;
  keywordHits: number;
  searchedChunks: number;
}

// Per-user in-memory vector index, rebuilt lazily from SQLite after any change to that user's documents.
interface Index {
  ids: Int32Array;
  docIds: string[];
  vecs: Float32Array[];
}
const cache = new Map<string, Index>();
export function invalidateIndex(userId: string) {
  cache.delete(userId);
}

function loadIndex(db: DB, userId: string): Index {
  let idx = cache.get(userId);
  if (idx) return idx;
  // Only chunks of the *current* version of each document are searchable. Old versions are excluded here
  // and their chunks are also deleted once a newer version is ready.
  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, c.embedding FROM chunks c
       JOIN versions v ON v.id = c.version_id
       WHERE c.user_id = ? AND v.user_id = ? AND v.is_current = 1 AND v.status = 'ready'`,
    )
    .all(userId, userId) as { id: number; document_id: string; embedding: Buffer }[];
  idx = { ids: Int32Array.from(rows.map((r) => r.id)), docIds: rows.map((r) => r.document_id), vecs: rows.map((r) => fromBlob(r.embedding)) };
  cache.set(userId, idx);
  return idx;
}

const STOP = new Set(
  "a an and are as at be but by can do does for from has have how i if in is it its me my of on or our so that the their them there these this to was we what when where which who why will with you your about into than then they also any all".split(
    " ",
  ),
);

export function ftsQuery(q: string): string | null {
  const toks = [...new Set((q.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'.-]*/gu) ?? []).map((t) => t.replace(/['.-]+$/, "")))]
    .filter((t) => t.length > 1 && !STOP.has(t))
    .slice(0, 16);
  if (!toks.length) return null;
  return toks.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

const RRF_K = 60;

/**
 * Hybrid retrieval: dense vectors catch paraphrases ("quit" ~ "termination"), BM25 catches exact terms
 * the embedding model blurs (invoice numbers, clause IDs, product codes). Ranks are fused with RRF.
 * Every query is scoped to userId in SQL; there is no code path that searches across users.
 */
export async function retrieve(
  db: DB,
  userId: string,
  query: string,
  opts: { k?: number; documentIds?: string[] } = {},
): Promise<RetrievalResult> {
  const k = opts.k ?? 8;
  const filter = opts.documentIds?.length ? new Set(opts.documentIds) : null;
  const idx = loadIndex(db, userId);
  if (!idx.ids.length) return { chunks: [], bestSimilarity: 0, keywordHits: 0, searchedChunks: 0 };

  const qv = await embedQuery(query);
  const dense: { id: number; s: number }[] = [];
  for (let i = 0; i < idx.ids.length; i++) {
    if (filter && !filter.has(idx.docIds[i])) continue;
    dense.push({ id: idx.ids[i], s: dot(qv, idx.vecs[i]) });
  }
  dense.sort((a, b) => b.s - a.s);
  const denseTop = dense.slice(0, 40);

  let sparse: { id: number }[] = [];
  const fq = ftsQuery(query);
  if (fq) {
    try {
      sparse = db
        .prepare(
          `SELECT c.id, c.document_id FROM chunks_fts f
           JOIN chunks c ON c.id = f.rowid
           JOIN versions v ON v.id = c.version_id
           WHERE chunks_fts MATCH ? AND c.user_id = ? AND v.is_current = 1 AND v.status = 'ready'
           ORDER BY bm25(chunks_fts) LIMIT 40`,
        )
        .all(fq, userId)
        .filter((r) => !filter || filter.has((r as { document_id: string }).document_id)) as { id: number }[];
    } catch {
      sparse = [];
    }
  }

  const fused = new Map<number, number>();
  denseTop.forEach((d, r) => fused.set(d.id, (fused.get(d.id) ?? 0) + 1 / (RRF_K + r + 1)));
  sparse.forEach((d, r) => fused.set(d.id, (fused.get(d.id) ?? 0) + 1 / (RRF_K + r + 1)));
  const top = [...fused].sort((a, b) => b[1] - a[1]).slice(0, k);
  if (!top.length) return { chunks: [], bestSimilarity: denseTop[0]?.s ?? 0, keywordHits: 0, searchedChunks: dense.length };

  const placeholders = top.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT c.id, c.document_id, c.version_id, c.page_start, c.page_end, c.heading, c.kind, c.text, d.name, v.version
       FROM chunks c JOIN versions v ON v.id = c.version_id JOIN documents d ON d.id = c.document_id
       WHERE c.user_id = ? AND c.id IN (${placeholders})`,
    )
    .all(userId, ...top.map(([id]) => id)) as {
    id: number;
    document_id: string;
    version_id: string;
    page_start: number | null;
    page_end: number | null;
    heading: string | null;
    kind: "text" | "table";
    text: string;
    name: string;
    version: number;
  }[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const chunks = top
    .map(([id, score]) => {
      const r = byId.get(id);
      if (!r) return null;
      return {
        chunkId: r.id,
        documentId: r.document_id,
        versionId: r.version_id,
        documentName: r.name,
        version: r.version,
        pageStart: r.page_start,
        pageEnd: r.page_end,
        heading: r.heading,
        kind: r.kind,
        text: r.text,
        score,
      } satisfies RetrievedChunk;
    })
    .filter((c): c is RetrievedChunk => c !== null);

  return { chunks, bestSimilarity: denseTop[0]?.s ?? 0, keywordHits: sparse.length, searchedChunks: dense.length };
}
