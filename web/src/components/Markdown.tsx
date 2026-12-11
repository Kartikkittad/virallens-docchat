"use client";

import { Fragment, type ReactNode } from "react";

/**
 * Minimal, safe markdown for answers: paragraphs, bullet/numbered lists, headings, tables, **bold**, `code`,
 * and [n] citation markers. Builds React elements only; never injects HTML.
 */
export function Markdown({ text, renderCite }: { text: string; renderCite: (n: number, key: string) => ReactNode }) {
  const inline = (s: string, kp: string) =>
    s.split(/(\*\*[^*]+\*\*|`[^`]+`|\[\d+\])/g).map((part, i) => {
      const key = `${kp}-${i}`;
      if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={key}>{part.slice(2, -2)}</strong>;
      if (/^`[^`]+`$/.test(part)) return <code key={key} className="rounded bg-stone-100 px-1 text-[0.85em]">{part.slice(1, -1)}</code>;
      const m = /^\[(\d+)\]$/.exec(part);
      if (m) return renderCite(Number(m[1]), key);
      return <Fragment key={key}>{part}</Fragment>;
    });

  const lines = text.split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*•]\s+/, ""));
      out.push(
        <ul key={i} className="my-2 list-disc space-y-1 pl-5">
          {items.map((t, j) => (
            <li key={j}>{inline(t, `ul${i}-${j}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+[.)]\s+/, ""));
      out.push(
        <ol key={i} className="my-2 list-decimal space-y-1 pl-5">
          {items.map((t, j) => (
            <li key={j}>{inline(t, `ol${i}-${j}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        const cells = lines[i++].trim().slice(1, -1).split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      }
      out.push(
        <div key={i} className="my-2 overflow-x-auto">
          <table className="text-sm">
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} className={ri === 0 ? "font-medium" : ""}>
                  {r.map((c, ci) => (
                    <td key={ci} className="border border-stone-200 px-2 py-1">
                      {inline(c, `t${i}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    if (h) {
      out.push(
        <p key={i} className="mt-3 font-semibold">
          {inline(h[1], `h${i}`)}
        </p>,
      );
      i++;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*([-*•]\s|\d+[.)]\s|\|)/.test(lines[i]) && !/^#{1,4}\s/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    out.push(
      <p key={i} className="my-2 first:mt-0 last:mb-0">
        {inline(para.join(" "), `p${i}`)}
      </p>,
    );
  }
  return <>{out}</>;
}
