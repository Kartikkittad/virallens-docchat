export interface User {
  id: string;
  email: string;
}

export interface Overview {
  summary: string;
  topics: string[];
  watch_out: string[];
  questions: string[];
  partial?: boolean;
}

export interface Version {
  id: string;
  version: number;
  filename: string;
  sizeBytes: number;
  status: "queued" | "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  isCurrent: boolean;
  overview: Overview | null;
  warnings: string[];
  createdAt: number;
  processedAt: number | null;
}

export interface DocumentItem {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  current: Version | null;
  latest: Version | null;
  versions: Version[];
}

export interface Citation {
  n: number;
  chunkId: number;
  documentId: string;
  versionId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  citedText: string;
  stale?: boolean;
  deleted?: boolean;
}

export type MessageStatus = "answered" | "not_found" | "unverified" | "error" | null;

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  citations: Citation[];
  createdAt: number;
  pending?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface Passage {
  id: number;
  text: string;
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  kind: "text" | "table";
  version: number;
  isCurrent: boolean;
  documentName: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: isForm || !init.body ? init.headers : { "Content-Type": "application/json", ...init.headers },
  });
  if (!res.ok) {
    let body: { error?: string; code?: string; details?: unknown } = {};
    try {
      body = await res.json();
    } catch {
      /* non-JSON error, e.g. proxy failure */
    }
    const fallback = res.status >= 500 ? "The server is unavailable. Is the backend running?" : `Request failed (${res.status}).`;
    throw new ApiError(res.status, body.error ?? fallback, body.code, body.details);
  }
  return res.json() as Promise<T>;
}

export type StreamEvent =
  | { event: "start"; data: { userMessageId: string } }
  | { event: "retrieved"; data: { count: number; searched: number } }
  | { event: "text"; data: { text: string } }
  | { event: "citation"; data: Citation }
  | { event: "done"; data: { message: Message } }
  | { event: "error"; data: { error: string; message?: Message } };

/** POSTs a question and yields server-sent events from the streamed response. */
export async function* ask(
  conversationId: string,
  question: string,
  documentIds: string[] | undefined,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, documentIds }),
    signal,
  });
  if (!res.ok || !res.body) {
    let msg = `Request failed (${res.status}).`;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {}
    throw new ApiError(res.status, msg);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const event = /^event: (.*)$/m.exec(raw)?.[1];
      const data = /^data: (.*)$/m.exec(raw)?.[1];
      if (event && data) yield { event, data: JSON.parse(data) } as StreamEvent;
    }
  }
}

export const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;

export const pagesLabel = (a: number | null, b: number | null) => (a ? (b && b !== a ? `pp. ${a}–${b}` : `p. ${a}`) : null);
