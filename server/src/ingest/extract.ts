import mammoth from "mammoth";
import type { Block, Extracted } from "./types.js";
import { extractPdf } from "./pdf.js";

export const SUPPORTED = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
} as const;
export type FileKind = keyof typeof SUPPORTED;

/** Decide the file type from its bytes, not the name or browser-supplied MIME type. */
export function detectKind(filename: string, buf: Buffer): FileKind | null {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (buf[0] === 0x50 && buf[1] === 0x4b && ext === "docx") return "docx";
  if (["txt", "md", "markdown", "csv"].includes(ext)) {
    // Reject binaries renamed to .txt: text files have no NUL bytes in the first few KB.
    if (buf.subarray(0, 8192).includes(0)) return null;
    return ext === "markdown" ? "md" : (ext as FileKind);
  }
  return null;
}

const decode = (s: string) =>
  s
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

export function blocksFromHtml(html: string): Block[] {
  const blocks: Block[] = [];
  const re = /<table[\s\S]*?<\/table>|<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>|<(p|li)[^>]*>[\s\S]*?<\/\1>/gi;
  for (const m of html.match(re) ?? []) {
    if (/^<table/i.test(m)) {
      const rows = (m.match(/<tr[\s\S]*?<\/tr>/gi) ?? []).map((tr) => (tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) ?? []).map(decode));
      const kept = rows.filter((r) => r.some(Boolean));
      if (kept.length) blocks.push({ kind: "table", rows: kept });
    } else if (/^<h/i.test(m)) {
      const t = decode(m);
      if (t) blocks.push({ kind: "heading", text: t });
    } else {
      const t = decode(m);
      if (t) blocks.push({ kind: "text", text: /^<li/i.test(m) ? `• ${t}` : t });
    }
  }
  return blocks;
}

export function blocksFromMarkdown(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "text", text: para.join(" ").trim() });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: "heading", text: h[2].trim() });
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i].trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      i--;
      blocks.push({ kind: "table", rows });
    } else if (!line.trim()) {
      flush();
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/** Minimal RFC 4180 CSV parser (quoted fields, escaped quotes, newlines in quotes). */
export function parseCsv(src: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') (field += '"'), i++;
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") row.push(field), (field = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}

export async function extract(kind: FileKind, buf: Buffer, maxPdfPages: number): Promise<Extracted> {
  switch (kind) {
    case "pdf":
      return extractPdf(new Uint8Array(buf), maxPdfPages);
    case "docx": {
      const { value, messages } = await mammoth.convertToHtml({ buffer: buf });
      const warnings = messages.some((m) => m.type === "error") ? ["Some parts of this Word file could not be read."] : [];
      return { blocks: blocksFromHtml(value), pageCount: null, warnings };
    }
    case "csv":
      return { blocks: [{ kind: "table", rows: parseCsv(buf.toString("utf8").replace(/^﻿/, "")) }], pageCount: null, warnings: [] };
    case "md":
    case "txt":
      return { blocks: blocksFromMarkdown(buf.toString("utf8").replace(/^﻿/, "")), pageCount: null, warnings: [] };
  }
}
