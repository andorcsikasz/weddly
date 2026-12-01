// Chat with your own agent. The user's Anthropic key is stored on the server
// (write-only here: the page only ever learns its last four characters), and the
// agent answers from the couple's own Weddly data. One agent per user is enough
// for the chat; the thread is kept on the server, so it follows the user across
// devices.

import {
  AGENT_WRITE_TOOL_NAMES,
  type AgentAction,
  type AgentChatMessage,
  type AgentKeyStatus,
  type UserAgent,
} from "@shared/user_agents";
import { ChevronDown, Eye, EyeOff, Send, Trash2 } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useConfirm, useToast } from "../components/ui";
import type { Currency } from "@shared/types";
import { ApiError } from "../lib/api";
import { formatMoney } from "../lib/format";
import { agentApi } from "../lib/endpoints";
import { useT } from "../lib/i18n";

/** The server's machine code for a failed call, when it sent one. */
function errorCode(err: unknown): string | undefined {
  if (!(err instanceof ApiError)) return undefined;
  return (err.detail as { code?: string } | null | undefined)?.code;
}

/** Same prefix the server checks (domain/user_agents.ts). Checking it here
 *  catches a pasted OpenAI key or a stray space before the request is sent. */
const KEY_PREFIX = "sk-ant-";
/** A reply that ran one of these changed the couple's data, not just read it. */
function isWriteTool(name: string): boolean {
  return (AGENT_WRITE_TOOL_NAMES as readonly string[]).includes(name);
}

const CONSOLE_KEYS_URL = "https://console.anthropic.com/settings/keys";

export default function AgentsPage() {
  const { t } = useT();
  const toast = useToast();
  const confirm = useConfirm();

  const [keyStatus, setKeyStatus] = useState<AgentKeyStatus | null>(null);
  // undefined = still loading, null = no agent yet.
  const [agent, setAgent] = useState<UserAgent | null | undefined>(undefined);
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  // Changes the assistant proposed and the couple has not answered yet.
  const [actions, setActions] = useState<AgentAction[]>([]);
  const [actionBusy, setActionBusy] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [showKey, setShowKey] = useState(false);
  // Replacing a saved key reopens the key form in place, so nobody has to
  // remove the old key first. A rejected key opens it automatically.
  const [editingKey, setEditingKey] = useState(false);
  const [sending, setSending] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const trimmedKey = keyDraft.trim();
  const keyLooksRight = trimmedKey.startsWith(KEY_PREFIX);
  // Only nag once there is enough typed to be sure it is wrong, not mid-paste.
  const keyLooksWrong = trimmedKey.length >= KEY_PREFIX.length && !keyLooksRight;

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
      .actions(agent.id)
      .then((r) => {
        if (!cancelled) setActions(r.actions);
      })
      .catch(() => {});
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
    if (!value || !keyLooksRight) return;
    setSavingKey(true);
    setError(null);
    try {
      setKeyStatus(await agentApi.saveKey(value));
      setKeyDraft("");
      setShowKey(false);
      setEditingKey(false);
      // Saving the key is the whole setup: open the chat now rather than
      // asking for a second click on "Start chatting".
      if (agent === null) {
        try {
          setAgent(await agentApi.create({ name: t("agents.nav") }));
        } catch {
          // The start button is still on screen, so a retry is one tap away.
        }
      }
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? err.message : describe(err));
    } finally {
      setSavingKey(false);
    }
  }

  function openKeyForm() {
    setError(null);
    setKeyDraft("");
    setShowKey(false);
    setEditingKey(true);
  }

  function closeKeyForm() {
    setKeyDraft("");
    setShowKey(false);
    setError(null);
    setEditingKey(false);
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
      agentApi
        .actions(agent.id)
        .then((r) => setActions(r.actions))
        .catch(() => {});
    } catch (err) {
      // The draft stays in the box, so the question can be sent again as is.
      setError(describe(err));
      // A key Anthropic refuses is fixed in the key form, not in a chat bubble.
      if (errorCode(err) === "agent_key_rejected") setEditingKey(true);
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

  async function confirmAction(action: AgentAction) {
    setActionBusy(action.id);
    try {
      const r = await agentApi.confirmAction(action.id);
      toast.success(r.result);
    } catch (err) {
      // The server says why (stale data, expired, billing); the proposal is closed either way.
      toast.error(err instanceof ApiError ? err.message : t("agents.error_generic"));
    } finally {
      setActionBusy(null);
      if (agent) {
        agentApi
          .actions(agent.id)
          .then((r) => setActions(r.actions))
          .catch(() => {});
      }
    }
  }

  async function dismissAction(action: AgentAction) {
    setActionBusy(action.id);
    try {
      await agentApi.cancelAction(action.id);
      setActions((prev) => prev.filter((a) => a.id !== action.id));
    } catch (err) {
      toast.error(describe(err));
    } finally {
      setActionBusy(null);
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

      {!keyConfigured || editingKey ? (
        <section className="card p-5 sm:p-6">
          <h2 className="font-grotesk text-lg text-ink-900 dark:text-paper-50">
            {t("agents.key_title")}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-600 dark:text-umber-200">
            {t("agents.key_body")}
          </p>
          <KeyGuide />
          <form onSubmit={saveKey} className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-start">
            <div className="relative min-w-0 flex-1">
              <input
                type={showKey ? "text" : "password"}
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                placeholder={t("agents.key_placeholder")}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-label={t("agents.key_title")}
                aria-invalid={keyLooksWrong || undefined}
                className="w-full rounded-xl border border-[rgb(0_0_0/0.12)] bg-paper-50 py-2 pr-11 pl-3 text-base text-ink-900 dark:border-[rgb(255_255_255/0.12)] dark:bg-umber-800 dark:text-paper-50"
              />
              {/* Lets the user check what they pasted; the key itself is never echoed elsewhere. */}
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? t("agents.key_hide") : t("agents.key_show")}
                aria-pressed={showKey}
                className="absolute top-1/2 right-1 -translate-y-1/2 rounded-lg p-2 text-ink-500 touch-manipulation dark:text-umber-300"
              >
                {showKey ? (
                  <EyeOff size={18} strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <Eye size={18} strokeWidth={1.5} aria-hidden="true" />
                )}
              </button>
              {keyLooksWrong && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                  {t("agents.key_format_hint")}
                </p>
              )}
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                className="btn-primary touch-manipulation"
                disabled={savingKey || !keyLooksRight}
              >
                {t("agents.key_save")}
              </button>
              {keyConfigured && (
                <button
                  type="button"
                  onClick={closeKeyForm}
                  className="btn-ghost touch-manipulation"
                >
                  {t("common.cancel")}
                </button>
              )}
            </div>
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
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={openKeyForm}
                className="btn-ghost btn-sm touch-manipulation"
              >
                {t("agents.key_change")}
              </button>
              <button
                type="button"
                onClick={removeKey}
                className="btn-ghost btn-sm touch-manipulation"
              >
                {t("agents.key_remove")}
              </button>
            </div>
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
                        {m.toolsUsed.some((name) => isWriteTool(name))
                          ? t("agents.changed_plan")
                          : t("agents.checked_data")}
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

              {actions.length > 0 && (
                <div className="flex flex-col gap-2">
                  <p className="text-xs font-medium text-ink-700 dark:text-umber-100">
                    {t("agents.actions_title")}
                  </p>
                  {actions.map((action) => (
                    <ActionCard
                      key={action.id}
                      action={action}
                      busy={actionBusy === action.id}
                      onConfirm={() => void confirmAction(action)}
                      onDismiss={() => void dismissAction(action)}
                    />
                  ))}
                </div>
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

/** The numbered walk from "I have no key" to a pasted one. Open by default:
 *  the people who land here are the ones who have not done this before. */
function KeyGuide() {
  const { t } = useT();
  const steps = [
    t("agents.key_guide_step1"),
    t("agents.key_guide_step2"),
    t("agents.key_guide_step3"),
    t("agents.key_guide_step4"),
    t("agents.key_guide_step5"),
  ];
  return (
    <details
      open
      className="group mt-4 rounded-xl border border-[rgb(0_0_0/0.12)] bg-paper-50 px-4 py-3 dark:border-[rgb(255_255_255/0.12)] dark:bg-umber-800"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium text-ink-900 touch-manipulation dark:text-paper-50 [&::-webkit-details-marker]:hidden">
        {t("agents.key_guide_toggle")}
        <ChevronDown
          size={16}
          strokeWidth={1.5}
          aria-hidden="true"
          className="shrink-0 transition-transform group-open:rotate-180"
        />
      </summary>
      <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-sm text-ink-700 marker:text-ink-500 dark:text-umber-100 dark:marker:text-umber-300">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-ink-500 dark:text-umber-300">{t("agents.key_guide_note")}</p>
      <a
        href={CONSOLE_KEYS_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-3 inline-flex items-center gap-1 text-sm text-ink-900 underline [text-underline-offset:0.2em] touch-manipulation dark:text-paper-50"
      >
        {t("agents.key_guide_open")}
      </a>
    </details>
  );
}

/** One proposed change, worded from its raw values. Nothing has been written
 *  yet: the card is the couple's only way to let it happen. */
function ActionCard({
  action,
  busy,
  onConfirm,
  onDismiss,
}: {
  action: AgentAction;
  busy: boolean;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  const { t, locale } = useT();
  const fieldLabel: Record<string, string> = {
    rsvp_status: t("agents.action_field_rsvp"),
    paid: t("agents.action_field_paid"),
    planned: t("agents.action_field_planned"),
    actual: t("agents.action_field_actual"),
    decision: t("agents.action_field_decision"),
  };
  const valueLabel = (field: string, v: string | number | null): string => {
    if (v === null) return "-";
    if (typeof v === "number") {
      return action.currency ? formatMoney(v, action.currency as Currency, locale) : String(v);
    }
    const keyed: Record<string, string> = {
      yes: t("agents.value_yes"),
      maybe: t("agents.value_maybe"),
      no: t("agents.value_no"),
      pending: t("agents.value_pending"),
      paid: t("agents.value_paid"),
      unpaid: t("agents.value_unpaid"),
      accept: t("agents.value_accept"),
      decline: t("agents.value_decline"),
    };
    return keyed[v] ?? v;
  };
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-[rgb(0_0_0/0.12)] bg-paper-50 p-3 dark:border-[rgb(255_255_255/0.12)] dark:bg-umber-800">
      <p className="text-sm font-medium text-ink-900 dark:text-paper-50">{action.subject}</p>
      <ul className="flex flex-col gap-0.5 text-sm text-ink-700 dark:text-umber-100">
        {action.changes.map((c) => (
          <li key={`${c.field}-${String(c.to)}`}>
            {fieldLabel[c.field] ?? c.field}: {valueLabel(c.field, c.from)} →{" "}
            {valueLabel(c.field, c.to)}
          </li>
        ))}
      </ul>
      <p className="text-xs text-ink-500 dark:text-umber-300">{t("agents.action_pending_note")}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="btn-primary btn-sm touch-manipulation"
        >
          {t("agents.action_confirm")}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          disabled={busy}
          className="btn-ghost btn-sm touch-manipulation"
        >
          {t("agents.action_dismiss")}
        </button>
      </div>
    </div>
  );
}
