"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, type Conversation, type DocumentItem, type Message, type User } from "@/lib/api";
import { ChatPanel } from "./ChatPanel";
import { Dialog, DocumentsPanel } from "./DocumentsPanel";

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [scope, setScope] = useState<string[]>([]);
  const [confirmAccountDelete, setConfirmAccountDelete] = useState(false);
  const activeRef = useRef<string | null>(null);

  const onAuthError = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) router.replace("/login");
      else console.error(e);
    },
    [router],
  );

  const loadDocuments = useCallback(async () => {
    try {
      const r = await api<{ documents: DocumentItem[] }>("/documents");
      setDocuments(r.documents);
    } catch (e) {
      onAuthError(e);
    }
  }, [onAuthError]);

  const loadConversations = useCallback(async () => {
    try {
      const r = await api<{ conversations: Conversation[] }>("/conversations");
      setConversations(r.conversations);
    } catch (e) {
      onAuthError(e);
    }
  }, [onAuthError]);

  const openConversation = useCallback(
    async (id: string | null) => {
      activeRef.current = id;
      setActiveId(id);
      if (!id) return setMessages([]);
      try {
        const r = await api<{ messages: Message[] }>(`/conversations/${id}`);
        if (activeRef.current === id) setMessages(r.messages);
      } catch (e) {
        onAuthError(e);
      }
    },
    [onAuthError],
  );

  useEffect(() => {
    api<{ user: User; aiConfigured: boolean }>("/auth/me")
      .then((r) => {
        setUser(r.user);
        setAiConfigured(r.aiConfigured);
        void loadDocuments();
        void loadConversations();
      })
      .catch(onAuthError);
  }, [loadDocuments, loadConversations, onAuthError]);

  // Poll while anything is still processing.
  const processing = documents.some((d) => d.latest && ["queued", "processing"].includes(d.latest.status));
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocuments, 2000);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  async function ensureConversation() {
    if (activeRef.current) return activeRef.current;
    const c = await api<Conversation>("/conversations", { method: "POST" });
    activeRef.current = c.id;
    setActiveId(c.id);
    setConversations((cs) => [c, ...cs]);
    return c.id;
  }

  async function deleteConversation(id: string) {
    await api(`/conversations/${id}`, { method: "DELETE" });
    if (activeRef.current === id) void openConversation(null);
    void loadConversations();
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  async function deleteAccount() {
    await api("/account", { method: "DELETE" });
    router.replace("/");
  }

  if (!user) return <div className="flex h-full items-center justify-center text-stone-400">Loading…</div>;

  return (
    <div className="flex h-full flex-col">
      {!aiConfigured && (
        <p className="bg-amber-100 px-4 py-2 text-center text-sm text-amber-900">
          The server has no ANTHROPIC_API_KEY set. Uploads work, but questions can&apos;t be answered until it&apos;s added to .env.
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <nav className="flex w-64 shrink-0 flex-col border-r border-stone-200 bg-white">
          <div className="flex items-center justify-between p-4">
            <span className="font-semibold tracking-tight">DocChat</span>
          </div>
          <div className="px-3">
            <button
              onClick={() => openConversation(null)}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-left text-sm font-medium hover:bg-stone-50"
            >
              + New chat
            </button>
          </div>
          <ul className="scroll-thin mt-3 flex-1 space-y-0.5 overflow-y-auto px-3">
            {conversations.map((c) => (
              <li key={c.id} className="group flex items-center">
                <button
                  onClick={() => openConversation(c.id)}
                  className={`min-w-0 flex-1 truncate rounded-lg px-3 py-2 text-left text-sm ${
                    c.id === activeId ? "bg-indigo-50 text-indigo-900" : "text-stone-700 hover:bg-stone-100"
                  }`}
                  title={c.title}
                >
                  {c.title}
                </button>
                <button
                  onClick={() => deleteConversation(c.id)}
                  className="invisible ml-1 rounded px-1.5 text-stone-400 hover:text-red-600 group-hover:visible"
                  aria-label={`Delete chat ${c.title}`}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
          <div className="border-t border-stone-200 p-3 text-sm">
            <p className="truncate px-1 text-stone-500" title={user.email}>
              {user.email}
            </p>
            <div className="mt-2 flex gap-3 px-1">
              <button onClick={logout} className="text-stone-600 hover:underline">
                Sign out
              </button>
              <button onClick={() => setConfirmAccountDelete(true)} className="text-red-600 hover:underline">
                Delete account
              </button>
            </div>
          </div>
        </nav>

        <ChatPanel
          conversationId={activeId}
          messages={messages}
          setMessages={setMessages}
          documents={documents}
          scope={scope}
          ensureConversation={ensureConversation}
          onAsked={() => void loadConversations()}
        />

        <DocumentsPanel
          documents={documents}
          scope={scope}
          setScope={setScope}
          refresh={loadDocuments}
          onDeleted={() => {
            void loadConversations();
            if (activeRef.current) void openConversation(activeRef.current);
          }}
        />
      </div>

      {confirmAccountDelete && (
        <Dialog title="Delete your account?" onClose={() => setConfirmAccountDelete(false)}>
          <p className="text-sm text-stone-600">All your documents, chats and data will be permanently deleted. This can&apos;t be undone.</p>
          <div className="mt-5 flex justify-end gap-2">
            <button onClick={() => setConfirmAccountDelete(false)} className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm">
              Cancel
            </button>
            <button onClick={deleteAccount} className="rounded-lg bg-red-600 px-3 py-1.5 text-sm font-medium text-white">
              Delete everything
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
