// Chat with your own agent. The user's Anthropic key is stored on the server
// (write-only here: the page only ever learns its last four characters), and the
// agent answers from the couple's own Weddly data. One agent per user is enough
// for the chat; the thread is kept on the server, so it follows the user across
// devices.

import type { AgentChatMessage, AgentKeyStatus, UserAgent } from "@shared/user_agents";
import { Send, Trash2 } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useConfirm, useToast } from "../components/ui";
import { ApiError } from "../lib/api";
import { agentApi } from "../lib/endpoints";
import { useT } from "../lib/i18n";

/** The server's machine code for a failed call, when it sent one. */
function errorCode(err: unknown): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  return (err.detail as { code?: string } | null | undefined)?.code;
}

export default function AgentsPage() {
  const { t } = useT();
  const toast = useToast();
  const confirm = useConfirm();

  const [keyStatus, setKeyStatus] = useState<AgentKeyStatus | null>(null);
  // undefined = still loading, null = no agent yet.
  const [agent, setAgent] = useState<UserAgent | null | undefined>(undefined);
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([agentApi.keyStatus(), agentApi.list()])
      .then(([status, list]) => {
        if (cancelled) return;
        setKeyStatus(status);
        setAgent(list.agents[0] ?? null);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const keyConfigured = keyStatus?.configured === true;

  useEffect(() => {
    if (!agent || !keyConfigured) return;
    let cancelled = false;
    agentApi
      .messages(agent.id)
      .then((r) => {
        if (!cancelled) setMessages(r.messages);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [agent, keyConfigured]);

  // Keep the newest message in view as the thread grows.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, sending]);

  function describe(err: unknown): string {
    const code = errorCode(err);
    if (code === "agent_key_missing") return t("agents.error_key_missing");
    if (code === "agent_key_rejected") return t("agents.error_key_rejected");
    return t("agents.error_generic");
  }

  async function saveKey(e: FormEvent) {
    e.preventDefault();
    const value = keyDraft.trim();
    if (!value) return;
    setSavingKey(true);
    setError(null);
    try {
      setKeyStatus(await agentApi.saveKey(value));
      setKeyDraft("");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? err.message : describe(err));
    } finally {
      setSavingKey(false);
    }
  }

  async function removeKey() {
    const ok = await confirm({
      title: t("agents.key_remove"),
      body: t("agents.key_remove_confirm"),
      confirmLabel: t("agents.key_remove"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      setKeyStatus(await agentApi.removeKey());
      setMessages([]);
    } catch (err) {
      toast.error(describe(err));
    }
  }

  async function startChat() {
    setError(null);
    try {
      setAgent(await agentApi.create({ name: t("agents.nav") }));
    } catch (err) {
      setError(describe(err));
    }
  }

  async function send(text: string) {
    const value = text.trim();
    if (!agent || !value || sending) return;
    setSending(true);
    setError(null);
    try {
      const reply = await agentApi.send(agent.id, value);
      setMessages((prev) => [...prev, reply.userMessage, reply.assistantMessage]);
      setDraft("");
    } catch (err) {
      // The draft stays in the box, so the question can be sent again as is.
      setError(describe(err));
    } finally {
      setSending(false);
    }
  }

  function onDraftKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(draft);
    }
  }

  async function clearChat() {
    if (!agent) return;
    const ok = await confirm({
      title: t("agents.clear"),
      body: t("agents.clear_confirm"),
      confirmLabel: t("agents.clear"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await agentApi.clear(agent.id);
      setMessages([]);
    } catch (err) {
      toast.error(describe(err));
    }
  }

  if (loadFailed) {
    return <p className="text-sm text-ink-600 dark:text-umber-200">{t("agents.error_generic")}</p>;
  }
  if (!keyStatus || agent === undefined) return null;

  const suggestions = [
    t("agents.suggestion_witness"),
    t("agents.suggestion_cake"),
    t("agents.suggestion_budget"),
  ];

  return (
    <div>
      <header className="mb-4">
        <h1 className="font-grotesk text-3xl text-ink-900 sm:text-4xl dark:text-paper-50">
          {t("agents.title")}
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-ink-600 dark:text-umber-200">
          {t("agents.intro")}
        </p>
      </header>

      {!keyConfigured ? (
        <section className="card p-5 sm:p-6">
          <h2 className="font-grotesk text-lg text-ink-900 dark:text-paper-50">
            {t("agents.key_title")}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-600 dark:text-umber-200">
            {t("agents.key_body")}
          </p>
          <form onSubmit={saveKey} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <input
              type="password"
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder={t("agents.key_placeholder")}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label={t("agents.key_title")}
              className="min-w-0 flex-1 rounded-xl border border-[rgb(0_0_0/0.12)] bg-paper-50 px-3 py-2 text-base text-ink-900 dark:border-[rgb(255_255_255/0.12)] dark:bg-umber-800 dark:text-paper-50"
            />
            <button
              type="submit"
              className="btn-primary touch-manipulation"
              disabled={savingKey || keyDraft.trim() === ""}
            >
              {t("agents.key_save")}
            </button>
          </form>
          {error && (
            <p role="alert" className="mt-2 text-sm text-amber-700 dark:text-amber-300">
              {error}
            </p>
          )}
        </section>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm text-ink-600 dark:text-umber-200">
            <span>{t("agents.key_saved_hint", { hint: keyStatus.hint ?? "" })}</span>
            <button
              type="button"
              onClick={removeKey}
              className="btn-ghost btn-sm touch-manipulation"
            >
              {t("agents.key_remove")}
            </button>
          </div>

          {agent === null ? (
            <section className="card flex flex-col items-start gap-3 p-5 sm:p-6">
              <p className="text-sm text-ink-600 dark:text-umber-200">{t("agents.empty")}</p>
              <button type="button" onClick={startChat} className="btn-primary touch-manipulation">
                {t("agents.start")}
              </button>
              {error && (
                <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
                  {error}
                </p>
              )}
            </section>
          ) : (
            <section className="card flex flex-col gap-4 p-4 sm:p-5">
              <div className="flex min-h-[14rem] flex-col gap-3" aria-live="polite">
                {messages.length === 0 && !sending && (
                  <div className="flex flex-col items-start gap-2">
                    <p className="text-sm text-ink-600 dark:text-umber-200">{t("agents.empty")}</p>
                    <div className="flex flex-wrap gap-2">
                      {suggestions.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => void send(s)}
                          disabled={sending}
                          className="btn-ghost btn-sm touch-manipulation"
                        >
                          {s}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {messages.map((m) => (
                  <div
                    key={m.id}
                    className={
                      m.role === "user"
                        ? "ml-auto max-w-[85%] rounded-2xl bg-ink-900 px-4 py-2 text-sm text-paper-50 dark:bg-paper-100 dark:text-umber-900"
                        : "mr-auto max-w-[85%] rounded-2xl bg-paper-100 px-4 py-2 text-sm text-ink-900 dark:bg-umber-800 dark:text-paper-50"
                    }
                  >
                    <p className="whitespace-pre-wrap break-words">{m.content}</p>
                    {m.role === "assistant" && m.toolsUsed.length > 0 && (
                      <p className="mt-1 text-[11px] text-ink-500 dark:text-umber-300">
                        {t("agents.checked_data")}
                      </p>
                    )}
                  </div>
                ))}

                {sending && (
                  <p className="mr-auto text-sm text-ink-500 dark:text-umber-300">
                    {t("agents.thinking")}
                  </p>
                )}
                <div ref={endRef} />
              </div>

              {error && (
                <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">
                  {error}
                </p>
              )}

              <form
                className="flex items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void send(draft);
                }}
              >
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onDraftKeyDown}
                  placeholder={t("agents.input_placeholder")}
                  enterKeyHint="send"
                  rows={1}
                  maxLength={4000}
                  aria-label={t("agents.input_placeholder")}
                  className="max-h-40 min-h-[2.75rem] min-w-0 flex-1 resize-none rounded-xl border border-[rgb(0_0_0/0.12)] bg-paper-50 px-3 py-2 text-base text-ink-900 dark:border-[rgb(255_255_255/0.12)] dark:bg-umber-800 dark:text-paper-50"
                />
                <button
                  type="submit"
                  disabled={sending || draft.trim() === ""}
                  aria-label={t("agents.send")}
                  className="btn-primary touch-manipulation inline-flex items-center gap-1.5"
                >
                  <Send size={16} strokeWidth={1.5} aria-hidden="true" />
                  <span className="hidden sm:inline">{t("agents.send")}</span>
                </button>
              </form>

              {messages.length > 0 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={clearChat}
                    className="btn-ghost btn-sm inline-flex items-center gap-1.5 touch-manipulation"
                  >
                    <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                    {t("agents.clear")}
                  </button>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
