// Bring-your-own-agent domain: the user's API key, their agents, and each agent's
// chat conversation.
//
// Trust boundary, in one sentence: an agent runs on the USER'S key, and every
// tool it can call is a fixed query bound to THE USER'S COUPLE. The model never
// writes SQL, never names a couple id, and never sees a contact detail (no guest
// or party emails, phone numbers or invite codes). Almost every tool is
// read-only; the seating tools (domain/agent_seating.ts) are the only writes, and
// they run through the seating editor's own rules: billing gate, audit log.
//
// The key is AES-256-GCM encrypted (lib/google_calendar.ts) and is only ever
// decrypted inside sendMessage, for the duration of one reply.

import {
  AGENT_MODELS,
  type AgentChatMessage,
  type AgentChatReply,
  type AgentKeyStatus,
  type AgentModel,
  DEFAULT_AGENT_MODEL,
  type UserAgent,
} from "@shared/user_agents";
import { WEDDING_PARTY_ROLES } from "@shared/types";
import { db } from "../db";
import { addAuditLog } from "../lib/audit";
import {
  type AgentBlock,
  type AgentMessage,
  AgentApiError,
  type AgentToolDef,
  type AgentTurn,
  runAgentTurn,
} from "../lib/agent_client";
import { decryptToken, encryptToken } from "../lib/google_calendar";
import { HttpError } from "../lib/http";
import { getCoupleForUser } from "./couples";
import {
  ACTION_TOOL_DEFS,
  ACTION_TOOL_NAMES,
  executeActionTool,
  listOpenActions,
} from "./agent_actions";
import { AGENT_READ_TOOL_DEFS, localToday, runAgentReadTool } from "./agent_reads";
import {
  SEATING_TOOL_DEFS,
  SeatingToolError,
  executeSeatingTool,
  isSeatingTool,
} from "./agent_seating";

const MAX_AGENTS_PER_USER = 20;
const MAX_NAME = 80;
const MAX_INSTRUCTIONS = 4000;
const MAX_MESSAGE = 4000;
/** Stored messages sent back to the model as conversation context. */
const HISTORY_MESSAGES = 20;
/** Messages returned when the chat is opened. */
const THREAD_MESSAGES = 200;
/** Upper bound on model round-trips for one reply, so an agent cannot loop. */
const MAX_STEPS = 6;
/** Tool results are capped so one large table cannot swamp the context window. */
const MAX_TOOL_CHARS = 20_000;
const TOOL_ROW_LIMIT = 300;

const RSVP_STATUSES = ["pending", "yes", "no", "maybe"] as const;

// ─── API key ─────────────────────────────────────────────────────────────────

const KEY_PATTERN = /^sk-ant-[A-Za-z0-9_-]{10,250}$/;

export function agentKeyStatus(userId: number): AgentKeyStatus {
  const row = db.prepare("SELECT key_hint FROM user_agent_keys WHERE user_id = ?").get(userId) as {
    key_hint: string;
  } | null;
  return row ? { configured: true, hint: row.key_hint } : { configured: false, hint: null };
}

export function saveAgentKey(userId: number, rawKey: unknown): AgentKeyStatus {
  const key = typeof rawKey === "string" ? rawKey.trim() : "";
  if (!KEY_PATTERN.test(key)) {
    throw new HttpError(
      400,
      "That does not look like an Anthropic API key (it starts with sk-ant-).",
      { code: "invalid_agent_key" },
    );
  }
  const now = Date.now();
  db.prepare(
    `INSERT INTO user_agent_keys (user_id, key_enc, key_hint, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET key_enc = excluded.key_enc,
       key_hint = excluded.key_hint, updated_at = excluded.updated_at`,
  ).run(userId, encryptToken(key), key.slice(-4), now, now);
  addAuditLog({
    actor_user_id: userId,
    couple_id: null,
    action: "user_agent_key.saved",
    target_kind: "user_agent_key",
    target_id: userId,
    after: { hint: key.slice(-4) },
  });
  return agentKeyStatus(userId);
}

export function deleteAgentKey(userId: number): AgentKeyStatus {
  db.prepare("DELETE FROM user_agent_keys WHERE user_id = ?").run(userId);
  addAuditLog({
    actor_user_id: userId,
    couple_id: null,
    action: "user_agent_key.deleted",
    target_kind: "user_agent_key",
    target_id: userId,
  });
  return { configured: false, hint: null };
}

function readKey(userId: number): string | null {
  const row = db.prepare("SELECT key_enc FROM user_agent_keys WHERE user_id = ?").get(userId) as {
    key_enc: string;
  } | null;
  if (!row) return null;
  return decryptToken(row.key_enc);
}

// ─── Agents ──────────────────────────────────────────────────────────────────

interface AgentRow {
  id: number;
  name: string;
  instructions: string;
  model: string;
  created_at: number;
  updated_at: number;
}

function toAgent(row: AgentRow): UserAgent {
  return {
    id: row.id,
    name: row.name,
    instructions: row.instructions,
    model: (AGENT_MODELS as readonly string[]).includes(row.model)
      ? (row.model as AgentModel)
      : DEFAULT_AGENT_MODEL,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (name.length < 1 || name.length > MAX_NAME) {
    throw new HttpError(400, `Name must be 1-${MAX_NAME} characters`, { code: "invalid_agent" });
  }
  return name;
}

function parseInstructions(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string" || raw.length > MAX_INSTRUCTIONS) {
    throw new HttpError(400, `Instructions must be at most ${MAX_INSTRUCTIONS} characters`, {
      code: "invalid_agent",
    });
  }
  return raw.trim();
}

function parseModel(raw: unknown): AgentModel {
  if (raw === undefined || raw === null) return DEFAULT_AGENT_MODEL;
  if (typeof raw !== "string" || !(AGENT_MODELS as readonly string[]).includes(raw)) {
    throw new HttpError(400, "Unknown model", { code: "invalid_agent" });
  }
  return raw as AgentModel;
}

/** Changes the couple has not yet confirmed or refused, for one of their agents. */
export function openActionsFor(userId: number, agentId: number) {
  ownedAgentRow(userId, agentId);
  return listOpenActions(userId, agentId);
}

export function listAgents(userId: number): UserAgent[] {
  const rows = db
    .prepare("SELECT * FROM user_agents WHERE user_id = ? ORDER BY id")
    .all(userId) as AgentRow[];
  return rows.map(toAgent);
}

function ownedAgentRow(userId: number, agentId: number): AgentRow {
  const row = db
    .prepare("SELECT * FROM user_agents WHERE id = ? AND user_id = ?")
    .get(agentId, userId) as AgentRow | null;
  // 404 for someone else's agent, so ids cannot be probed.
  if (!row) throw new HttpError(404, "Agent not found");
  return row;
}

export function createAgent(
  userId: number,
  body: { name?: unknown; instructions?: unknown; model?: unknown },
): UserAgent {
  const count = (
    db.prepare("SELECT COUNT(*) AS n FROM user_agents WHERE user_id = ?").get(userId) as {
      n: number;
    }
  ).n;
  if (count >= MAX_AGENTS_PER_USER) {
    throw new HttpError(409, `You can have at most ${MAX_AGENTS_PER_USER} agents`, {
      code: "agent_limit",
    });
  }
  const now = Date.now();
  const info = db
    .prepare(
      "INSERT INTO user_agents (user_id, name, instructions, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      userId,
      parseName(body.name),
      parseInstructions(body.instructions),
      parseModel(body.model),
      now,
      now,
    );
  return toAgent(ownedAgentRow(userId, Number(info.lastInsertRowid)));
}

export function updateAgent(
  userId: number,
  agentId: number,
  body: { name?: unknown; instructions?: unknown; model?: unknown },
): UserAgent {
  const current = ownedAgentRow(userId, agentId);
  // PATCH semantics: absent keys keep their stored value.
  const name = body.name === undefined ? current.name : parseName(body.name);
  const instructions =
    body.instructions === undefined ? current.instructions : parseInstructions(body.instructions);
  const model = body.model === undefined ? parseModel(current.model) : parseModel(body.model);
  db.prepare(
    "UPDATE user_agents SET name = ?, instructions = ?, model = ?, updated_at = ? WHERE id = ? AND user_id = ?",
  ).run(name, instructions, model, Date.now(), agentId, userId);
  return toAgent(ownedAgentRow(userId, agentId));
}

export function deleteAgent(userId: number, agentId: number): void {
  ownedAgentRow(userId, agentId);
  db.prepare("DELETE FROM user_agents WHERE id = ? AND user_id = ?").run(agentId, userId);
}

// ─── Chat thread ─────────────────────────────────────────────────────────────

interface MessageRow {
  id: number;
  role: "user" | "assistant";
  content: string;
  tools_used: string;
  created_at: number;
}

function toChatMessage(row: MessageRow): AgentChatMessage {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    toolsUsed: JSON.parse(row.tools_used) as string[],
    createdAt: row.created_at,
  };
}

/** The agent's conversation, oldest first. */
export function listMessages(userId: number, agentId: number): AgentChatMessage[] {
  ownedAgentRow(userId, agentId);
  const rows = db
    .prepare(
      `SELECT * FROM (
         SELECT id, role, content, tools_used, created_at FROM user_agent_messages
          WHERE agent_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?
       ) ORDER BY id`,
    )
    .all(agentId, userId, THREAD_MESSAGES) as MessageRow[];
  return rows.map(toChatMessage);
}

/** Forgets the conversation. The agent and its key are kept. */
export function clearMessages(userId: number, agentId: number): void {
  ownedAgentRow(userId, agentId);
  db.prepare("DELETE FROM user_agent_messages WHERE agent_id = ? AND user_id = ?").run(
    agentId,
    userId,
  );
}

/** The last stored exchanges as plain text. Tool calls are not replayed; the agent
 *  re-reads the couple's data for each new question, so answers reflect current data. */
function historyFor(userId: number, agentId: number): AgentMessage[] {
  const rows = db
    .prepare(
      `SELECT role, content FROM user_agent_messages
        WHERE agent_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?`,
    )
    .all(agentId, userId, HISTORY_MESSAGES) as { role: "user" | "assistant"; content: string }[];
  const ordered = rows.reverse();
  // Stored turns come in user/assistant pairs, so a window that starts on an
  // assistant turn drops that one message to keep the model's view well-formed.
  const start = ordered[0]?.role === "assistant" ? 1 : 0;
  return ordered.slice(start).map((r) => ({ role: r.role, content: r.content }));
}

// ─── Tools (read-only, couple-scoped) ────────────────────────────────────────

export const AGENT_TOOL_DEFS: AgentToolDef[] = [
  {
    name: "get_wedding_overview",
    description:
      "The couple's wedding basics: display name, wedding date, guest target, budget ceiling, currency, venue name and city.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_guests",
    description:
      "The guest list: name, group, RSVP status, meal choice, dietary notes, plus-one. Contact details are not included.",
    input_schema: {
      type: "object",
      properties: {
        rsvp_status: {
          type: "string",
          enum: [...RSVP_STATUSES],
          description: "Only guests with this RSVP status.",
        },
        search: { type: "string", description: "Matches part of the guest's name or group." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_wedding_party",
    description:
      "The wedding party: each person's name, role (e.g. best_man, bride_witness, bridesmaid), role label, which ceremony, and whether they said yes. Contact details are not included.",
    input_schema: {
      type: "object",
      properties: {
        role: {
          type: "string",
          enum: [...WEDDING_PARTY_ROLES],
          description: "Only people with this role.",
        },
        search: { type: "string", description: "Matches part of the person's name or role label." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_suppliers",
    description:
      "The vendors the couple has booked or is considering: name, category (e.g. cake_dessert, venue), price in the couple's currency, paid flag, notes. Contact details are not included.",
    input_schema: {
      type: "object",
      properties: {
        search: {
          type: "string",
          description: "Matches part of the vendor's name or category, e.g. 'cake'.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_budget_lines",
    description:
      "Budget lines: category, label, planned, actual and paid amounts, in the couple's currency.",
    input_schema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Matches part of the category or label." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_planning_items",
    description:
      "Planning items: tasks (with due date and done flag), ideas and the day-of schedule (with scheduled time). Filter by kind, or ask for open tasks only to see what is still to do.",
    input_schema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["task", "idea", "schedule"],
          description: "Only this kind of item.",
        },
        open_only: { type: "boolean", description: "Only tasks not yet done." },
        search: { type: "string", description: "Matches part of the title or topic." },
      },
      additionalProperties: false,
    },
  },
  ...AGENT_READ_TOOL_DEFS,
  ...SEATING_TOOL_DEFS,
  ...ACTION_TOOL_DEFS,
];

/** LIKE pattern for a user-typed search. Escapes the LIKE wildcards so "100%" means 100%. */
function likeTerm(input: Record<string, unknown>): string | null {
  const raw = typeof input.search === "string" ? input.search.trim() : "";
  if (!raw) return null;
  return `%${raw.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function coupleCurrency(coupleId: number): string {
  const row = db.prepare("SELECT currency FROM couples WHERE id = ?").get(coupleId) as {
    currency: string | null;
  } | null;
  return row?.currency ?? "EUR";
}

function runOverview(coupleId: number): unknown {
  return db
    .prepare(
      `SELECT display_name, wedding_date, target_guest_count, target_guest_count_min,
              target_guest_count_max, budget_ceiling_huf AS budget_ceiling, currency,
              venue_name, venue_city
         FROM couples WHERE id = ?`,
    )
    .get(coupleId);
}

function runListGuests(coupleId: number, input: Record<string, unknown>): unknown[] {
  const status = (RSVP_STATUSES as readonly string[]).includes(String(input.rsvp_status))
    ? String(input.rsvp_status)
    : null;
  const term = likeTerm(input);
  const sql = `SELECT full_name, group_tag, rsvp_status, meal_choice, dietary,
                      is_plus_one, plus_one_name, plus_one_meal
                 FROM guests
                WHERE couple_id = ?
                  AND (? IS NULL OR rsvp_status = ?)
                  AND (? IS NULL OR full_name LIKE ? ESCAPE '\\' OR group_tag LIKE ? ESCAPE '\\')
                ORDER BY full_name
                LIMIT ${TOOL_ROW_LIMIT}`;
  return db.prepare(sql).all(coupleId, status, status, term, term, term) as unknown[];
}

function runListWeddingParty(coupleId: number, input: Record<string, unknown>): unknown[] {
  const role = (WEDDING_PARTY_ROLES as readonly string[]).includes(String(input.role))
    ? String(input.role)
    : null;
  const term = likeTerm(input);
  return db
    .prepare(
      `SELECT name, role, role_label, ceremony, status FROM wedding_party_members
        WHERE couple_id = ?
          AND (? IS NULL OR role = ?)
          AND (? IS NULL OR name LIKE ? ESCAPE '\\' OR role_label LIKE ? ESCAPE '\\' OR role LIKE ? ESCAPE '\\')
        ORDER BY id LIMIT ${TOOL_ROW_LIMIT}`,
    )
    .all(coupleId, role, role, term, term, term, term) as unknown[];
}

function runListSuppliers(coupleId: number, input: Record<string, unknown>): unknown[] {
  const term = likeTerm(input);
  return db
    .prepare(
      `SELECT name, category, price_huf AS price, paid, notes FROM couple_suppliers
        WHERE couple_id = ?
          AND (? IS NULL OR name LIKE ? ESCAPE '\\' OR category LIKE ? ESCAPE '\\')
        ORDER BY category, name LIMIT ${TOOL_ROW_LIMIT}`,
    )
    .all(coupleId, term, term, term) as unknown[];
}

function runListBudgetLines(coupleId: number, input: Record<string, unknown>): unknown[] {
  const term = likeTerm(input);
  return db
    .prepare(
      `SELECT category, label, planned_huf AS planned_amount, actual_huf AS actual_amount,
              paid_huf AS paid_amount
         FROM budget_lines
        WHERE couple_id = ?
          AND (? IS NULL OR category LIKE ? ESCAPE '\\' OR label LIKE ? ESCAPE '\\')
        ORDER BY category, id LIMIT ${TOOL_ROW_LIMIT}`,
    )
    .all(coupleId, term, term, term) as unknown[];
}

function runListPlanningItems(coupleId: number, input: Record<string, unknown>): unknown[] {
  const term = likeTerm(input);
  const kind = ["task", "idea", "schedule"].includes(String(input.kind))
    ? String(input.kind)
    : null;
  const openOnly = input.open_only === true ? 1 : 0;
  return db
    .prepare(
      `SELECT title, kind, due_date, scheduled_time, done, topic FROM planning_items
        WHERE couple_id = ?
          AND (? IS NULL OR kind = ?)
          AND (? = 0 OR (kind = 'task' AND done = 0))
          AND (? IS NULL OR title LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\')
        ORDER BY due_date IS NULL, due_date, scheduled_time, id LIMIT ${TOOL_ROW_LIMIT}`,
    )
    .all(coupleId, kind, kind, openOnly, term, term, term) as unknown[];
}

/** Runs one tool for one couple. Unknown names are an error result, not a throw.
 *  Seating tools need the acting user, because their writes are audited against
 *  them and checked against that user's billing. */
export function executeAgentTool(
  coupleId: number,
  name: string,
  input: Record<string, unknown>,
  actor?: { userId: number; agentId?: number },
): { content: string; isError: boolean } {
  let data: unknown;
  if (ACTION_TOOL_NAMES.has(name)) {
    if (!actor || actor.agentId === undefined) {
      return { content: "This tool needs a signed-in user.", isError: true };
    }
    try {
      data = executeActionTool(
        { userId: actor.userId, coupleId, agentId: actor.agentId },
        name,
        input,
      );
    } catch (err) {
      if (err instanceof HttpError) return { content: err.message, isError: true };
      throw err;
    }
    return { content: JSON.stringify(data ?? null, null, 2), isError: false };
  }
  if (isSeatingTool(name)) {
    if (!actor) return { content: "This tool needs a signed-in user.", isError: true };
    try {
      data = executeSeatingTool({ userId: actor.userId, coupleId }, name, input);
    } catch (err) {
      if (err instanceof SeatingToolError) return { content: err.message, isError: true };
      throw err;
    }
    return { content: JSON.stringify(data ?? null, null, 2), isError: false };
  }
  switch (name) {
    case "get_wedding_overview":
      data = runOverview(coupleId);
      break;
    case "list_guests":
      data = runListGuests(coupleId, input);
      break;
    case "list_wedding_party":
      data = runListWeddingParty(coupleId, input);
      break;
    case "list_suppliers":
      data = { currency: coupleCurrency(coupleId), suppliers: runListSuppliers(coupleId, input) };
      break;
    case "list_budget_lines":
      data = { currency: coupleCurrency(coupleId), lines: runListBudgetLines(coupleId, input) };
      break;
    case "list_planning_items":
      data = runListPlanningItems(coupleId, input);
      break;
    default: {
      const readOut = runAgentReadTool(coupleId, name, input);
      if (readOut === undefined) return { content: `Unknown tool ${name}`, isError: true };
      data = readOut;
      break;
    }
  }
  let text = JSON.stringify(data ?? null, null, 2);
  if (text.length > MAX_TOOL_CHARS) text = `${text.slice(0, MAX_TOOL_CHARS)}\n...[truncated]`;
  return { content: text, isError: false };
}

// ─── Reply loop ──────────────────────────────────────────────────────────────

const SYSTEM_BASE = `You are a personal assistant for a couple planning their wedding, running inside the Weddly app.
Answer any question about their wedding from the tools: the budget and what is left, payments due, the RSVP picture and headcount, the guest list, who still needs a seat, the seating plan, vendors, gifts, planning tasks and the day-of schedule.
Use the tools for every question about their data; do not guess. When the data does not answer the question, say so plainly and point to where it could be added in Weddly.
Lead with the answer, then the figures behind it. When you see something that needs attention now (an overdue payment, a budget line over its plan, guests without a seat, a task past its due date), say so even if they did not ask.
Dates are relative to the day given below. Amounts are in the currency the tools report.
You can change the seating plan directly, in two ways only: add a long table of a size the couple names, and seat guests who have no seat yet at a table. Seat families first, then friends, when asked to seat people. You cannot move or unseat anyone, or delete anything. Say what you changed in your reply, with the table's label and how many guests were seated.
Money, RSVPs and quote answers are different: you only PROPOSE them, with the propose_* tools, and the couple confirms each one with a button under the chat. Say plainly that it is waiting for their confirmation and that nothing has changed yet. Never say a payment was made, an RSVP changed or a quote was answered until the couple has confirmed.`;

/** Deterministic stand-in for the model, used when AGENT_FAKE=1 (tests only). It
 *  picks a tool from the question's keywords, then answers by quoting the tool
 *  result, so a test can check the reply is grounded in the couple's own rows. */
function fakeTurn(messages: AgentMessage[]): AgentTurn {
  const last = messages[messages.length - 1];
  if (last && typeof last.content === "string") {
    const asksAboutCost = /cake|cost|price|how much/i.test(last.content);
    const call = asksAboutCost
      ? { name: "list_suppliers", input: { search: "cake" } }
      : { name: "list_wedding_party", input: {} };
    return {
      content: [{ type: "tool_use", id: "fake_1", name: call.name, input: call.input }],
      stopReason: "tool_use",
    };
  }
  const result = Array.isArray(last?.content)
    ? last.content.find(
        (b): b is Extract<AgentBlock, { type: "tool_result" }> => b.type === "tool_result",
      )
    : undefined;
  const quoted = (result?.content ?? "").replace(/\s+/g, " ").slice(0, 400);
  return {
    content: [{ type: "text", text: `FAKE: ${quoted}` }],
    stopReason: "end_turn",
  };
}

function agentFake(): boolean {
  return process.env.AGENT_FAKE === "1";
}

const AGENT_ERROR_STATUS: Record<string, number> = {
  key_rejected: 422,
  timeout: 504,
  refused: 422,
  upstream_error: 502,
};

/** Asks the model for one reply, running tool calls until it answers in text. */
async function answer(
  apiKey: string,
  agent: UserAgent,
  actor: { userId: number; coupleId: number },
  messages: AgentMessage[],
): Promise<{ text: string; toolsUsed: string[] }> {
  const dated = `${SYSTEM_BASE}\nToday is ${localToday()}.`;
  const system = agent.instructions ? `${dated}\n\n${agent.instructions}` : dated;
  const toolsUsed: string[] = [];
  for (let step = 0; step < MAX_STEPS; step++) {
    const turn = agentFake()
      ? fakeTurn(messages)
      : await runAgentTurn({
          apiKey,
          model: agent.model,
          system,
          messages,
          tools: AGENT_TOOL_DEFS,
          maxTokens: 2048,
        });
    messages.push({ role: "assistant", content: turn.content });

    const calls = turn.content.filter(
      (b): b is Extract<AgentBlock, { type: "tool_use" }> => b.type === "tool_use",
    );
    if (turn.stopReason !== "tool_use" || calls.length === 0) {
      const text = turn.content
        .filter((b): b is Extract<AgentBlock, { type: "text" }> => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      return { text, toolsUsed };
    }

    const results: AgentBlock[] = calls.map((call) => {
      toolsUsed.push(call.name);
      const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<
        string,
        unknown
      >;
      const outcome = executeAgentTool(actor.coupleId, call.name, input, {
        userId: actor.userId,
        agentId: agent.id,
      });
      return {
        type: "tool_result",
        tool_use_id: call.id,
        content: outcome.content,
        is_error: outcome.isError,
      };
    });
    messages.push({ role: "user", content: results });
  }
  throw new HttpError(422, "The agent did not finish within its step limit.", {
    code: "step_limit",
  });
}

/** One chat turn: the user's message in, the agent's answer out. Both are saved
 *  together, or neither is, so a failed model call leaves the thread untouched. */
export async function sendMessage(
  userId: number,
  agentId: number,
  rawText: unknown,
): Promise<AgentChatReply> {
  const agent = toAgent(ownedAgentRow(userId, agentId));
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (text.length < 1 || text.length > MAX_MESSAGE) {
    throw new HttpError(400, `Message must be 1-${MAX_MESSAGE} characters`, {
      code: "invalid_message",
    });
  }

  const apiKey = readKey(userId);
  if (!apiKey) {
    throw new HttpError(409, "Add your Anthropic API key before chatting with an agent", {
      code: "agent_key_missing",
    });
  }
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet", { code: "no_couple" });

  const messages: AgentMessage[] = [
    ...historyFor(userId, agentId),
    { role: "user", content: text },
  ];

  let reply: { text: string; toolsUsed: string[] };
  try {
    reply = await answer(apiKey, agent, { userId, coupleId: couple.id }, messages);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof AgentApiError) {
      const code = err.code === "key_rejected" ? "agent_key_rejected" : err.code;
      throw new HttpError(AGENT_ERROR_STATUS[err.code] ?? 502, err.message, { code });
    }
    throw err;
  }

  const now = Date.now();
  const insert = db.prepare(
    "INSERT INTO user_agent_messages (agent_id, user_id, role, content, tools_used, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const saved = db.transaction(() => {
    const userRow = insert.run(agentId, userId, "user", text, "[]", now);
    const assistantRow = insert.run(
      agentId,
      userId,
      "assistant",
      reply.text,
      JSON.stringify(reply.toolsUsed),
      now,
    );
    return {
      userId: Number(userRow.lastInsertRowid),
      assistantId: Number(assistantRow.lastInsertRowid),
    };
  })();

  return {
    userMessage: {
      id: saved.userId,
      role: "user",
      content: text,
      toolsUsed: [],
      createdAt: now,
    },
    assistantMessage: {
      id: saved.assistantId,
      role: "assistant",
      content: reply.text,
      toolsUsed: reply.toolsUsed,
      createdAt: now,
    },
  };
}
