"use client";

import { useRef, useState } from "react";
import { api, ApiError, formatBytes, type DocumentItem, type Version } from "@/lib/api";

const ACCEPT = ".pdf,.docx,.md,.markdown,.txt,.csv";

type Conflict = { file: File; existing: { id: string; name: string } };

function StatusBadge({ v }: { v: Version }) {
  const map: Record<Version["status"], string> = {
    queued: "bg-stone-100 text-stone-600",
    processing: "bg-blue-50 text-blue-700",
    ready: "bg-emerald-50 text-emerald-700",
    failed: "bg-red-50 text-red-700",
    superseded: "bg-stone-100 text-stone-500",
  };
  const label = { queued: "Queued", processing: "Processing…", ready: "Ready", failed: "Failed", superseded: "Replaced" }[v.status];
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${map[v.status]}`}>{label}</span>;
}

function DocumentCard({
  doc,
  selected,
  onToggle,
  onNewVersion,
  onDelete,
}: {
  doc: DocumentItem;
  selected: boolean;
  onToggle: () => void;
  onNewVersion: () => void;
  onDelete: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const cur = doc.current;
  const latest = doc.latest;
  const pendingNewer = latest && cur && latest.id !== cur.id && (latest.status === "queued" || latest.status === "processing");
  const failedNewer = latest && latest.id !== cur?.id && latest.status === "failed" ? latest : null;
  const shown = cur ?? latest;
  const ov = cur?.overview;

  return (
    <li className="rounded-xl border border-stone-200 bg-white">
      <div className="flex items-start gap-2 p-3">
        <input
          type="checkbox"
          checked={selected}
          disabled={cur?.status !== "ready"}
          onChange={onToggle}
          title="Ask only selected documents"
          className="mt-1 accent-indigo-600"
        />
        <button className="min-w-0 flex-1 text-left" onClick={() => setExpanded((x) => !x)}>
          <p className="truncate text-sm font-medium" title={doc.name}>
            {doc.name}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-stone-500">
            {shown && <StatusBadge v={shown} />}
            {cur && <span>v{cur.version}</span>}
            {cur?.pageCount ? <span>· {cur.pageCount} pages</span> : null}
            {shown && <span>· {formatBytes(shown.sizeBytes)}</span>}
          </p>
        </button>
      </div>
      {pendingNewer && (
        <p className="mx-3 mb-3 rounded-lg bg-blue-50 px-2 py-1.5 text-xs text-blue-800">
          Processing v{latest!.version}. Answers use v{cur!.version} until it&apos;s ready, then v{cur!.version} is retired.
        </p>
      )}
      {failedNewer && (
        <p className="mx-3 mb-3 rounded-lg bg-red-50 px-2 py-1.5 text-xs text-red-700">
          v{failedNewer.version} failed: {failedNewer.error}
          {cur ? ` Still using v${cur.version}.` : ""}
        </p>
      )}
      {!cur && latest?.status === "failed" && !failedNewer && (
        <p className="mx-3 mb-3 rounded-lg bg-red-50 px-2 py-1.5 text-xs text-red-700">{latest.error}</p>
      )}
      {expanded && (
        <div className="space-y-3 border-t border-stone-100 p-3 text-sm">
          {cur?.warnings.map((w) => (
            <p key={w} className="rounded-lg bg-amber-50 px-2 py-1.5 text-xs text-amber-800">
              {w}
            </p>
          ))}
          {ov ? (
            <>
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-stone-400">What&apos;s in it</p>
                <p className="mt-1 text-stone-700">{ov.summary}</p>
                {ov.partial && <p className="mt-1 text-xs text-stone-400">Overview based on the first part of a long document.</p>}
              </div>
              {ov.watch_out.length > 0 && (
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-stone-400">Worth knowing</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-stone-700">
                    {ov.watch_out.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
              {ov.topics.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {ov.topics.map((t) => (
                    <span key={t} className="rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-600">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              <p className="text-[11px] text-stone-400">Overview is AI-generated. Ask a question to get cited answers.</p>
            </>
          ) : (
            cur?.status === "ready" && <p className="text-xs text-stone-400">No overview available.</p>
          )}
          {doc.versions.length > 1 && (
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-stone-400">Versions</p>
              <ul className="mt-1 space-y-0.5 text-xs text-stone-600">
                {doc.versions.map((v) => (
                  <li key={v.id} className="flex items-center gap-1.5">
                    v{v.version} · {v.filename} · {new Date(v.createdAt).toLocaleDateString()} <StatusBadge v={v} />
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-[11px] text-stone-400">Replaced versions keep only this record; their content is deleted.</p>
            </div>
          )}
          <div className="flex gap-2">
            <button onClick={onNewVersion} className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs hover:bg-stone-50">
              Upload new version
            </button>
            <button onClick={onDelete} className="rounded-lg border border-red-200 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50">
              Delete
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function DocumentsPanel({
  documents,
  scope,
  setScope,
  refresh,
  onDeleted,
}: {
  documents: DocumentItem[];
  scope: string[];
  setScope: (s: string[]) => void;
  refresh: () => Promise<void>;
  onDeleted: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const versionFor = useRef<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(0);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [toDelete, setToDelete] = useState<DocumentItem | null>(null);
  const [purge, setPurge] = useState(true);

  async function uploadOne(file: File, opts: { documentId?: string; mode?: "auto" | "new" | "version" } = {}) {
    const fd = new FormData();
    fd.append("file", file);
    if (opts.documentId) fd.append("documentId", opts.documentId);
    fd.append("mode", opts.mode ?? (opts.documentId ? "version" : "auto"));
    setUploading((n) => n + 1);
    try {
      await api("/documents", { method: "POST", body: fd });
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "name_conflict") {
        setConflict({ file, existing: e.details as Conflict["existing"] });
      } else {
        setError(`${file.name}: ${e instanceof Error ? e.message : "Upload failed."}`);
      }
    } finally {
      setUploading((n) => n - 1);
    }
  }

  async function handleFiles(files: FileList | File[]) {
    setError(null);
    const target = versionFor.current;
    versionFor.current = null;
    for (const f of Array.from(files)) {
      if (f.size > 30 * 1024 * 1024) {
        setError(`${f.name} is larger than 30 MB.`);
        continue;
      }
      await uploadOne(f, target ? { documentId: target, mode: "version" } : {});
      if (target) break;
    }
  }

  async function confirmDelete() {
    if (!toDelete) return;
    const doc = toDelete;
    setToDelete(null);
    try {
      await api(`/documents/${doc.id}?purgeAnswers=${purge ? 1 : 0}`, { method: "DELETE" });
      setScope(scope.filter((id) => id !== doc.id));
      await refresh();
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed.");
    }
  }

  return (
    <aside className="flex h-full w-[22rem] shrink-0 flex-col border-l border-stone-200 bg-stone-50">
      <div className="p-4">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Documents</h2>
          {scope.length > 0 && (
            <button onClick={() => setScope([])} className="text-xs text-indigo-600 hover:underline">
              Search all
            </button>
          )}
        </div>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            versionFor.current = null;
            void handleFiles(e.dataTransfer.files);
          }}
          onClick={() => {
            versionFor.current = null;
            fileRef.current?.click();
          }}
          className={`mt-3 cursor-pointer rounded-xl border-2 border-dashed p-4 text-center text-sm transition ${
            drag ? "border-indigo-400 bg-indigo-50" : "border-stone-300 bg-white hover:border-indigo-300"
          }`}
        >
          <p className="font-medium">{uploading ? "Uploading…" : "Drop files or click to upload"}</p>
          <p className="mt-0.5 text-xs text-stone-500">PDF, Word, Markdown, CSV, text · up to 30 MB</p>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPT}
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files) void handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        )}
      </div>
      <ul className="scroll-thin flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {documents.length === 0 && <li className="text-center text-sm text-stone-400">No documents yet.</li>}
        {documents.map((d) => (
          <DocumentCard
            key={d.id}
            doc={d}
            selected={scope.includes(d.id)}
            onToggle={() => setScope(scope.includes(d.id) ? scope.filter((x) => x !== d.id) : [...scope, d.id])}
            onNewVersion={() => {
              versionFor.current = d.id;
              fileRef.current?.click();
            }}
            onDelete={() => {
              setPurge(true);
              setToDelete(d);
            }}
          />
        ))}
      </ul>

      {conflict && (
        <Dialog title={`"${conflict.existing.name}" already exists`} onClose={() => setConflict(null)}>
          <p className="text-sm text-stone-600">
            Is <span className="font-medium">{conflict.file.name}</span> a newer version of it? A new version replaces the old one: answers will
            come only from the new file, and the old file&apos;s content is deleted.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              onClick={() => {
                const c = conflict;
                setConflict(null);
                void uploadOne(c.file, { mode: "new" });
              }}
              className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-50"
            >
              Keep both
            </button>
            <button
              onClick={() => {
                const c = conflict;
                setConflict(null);
                void uploadOne(c.file, { documentId: c.existing.id, mode: "version" });
              }}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700"
            >
              Replace with new version
            </button>
          </div>
        </Dialog>
      )}

      {toDelete && (
        <Dialog title={`Delete "${toDelete.name}"?`} onClose={() => setToDelete(null)}>
          <p className="text-sm text-stone-600">
            This permanently deletes the file, every version, and all text extracted from it. It can&apos;t be undone.
          </p>
          <label className="mt-4 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={purge} onChange={(e) => setPurge(e.target.checked)} className="mt-0.5 accent-indigo-600" />
            <span>
              Also delete chat answers that used this document
              <span className="block text-xs text-stone-500">Otherwise answers stay, with quotes from this document removed.</span>
            </span>
          </label>
          <div className="mt-5 flex justify-end gap-2">
            <button onClick={() => setToDelete(null)} className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm hover:bg-stone-50">
              Cancel
            </button>
            <button onClick={confirmDelete} className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700">
              Delete permanently
            </button>
          </div>
        </Dialog>
      )}
    </aside>
  );
}

export function Dialog({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/30 p-4" onClick={onClose}>
      <div role="dialog" aria-label={title} className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-semibold">{title}</h3>
        <div className="mt-2">{children}</div>
      </div>
    </div>
  );
}
