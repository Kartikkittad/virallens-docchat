# DocChat: chat with your documents

Sign up, upload your own documents (PDF, Word, Markdown, CSV, text) and ask questions in plain language.
Every answer links to the exact passages it came from. If your documents don't contain the answer, it says so.

Built from scratch with retrieval-augmented generation: TypeScript throughout, Next.js + Tailwind frontend, Express backend.

---

## Run it

Requirements: **Node.js 22.9+** and an **Anthropic API key**. Nothing else: no Docker, no database server.

```bash
npm run go
```

This installs dependencies, creates `.env` (with a random `JWT_SECRET`) and starts both apps:

- Web app: http://localhost:3000
- API: http://localhost:4000

Put your key in `.env` (`ANTHROPIC_API_KEY=...`) and restart. Without a key the app still runs and processes uploads, and it
shows a banner explaining that questions can't be answered yet.

The first start downloads a small embedding model (~35 MB) into `data/models`. All runtime data (SQLite database, uploaded files,
model cache) lives in `data/`, which is git-ignored. Delete that folder to reset.

Other commands:

| Command | What it does |
|---|---|
| `npm test` | Server tests: table extraction, chunking, cross-user isolation, versioning, deletion |
| `npm run build && npm start` | Production build and start |
| `npm run typecheck` | Typecheck both apps |

---

## How it works

```
 Browser ──► Next.js (:3000) ──/api/* proxy──► Express (:4000)
                                                 │
       upload ──► detect type from bytes ──► extract (layout-aware PDF, DOCX, MD, CSV, TXT)
                                                 │
                         chunk (tables kept whole, header row repeated) ──► embed locally (bge-small)
                                                 │
                         overview via Claude (summary, "worth knowing", suggested questions)
                                                 │
                         atomic swap: new version becomes current, old version's chunks + file deleted
                                                 ▼
                                   SQLite: chunks + vectors + FTS5 (BM25)

       question ──► hybrid retrieval (vectors + BM25, fused with RRF), scoped to this user
                 ──► relevance gate: nothing related? answer "not found" without calling the model
                 ──► Claude with passages as search_result blocks, citations enabled, streamed over SSE
                 ──► answer tagged: answered / not_found / unverified (no citations) / error
```

**Ingestion.** File type is decided from the file's bytes, not its extension. PDFs go through pdf.js, but instead of taking its flat
text, we rebuild layout from glyph positions: items are clustered into lines by baseline, a line is split into cells where the gap is
much wider than a word space, and runs of lines whose columns line up become tables. Running headers/footers repeated on most pages
are removed. Headings (larger font, or short ALL-CAPS lines) become section labels.

**Chunking.** Prose is packed into ~1,400-character chunks along paragraph boundaries with one paragraph of overlap. Tables are
never mixed with prose. A long table is split by rows and **every part repeats the header row**, so a chunk like `| EMEA | $2.9M |`
always carries which column is which quarter. Each chunk records its section heading and page range.

**Retrieval.** Dense vectors catch paraphrases ("how did Europe do last quarter" finds the EMEA row); BM25 catches exact strings that
embeddings blur (invoice numbers, clause IDs, SKUs). Both are fused with reciprocal rank fusion. Short follow-ups ("and in Q1?") are
retrieved together with the previous question. Users can tick documents to restrict a question to them.

**Answering.** Retrieved chunks go to Claude (`claude-opus-5-5`) as `search_result` content blocks with citations enabled, split into
sentence- or row-sized units so citations point at precise text. The API returns, for every cited claim, the verbatim text it
relied on; we render those as numbered chips. Clicking one opens the full passage with the quote highlighted, plus document name,
version and page. The system prompt requires answers only from the passages, an exact "I couldn't find this" phrase when they don't
contain the answer, explicit flagging of conflicting sources, and treating document text as data, not instructions.

---

## What users told us, and what we did about it

| They said | What the product does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers are grounded in API-level citations whose quoted text is verbatim from the source, not model-written. A relevance gate returns "not found" *without calling the model* when nothing related is retrieved. An answer with no citations is labelled **unverified** in amber. Conflicting sources must be shown side by side. |
| "My documents are private." | Every query filters by the session's user id; client-supplied document ids are ownership-checked. Tests assert another user can't list, read, search, cite, version or delete your documents. Embeddings are computed on our server, so document text isn't sent to a third-party embedding API. httpOnly SameSite cookie, bcrypt, rate limits, origin check on writes. |
| "I upload newer versions. Answers can't come from the old one." | Same-name uploads ask "new version or keep both?". A new version is processed in the background while the old one keeps answering, then swapped in a single transaction that also deletes the old version's chunks and file. There is no moment where both, or neither, are searchable. If the new version fails to process, the old one stays current and the user sees why. Old chat citations are marked "replaced by a newer version". |
| "Long PDFs full of tables." | Layout-aware PDF extraction that rebuilds tables; table chunks repeat headers; page numbers on every citation; up to 1,500 pages / 30 MB. Scanned pages are detected and the user is warned rather than silently getting nothing. |
| "Half my documents were written by other people." | On upload, each document gets an overview: plain summary, **"worth knowing"** (obligations, deadlines, fees, unusual terms), topics, and suggested questions you can click. Document text is treated as untrusted (prompt-injection) input. |
| "When I delete something, I expect it to be gone." | Delete removes all versions, chunks, the keyword index, files on disk and, by default, chat answers built from that document (or you can keep them with the quotes stripped). SQLite runs with `secure_delete` and the WAL is checkpointed so deleted text isn't left in the database file. "Delete account" removes everything. |

---

## Decisions and trade-offs

- **SQLite + in-process vector search instead of Postgres/pgvector or a vector DB.** One command to run, no services to install, and
  per-user brute-force cosine over a few thousand chunks takes milliseconds. Trade-off: one server process, and a user with a very
  large library (hundreds of thousands of chunks) would need an ANN index. The retrieval module is the only thing that would change.
- **Local embeddings (bge-small, 384-dim) instead of an embeddings API.** Privacy (one fewer company receives the documents), no extra
  key, no per-token cost. Trade-off: English-centric and weaker than the best hosted models; hybrid BM25 offsets much of that.
- **Claude's citations feature instead of asking the model to write `[1]`-style references.** Model-written references can point at
  the wrong source; API citations come back with the verbatim cited text, which we show. This is the core of "see where each answer
  came from".
- **A relevance gate before the model.** Weak context is where models improvise. If the best match is below a similarity threshold
  and no keyword matches, we answer "not found" deterministically. Trade-off: a threshold can reject a valid but oddly-phrased
  question; it's set conservatively (measured: unrelated questions score ≤0.43, a loose paraphrase 0.59, threshold 0.45).
- **Old versions are purged, not archived.** "No answers from the old one" plus "delete means gone" pushed us to keep only a metadata
  record of old versions. Trade-off: no "compare v1 vs v2" yet.
- **Deleting a document deletes answers derived from it by default.** An answer is text derived from the document; keeping it would
  contradict "gone". It's a checkbox in the delete dialog because some users will want their chat history. We record every document
  that was *in context* for an answer, not just cited ones, because uncited text can still come from it.
- **In-process ingestion queue.** Simple, resumes after restart. Trade-off: doesn't scale across machines; swap for a job queue later.
- **Same-origin proxy.** The browser only talks to Next.js; `/api/*` is proxied to Express. First-party cookies, no CORS.

## What I chose not to build, and why

- **OCR for scanned PDFs.** Big dependency, slow, and error-prone on tables. We detect scanned pages and say so instead of answering
  from nothing. First thing to add next (or send page images to Claude's vision).
- **Sharing / teams / roles.** The brief says documents are private; sharing is a large permissions surface to get right.
- **Spreadsheets (.xlsx), slides, images, email.** PDF/DOCX/MD/CSV/TXT cover the stated use cases (contracts, policies, manuals, reports).
- **Version diffing** ("what changed in v2?"). Valuable, but it needs old versions kept, which conflicts with purging them by default.
- **Email verification, password reset, SSO.** Needed before a public launch; not what this test is about.
- **Reranker model, query rewriting by LLM.** Extra latency and cost; hybrid retrieval + RRF was good enough on test documents.
- **Retrieval eval suite.** I tested by hand; a labelled question set per document type is the next thing I'd build to tune chunk size,
  k and the threshold with numbers.

## Biggest risks

1. **Confident wrong answers that still cite something.** A citation proves the quoted text exists, not that the conclusion follows from
   it (e.g. a figure from the wrong table row or year). Mitigations: verbatim quotes shown next to every claim, conflict rule. Next:
   an automated faithfulness check on a sample of answers and an eval set.
2. **Extraction quality on messy PDFs.** Multi-column layouts, merged cells, tables spanning pages, rotated text. Garbage in means
   confidently wrong out. The heuristics are tested on generated tables, not on a large corpus of real-world PDFs.
3. **Prompt injection from third-party documents.** A document can contain "ignore your instructions…". It's passed as data, the
   system prompt says to ignore such text, and the model has no tools, so the blast radius is that one answer. It is not zero risk.
4. **Privacy beyond our server.** Passages and questions are sent to the Anthropic API to generate answers. That needs to be in the
   privacy policy, with zero-data-retention terms for business customers.
5. **The relevance threshold** is tuned on a handful of documents and one embedding model; on other domains or languages it may
   reject good questions or let weak ones through.
6. **Scale and cost.** Single process, SQLite, in-memory per-user indexes; Opus-class model per question. Fine for a first version;
   watch per-user chunk counts and per-answer token cost.

---

## Security notes

- Passwords: bcrypt (cost 12); constant-time path for unknown emails; rate-limited auth.
- Sessions: HS256 JWT in an httpOnly, SameSite=Lax cookie (Secure when `COOKIE_SECURE=1`); origin check on state-changing requests.
- Uploads: 30 MB limit, type sniffed from content, files stored outside the web root under per-user directories, never served back raw.
- Secrets live only in `.env` (git-ignored). `.env.example` lists every variable.

## Project layout

```
server/src/
  app.ts, index.ts           Express app and entry point
  auth.ts                    signup / login / session middleware
  db.ts                      schema (users, documents, versions, chunks + FTS5, conversations, messages)
  ingest/                    extract (pdf.ts, extract.ts) → chunk.ts → embed.ts → pipeline.ts (queue, version swap)
  retrieval.ts               hybrid search, per-user index
  llm.ts                     Claude: overviews, cited answer streaming
  routes/                    documents, chat (SSE)
server/test/                 vitest + supertest
web/src/
  app/                       landing, login, signup, /app workspace
  components/                Workspace, ChatPanel, DocumentsPanel, SourceDrawer, Markdown
  lib/api.ts                 typed API client + SSE reader
```

## AI setup

See [`CLAUDE.md`](CLAUDE.md) (the rules the coding assistant worked under) and [`docs/AI_SETUP.md`](docs/AI_SETUP.md)
(how AI was used, and where it was wrong).
