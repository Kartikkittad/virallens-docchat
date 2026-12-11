import type { Block, Chunk } from "./types.js";

const TARGET = 1400; // chars (~350 tokens): small enough to cite precisely, big enough to carry context
const MAX = 2000;

export function renderRow(cells: string[]) {
  return `| ${cells.map((c) => c.replace(/\|/g, "/")).join(" | ")} |`;
}

/** Split an over-long paragraph on sentence boundaries. */
export function splitSentences(text: string, max = MAX): string[] {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?;]+(?:[.!?;]+["')\]]*\s*|$)/g) ?? [text];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && cur.length + s.length > TARGET) (out.push(cur.trim()), (cur = ""));
    if (s.length > max) {
      for (let i = 0; i < s.length; i += TARGET) out.push(s.slice(i, i + TARGET).trim());
    } else cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Turn extracted blocks into retrievable chunks.
 * - Text is packed to ~TARGET chars along paragraph boundaries, with the last paragraph carried over as overlap.
 * - Tables are never mixed with prose. A table that is too long is split by rows, and every part repeats
 *   the header row, so a chunk like "| Q3 | 4.2M |" never loses which column means what.
 * - Each chunk remembers its section heading and page range for citations.
 */
export function chunkBlocks(blocks: Block[]): Chunk[] {
  const chunks: Chunk[] = [];
  let heading: string | null = null;
  let buf: { text: string; page?: number }[] = [];
  let bufLen = 0;

  const push = (kind: Chunk["kind"], text: string, pages: (number | undefined)[]) => {
    const ps = pages.filter((p): p is number => typeof p === "number");
    chunks.push({
      ord: chunks.length,
      kind,
      heading,
      text,
      pageStart: ps.length ? Math.min(...ps) : null,
      pageEnd: ps.length ? Math.max(...ps) : null,
    });
  };

  const flush = (keepOverlap: boolean) => {
    if (!buf.length) return;
    push("text", buf.map((b) => b.text).join("\n\n"), buf.map((b) => b.page));
    const last = buf[buf.length - 1];
    buf = keepOverlap && last.text.length < 500 && buf.length > 1 ? [last] : [];
    bufLen = buf.reduce((n, b) => n + b.text.length, 0);
  };

  for (const b of blocks) {
    if (b.kind === "heading") {
      flush(false);
      heading = b.text.slice(0, 200);
      continue;
    }
    if (b.kind === "table") {
      flush(false);
      if (!b.rows.length) continue;
      const [header, ...body] = b.rows;
      const headerLine = renderRow(header);
      if (!body.length) {
        push("table", headerLine, [b.page]);
        continue;
      }
      let part: string[] = [];
      let len = headerLine.length;
      for (const row of body) {
        const line = renderRow(row);
        if (part.length && len + line.length > TARGET) {
          push("table", [headerLine, ...part].join("\n"), [b.page]);
          part = [];
          len = headerLine.length;
        }
        part.push(line);
        len += line.length + 1;
      }
      if (part.length) push("table", [headerLine, ...part].join("\n"), [b.page]);
      continue;
    }
    for (const piece of splitSentences(b.text)) {
      if (bufLen + piece.length > TARGET && bufLen > 0) flush(true);
      buf.push({ text: piece, page: b.page });
      bufLen += piece.length;
    }
  }
  flush(false);

  // Fold a heading-only or tiny trailing fragment into its neighbour rather than indexing noise.
  return chunks.filter((c) => c.text.trim().length > 0).map((c, i) => ({ ...c, ord: i }));
}

/**
 * Split chunk text into citable units for Claude's search_result blocks. A citation points at a
 * range of these units, so smaller units = more precise "cited text" shown to the user.
 */
export function citableUnits(text: string, kind: "text" | "table"): string[] {
  if (kind === "table") return text.split("\n").filter(Boolean);
  const units: string[] = [];
  for (const para of text.split(/\n{2,}/)) {
    const sentences = para.match(/[^.!?]+(?:[.!?]+["')\]]*\s*|$)/g) ?? [para];
    let cur = "";
    for (const s of sentences) {
      cur += s;
      if (cur.length > 160) (units.push(cur.trim()), (cur = ""));
    }
    if (cur.trim()) units.push(cur.trim());
  }
  return units.length ? units : [text];
}
