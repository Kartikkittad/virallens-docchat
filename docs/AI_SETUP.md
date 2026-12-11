# AI setup

## Tools
- **Claude Code** (terminal) for scaffolding, writing most of the code, running tests/builds and checking behaviour.
- The project rules the assistant worked under are in [`../CLAUDE.md`](../CLAUDE.md). Next.js also ships its own agent notes in
  `web/AGENTS.md`, which point the assistant at the docs bundled with the installed Next.js version.

## How it was used
- **Main prompt:** the take-home brief itself, pasted in full, with the instruction to build the project in this repo with several
  commits.
- The assistant mapped each user quote in the brief to a concrete behaviour (see the table in the README) and proposed the stack and
  trade-offs (SQLite + local embeddings for one-command setup and privacy; Claude's citations API instead of model-written
  references; purge old versions; delete derived answers by default).
- The non-negotiables (isolation, grounded answers, latest version only, delete means delete, documents are untrusted) are written
  into `CLAUDE.md` so later changes are checked against them.
- Work went in vertical slices with a commit per slice: schema + auth → ingestion → retrieval + answering → versioning/deletion →
  chat API → tests → frontend → docs.
- Verification at each step: `tsc` and ESLint, a vitest suite for each privacy/versioning/deletion promise, a production build, and
  an end-to-end run through the real Next.js proxy with curl.

## Where the AI was wrong, and how I caught it

**pdf.js API from memory.** The first version of the PDF extractor called
`getDocument({ ..., isEvalSupported: false })` and cleaned up with `doc.destroy()`. Both come from older pdf.js releases; in the
installed v6, `isEvalSupported` is not an option and `destroy()` lives on the loading task, not the document. The code looked
plausible and would have been easy to accept. The TypeScript check failed on both lines; reading the installed type definitions
(`node_modules/pdfjs-dist/types/src/display/api.d.ts`) gave the right API. The rewrite also moved cleanup into a `finally` block,
which fixed a leak the original had (an over-long PDF threw before `destroy()` ran), and added clear messages for password-protected
and corrupt PDFs. Afterwards I added the "check installed type definitions, don't write library APIs from memory" rule to `CLAUDE.md`.

Smaller ones caught the same way:
- It git-ignored `server/.test-data/`, but `DATA_DIR` resolves relative to the repo root, so tests wrote to `./.test-data/`.
  `git status` showed the untracked folder before it was committed.
- React Compiler lint rules (new in this Next.js version) rejected a `setState` inside an effect and a `Date.now()` that the compiler
  treated as running during render. Fixed by keying the source drawer per citation, and moving placeholder creation into a helper.
- It assumed Next.js rewrites stream SSE without buffering. Instead of trusting that, I put a stub server on :4000 that sends an event
  every 700 ms and timed the events through the :3000 proxy: they arrived 700 ms apart, so streaming works.
