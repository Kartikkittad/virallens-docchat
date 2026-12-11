"use client";

import { useEffect, useRef, useState } from "react";
import { ask, pagesLabel, type Citation, type DocumentItem, type Message } from "@/lib/api";
import { Markdown } from "./Markdown";
import { SourceDrawer } from "./SourceDrawer";

let seq = 0;
/** Optimistic placeholder shown until the server returns the saved message. */
function draft(role: Message["role"], content: string): Message {
  seq += 1;
  return { id: `draft-${role}-${seq}`, role, content, status: null, citations: [], createdAt: Date.now(), pending: role === "assistant" };
}

const STATUS_NOTE: Record<string, { cls: string; text: string }> = {
  not_found: { cls: "border-stone-200 bg-stone-50 text-stone-600", text: "Not found in your documents" },
  unverified: {
    cls: "border-amber-200 bg-amber-50 text-amber-800",
    text: "This answer doesn't cite any passage. Don't rely on it without checking your documents.",
  },
  error: { cls: "border-red-200 bg-red-50 text-red-700", text: "Couldn't answer" },
};

function CiteChip({ c, onOpen }: { c?: Citation; n: number; onOpen: (c: Citation) => void }) {
  if (!c) return null;
  return (
    <button
      onClick={() => onOpen(c)}
      title={`${c.documentName} v${c.version}`}
      className="mx-0.5 inline-flex h-5 min-w-5 -translate-y-0.5 items-center justify-center rounded-md bg-indigo-50 px-1 align-baseline text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
    >
      {c.n}
    </button>
  );
}

function AssistantMessage({ m, onOpen }: { m: Message; onOpen: (c: Citation) => void }) {
  const byN = new Map(m.citations.map((c) => [c.n, c]));
  const note = m.status ? STATUS_NOTE[m.status] : undefined;
  return (
    <div className="max-w-none text-[15px] leading-relaxed text-stone-800">
      {note && m.status !== "not_found" && (
        <p className={`mb-2 rounded-lg border px-3 py-1.5 text-xs font-medium ${note.cls}`}>{note.text}</p>
      )}
      {m.content ? (
        <div className={m.status === "not_found" ? "text-stone-600" : ""}>
          <Markdown text={m.content} renderCite={(n, key) => <CiteChip key={key} n={n} c={byN.get(n)} onOpen={onOpen} />} />
        </div>
      ) : (
        <p className="animate-pulse text-stone-400">{m.pending ? "Searching your documents…" : ""}</p>
      )}
      {m.citations.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <p className="text-xs font-medium uppercase tracking-wide text-stone-400">Sources</p>
          {m.citations.map((c) => {
            const pages = pagesLabel(c.pageStart, c.pageEnd);
            return (
              <button
                key={c.n}
                onClick={() => onOpen(c)}
                className="flex w-full items-start gap-2 rounded-lg border border-stone-200 bg-white px-3 py-2 text-left text-sm hover:border-indigo-300"
              >
                <span className="mt-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-indigo-50 px-1 text-[11px] font-semibold text-indigo-700">
                  {c.n}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{c.documentName}</span>
                  <span className="text-stone-500">
                    {" "}
                    · v{c.version}
                    {pages && ` · ${pages}`}
                  </span>
                  {(c.stale || c.deleted) && (
                    <span className="ml-2 rounded bg-stone-100 px-1.5 py-0.5 text-[11px] text-stone-500">
                      {c.deleted ? "deleted" : "replaced by a newer version"}
                    </span>
                  )}
                  {c.citedText && <span className="mt-0.5 line-clamp-2 block text-stone-500">“{c.citedText}”</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ChatPanel({
  conversationId,
  messages,
  setMessages,
  documents,
  scope,
  onAsked,
  ensureConversation,
}: {
  conversationId: string | null;
  messages: Message[];
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
  documents: DocumentItem[];
  scope: string[];
  onAsked: () => void;
  ensureConversation: () => Promise<string>;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Citation | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  useEffect(() => () => abortRef.current?.abort(), [conversationId]);

  const ready = documents.filter((d) => d.current?.status === "ready");
  const scopedNames = documents.filter((d) => scope.includes(d.id)).map((d) => d.name);
  const suggestions = ready
    .flatMap((d) => (d.current?.overview?.questions ?? []).slice(0, 2))
    .slice(0, 4);

  async function send(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setInput("");
    const convId = await ensureConversation();
    const tempUser = draft("user", q);
    const tempAsst = draft("assistant", "");
    setMessages((ms) => [...ms, tempUser, tempAsst]);
    const patch = (fn: (m: Message) => Message) => setMessages((ms) => ms.map((m) => (m.id === tempAsst.id ? fn(m) : m)));

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      for await (const ev of ask(convId, q, scope.length ? scope : undefined, ctrl.signal)) {
        if (ev.event === "text") patch((m) => ({ ...m, content: m.content + ev.data.text }));
        else if (ev.event === "citation") patch((m) => ({ ...m, citations: [...m.citations, ev.data] }));
        else if (ev.event === "done") patch(() => ev.data.message);
        else if (ev.event === "error")
          patch((m) => ev.data.message ?? { ...m, pending: false, status: "error", content: ev.data.error });
      }
    } catch (e) {
      if (!ctrl.signal.aborted) patch((m) => ({ ...m, pending: false, status: "error", content: (e as Error).message }));
    } finally {
      setBusy(false);
      onAsked();
    }
  }

  return (
    <section className="flex h-full min-w-0 flex-1 flex-col">
      <div className="scroll-thin flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-8">
          {messages.length === 0 && (
            <div className="mt-16 text-center">
              <h2 className="text-2xl font-semibold tracking-tight">Ask your documents</h2>
              <p className="mx-auto mt-2 max-w-md text-stone-500">
                {ready.length
                  ? "Answers come only from your documents, with a source for every claim."
                  : "Upload a document on the right to get started."}
              </p>
              {suggestions.length > 0 && (
                <div className="mx-auto mt-8 grid max-w-2xl gap-2 sm:grid-cols-2">
                  {suggestions.map((s) => (
                    <button
                      key={s}
                      onClick={() => send(s)}
                      className="rounded-xl border border-stone-200 bg-white px-4 py-3 text-left text-sm text-stone-700 hover:border-indigo-300"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="space-y-6">
            {messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="flex justify-end">
                  <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-indigo-600 px-4 py-2.5 text-[15px] text-white">{m.content}</p>
                </div>
              ) : (
                <AssistantMessage key={m.id} m={m} onOpen={setOpen} />
              ),
            )}
          </div>
          <div ref={endRef} />
        </div>
      </div>
      <div className="border-t border-stone-200 bg-white/80 px-6 py-4 backdrop-blur">
        <form
          className="mx-auto max-w-3xl"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <p className="mb-2 truncate text-xs text-stone-500">
            {scope.length ? `Searching only: ${scopedNames.join(", ")}` : `Searching all ${ready.length} document${ready.length === 1 ? "" : "s"}`}
          </p>
          <div className="flex items-end gap-2 rounded-2xl border border-stone-300 bg-white p-2 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              rows={1}
              maxLength={4000}
              placeholder="Ask a question about your documents…"
              className="max-h-40 flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] outline-none"
            />
            {busy ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="rounded-xl border border-stone-300 px-3 py-2 text-sm hover:bg-stone-50"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-40"
              >
                Ask
              </button>
            )}
          </div>
        </form>
      </div>
      {open && <SourceDrawer key={`${open.n}-${open.chunkId}`} citation={open} onClose={() => setOpen(null)} />}
    </section>
  );
}
