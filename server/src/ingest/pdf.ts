import type { Block, Extracted } from "./types.js";

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  size: number;
}
interface Line {
  y: number;
  size: number;
  cells: { x: number; text: string }[];
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * Rebuild reading order from positioned text items. pdf.js gives us glyph runs with coordinates,
 * not lines or tables, so we cluster by baseline into lines and split a line into cells wherever
 * the horizontal gap is much wider than a word space. Runs of aligned multi-cell lines become tables.
 */
export function linesFromItems(items: Item[]): Line[] {
  const sorted = items
    .filter((i) => i.str.trim().length > 0)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: { y: number; size: number; items: Item[] }[] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - it.y) <= Math.max(2, 0.45 * Math.min(last.size, it.size))) {
      last.items.push(it);
      last.size = Math.max(last.size, it.size);
    } else {
      lines.push({ y: it.y, size: it.size, items: [it] });
    }
  }
  return lines.map((l) => {
    const its = l.items.sort((a, b) => a.x - b.x);
    const cells: { x: number; text: string }[] = [];
    let prevEnd = -Infinity;
    for (const it of its) {
      const gap = it.x - prevEnd;
      const cur = cells[cells.length - 1];
      if (!cur || gap > Math.max(l.size * 1.5, 10)) {
        cells.push({ x: it.x, text: it.str });
      } else {
        cur.text += gap > l.size * 0.12 && !cur.text.endsWith(" ") && !it.str.startsWith(" ") ? " " + it.str : it.str;
      }
      prevEnd = Math.max(prevEnd, it.x + it.w);
    }
    return { y: l.y, size: l.size, cells: cells.map((c) => ({ x: c.x, text: norm(c.text) })).filter((c) => c.text) };
  });
}

function columnsAligned(a: Line, b: Line, tol: number) {
  // Rows of one table share column starts. Compare each cell start of the shorter row to the nearest in the other.
  const [s, l] = a.cells.length <= b.cells.length ? [a, b] : [b, a];
  let hits = 0;
  for (const c of s.cells) if (l.cells.some((d) => Math.abs(d.x - c.x) <= tol)) hits++;
  return hits >= Math.max(2, Math.ceil(s.cells.length * 0.6));
}

export function blocksFromLines(lines: Line[], page: number, bodySize: number): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  let para: string[] = [];
  let paraLast: Line | null = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: "text", text: para.join(" ").replace(/(\w)- (\w)/g, "$1$2"), page });
    para = [];
    paraLast = null;
  };
  while (i < lines.length) {
    const line = lines[i];
    // Table detection: two or more consecutive multi-cell lines whose columns line up.
    if (line.cells.length >= 2) {
      const run = [line];
      let j = i + 1;
      while (j < lines.length && lines[j].cells.length >= 2 && columnsAligned(run[run.length - 1], lines[j], line.size * 2)) {
        run.push(lines[j]);
        j++;
      }
      const wide = run.some((r) => r.cells.length >= 3);
      if (run.length >= 2 && (wide || run.length >= 3)) {
        flush();
        blocks.push({ kind: "table", rows: run.map((r) => r.cells.map((c) => c.text)), page });
        i = j;
        continue;
      }
    }
    const text = line.cells.map((c) => c.text).join("  ");
    const letters = text.replace(/[^A-Za-z]/g, "");
    // Larger font, or a short ALL-CAPS line ("TERMINATION", "PAYMENT TERMS") which many documents use at body size.
    const isCapsHeading = letters.length >= 4 && letters === letters.toUpperCase() && text.split(/\s+/).length <= 8 && line.cells.length === 1;
    const isHeading = (line.size >= bodySize * 1.25 && text.length < 140 && /[A-Za-z]/.test(text)) || isCapsHeading;
    if (isHeading) {
      flush();
      const prev = blocks[blocks.length - 1];
      // Multi-line headings arrive as consecutive heading lines.
      if (prev?.kind === "heading" && i > 0 && Math.abs(lines[i - 1].size - line.size) < 0.5) prev.text += " " + text;
      else blocks.push({ kind: "heading", text, page });
    } else {
      const gap = paraLast ? (paraLast as Line).y - line.y : 0;
      if (paraLast && (gap > line.size * 1.9 || Math.abs((paraLast as Line).size - line.size) > 1.5)) flush();
      para.push(text);
      paraLast = line;
    }
    i++;
  }
  flush();
  return blocks;
}

function median(xs: number[]) {
  if (!xs.length) return 10;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export async function extractPdf(data: Uint8Array, maxPages: number): Promise<Extracted> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data, useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  const warnings: string[] = [];
  const pages: Line[][] = [];
  let pageCount: number;
  try {
    const doc = await task.promise;
    pageCount = doc.numPages;
    if (pageCount > maxPages) throw new Error(`This PDF has ${pageCount} pages; the limit is ${maxPages}.`);
    for (let p = 1; p <= pageCount; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const raw of content.items) {
        if (!("str" in raw)) continue;
        const t = raw.transform as number[];
        items.push({ str: raw.str, x: t[4], y: t[5], w: raw.width, size: Math.max(1, Math.hypot(t[2], t[3]) || raw.height || 10) });
      }
      pages.push(linesFromItems(items));
      page.cleanup();
    }
  } catch (e) {
    const name = (e as Error).name;
    if (name === "PasswordException") throw new Error("This PDF is password-protected. Remove the password and upload it again.");
    if (name === "InvalidPDFException") throw new Error("This file is not a valid PDF or is damaged.");
    throw e;
  } finally {
    await task.destroy();
  }

  // Drop running headers/footers: the first/last line of a page repeated on most pages (page numbers normalised).
  const key = (l?: Line) => (l ? l.cells.map((c) => c.text).join(" ").replace(/\d+/g, "#").toLowerCase() : "");
  const counts = new Map<string, number>();
  for (const ls of pages) for (const k of new Set([key(ls[0]), key(ls[ls.length - 1])])) if (k) counts.set(k, (counts.get(k) ?? 0) + 1);
  const boiler = new Set([...counts].filter(([, n]) => pageCount >= 3 && n >= pageCount * 0.6).map(([k]) => k));

  const bodySize = median(pages.flat().map((l) => l.size));
  const blocks: Block[] = [];
  let emptyPages = 0;
  pages.forEach((ls, idx) => {
    const kept = ls.filter((l, j) => !((j === 0 || j === ls.length - 1) && boiler.has(key(l))));
    if (!kept.length) emptyPages++;
    blocks.push(...blocksFromLines(kept, idx + 1, bodySize));
  });

  const textChars = blocks.reduce((n, b) => n + (b.kind === "table" ? b.rows.flat().join("").length : b.text.length), 0);
  if (textChars < 20) {
    throw new Error("No selectable text found. This looks like a scanned PDF; OCR is not supported yet.");
  }
  if (emptyPages > 0 && emptyPages >= pageCount * 0.2) {
    warnings.push(`${emptyPages} of ${pageCount} pages had no selectable text (likely scanned images). Content on those pages can't be searched.`);
  }
  return { blocks, pageCount, warnings };
}
