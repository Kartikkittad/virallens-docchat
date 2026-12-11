"use client";

import { useEffect, useState } from "react";
import { api, ApiError, pagesLabel, type Citation, type Passage } from "@/lib/api";

/** Shows the full passage behind a citation, with the quoted part highlighted. */
export function SourceDrawer({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  // The parent renders this with key={chunkId}, so state starts fresh for each citation.
  const [passage, setPassage] = useState<Passage | null>(null);
  const [fetchError, setError] = useState<string | null>(null);
  const error = citation.deleted ? "This document was deleted. Its text is no longer stored." : fetchError;

  useEffect(() => {
    let live = true;
    if (citation.deleted) return;
    api<Passage>(`/documents/${citation.documentId}/chunks/${citation.chunkId}`)
      .then((p) => live && setPassage(p))
      .catch((e) => live && setError(e instanceof ApiError ? e.message : "Couldn't load this passage."));
    return () => {
      live = false;
    };
  }, [citation]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pages = pagesLabel(citation.pageStart, citation.pageEnd);
  const highlight = (text: string) => {
    const quotes = citation.citedText.split(" … ").map((q) => q.trim()).filter((q) => q.length > 3);
    const ranges: [number, number][] = [];
    for (const q of quotes) {
      const at = text.indexOf(q);
      if (at >= 0) ranges.push([at, at + q.length]);
    }
    ranges.sort((a, b) => a[0] - b[0]);
    const parts: React.ReactNode[] = [];
    let pos = 0;
    ranges.forEach(([s, e], i) => {
      if (s < pos) return;
      parts.push(text.slice(pos, s));
      parts.push(
        <mark key={i} className="rounded bg-amber-100 px-0.5 text-stone-900">
          {text.slice(s, e)}
        </mark>,
      );
      pos = e;
    });
    parts.push(text.slice(pos));
    return parts;
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-stone-900/20" onClick={onClose}>
      <aside
        role="dialog"
        aria-label="Source passage"
        className="flex h-full w-full max-w-lg flex-col bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-4 border-b border-stone-200 p-5">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-stone-500">Source [{citation.n}]</p>
            <h2 className="mt-1 font-semibold">{citation.documentName}</h2>
            <p className="mt-0.5 text-sm text-stone-500">
              Version {citation.version}
              {pages && ` · ${pages}`}
              {citation.heading && ` · ${citation.heading}`}
            </p>
          </div>
          <button onClick={onClose} className="rounded-lg px-2 py-1 text-stone-500 hover:bg-stone-100" aria-label="Close">
            ✕
          </button>
        </header>
        <div className="scroll-thin flex-1 overflow-y-auto p-5 text-sm leading-relaxed">
          {citation.citedText && (
            <blockquote className="mb-5 border-l-4 border-amber-300 bg-amber-50 px-4 py-3 text-stone-800">
              {citation.citedText}
            </blockquote>
          )}
          {error && <p className="rounded-lg bg-stone-100 px-3 py-2 text-stone-600">{error}</p>}
          {!error && !passage && <p className="text-stone-400">Loading passage…</p>}
          {passage && (
            <>
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-stone-500">Full passage</p>
              <div className={`whitespace-pre-wrap ${passage.kind === "table" ? "font-mono text-xs" : ""}`}>{highlight(passage.text)}</div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
