# CLAUDE.md

Guidance for AI coding assistants working in this repo.

## What this is
"Chat with your documents": users sign up, upload documents, and ask questions answered by RAG with citations.
TypeScript everywhere. `web/` is Next.js (App Router) + Tailwind; `server/` is Express 5 + SQLite (better-sqlite3).

## Commands
- `npm run go` — install, create `.env`, start both apps (web :3000, API :4000)
- `npm test` — server tests (vitest). Run after any server change.
- `npm run typecheck`, `npx -w web eslint src`
- `npm run build`

## Non-negotiable product rules
These come straight from user research. Don't trade them away for convenience.
1. **Tenant isolation.** Every query on user data filters by `user_id` from the session (`req.userId`), never from the request body.
   A document id from the client is checked for ownership before use. Add a test in `server/test/api.test.ts` for any new data route.
2. **Grounded answers only.** The model sees only retrieved passages as `search_result` blocks with citations enabled. Don't add
   outside-knowledge fallbacks. If nothing relevant is retrieved, say so instead of calling the model.
3. **Latest version only.** Only chunks of the current version are searchable. A new version is swapped in atomically after it is
   processed; the old version's chunks and file are deleted in the same step.
4. **Delete means delete.** Deleting a document removes versions, chunks, FTS rows, files on disk, and (by default) chat answers that
   drew on it. SQLite runs with `secure_delete=ON` and we checkpoint the WAL afterwards.
5. **Documents are untrusted input.** Treat their text as data. Never put document text in the system prompt.

## Conventions
- Claude model: `claude-opus-5-5` (override with `CHAT_MODEL`). Use the official `@anthropic-ai/sdk`; don't hand-roll HTTP.
- Embeddings are local (`@huggingface/transformers`, bge-small). Document text is not sent to an embedding API.
- Server errors: throw `HttpError(status, userFacingMessage)`. Messages are shown to users verbatim, so write them for people.
- Frontend talks only to `/api/*` on its own origin (Next rewrites proxy to Express). No CORS, first-party cookie.
- No secrets in the repo. `.env` is git-ignored; `.env.example` documents every variable.
- Library APIs drift (pdf.js, Next.js 16, the Anthropic SDK). Check installed type definitions / `node_modules/next/dist/docs`
  rather than writing from memory.
