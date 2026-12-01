// Bring-your-own-agent domain: the user's API key, their agents, and the runs.
//
// Trust boundary, in one sentence: an agent runs on the USER'S key, and every
// tool it can call is a fixed, read-only query bound to THE USER'S COUPLE. The
// model never writes SQL, never names a couple id, and never sees a contact
// detail a guest did not give us for the couple's own use (no emails, no phone
// numbers, no invite codes).
//
// The key is AES-256-GCM encrypted (lib/google_calendar.ts) and is only ever
// decrypted inside runAgent, for the duration of one run.

import {
  AGENT_MODELS,
  type AgentKeyStatus,
  type AgentModel,
  DEFAULT_AGENT_MODEL,
  type UserAgent,
  type UserAgentRun,
  type UserAgentRunResult,
} from "@shared/user_agents";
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

const MAX_AGENTS_PER_USER = 20;
const MAX_NAME = 80;
const MAX_INSTRUCTIONS = 4000;
const MAX_PROMPT = 4000;
/** Upper bound on model round-trips for one run, so a confused agent cannot loop. */
const MAX_STEPS = 6;
/** Tool results are capped so one large table cannot swamp the context window. */
const MAX_TOOL_CHARS = 20_000;
const TOOL_ROW_LIMIT = 300;

const RSVP_STATUSES = ["pending", "yes", "no", "maybe"] as const;

// ─── API key ─────────────────────────────────────────────────────────────────

const KEY_PATTERN = /^sk-ant-[A-Za-z0-9_-]{10,250}$/;

interface KeyRow {
  key_enc: string;
  key_hint: string;
}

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
      {
        code: "invalid_agent_key",
      },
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
  const row = db
    .prepare("SELECT key_enc, key_hint FROM user_agent_keys WHERE user_id = ?")
    .get(userId) as KeyRow | null;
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

export function listRuns(userId: number, agentId: number): UserAgentRun[] {
  ownedAgentRow(userId, agentId);
  const rows = db
    .prepare(
      "SELECT id, agent_id, prompt, output, status, error_code, tools_used, created_at FROM user_agent_runs WHERE agent_id = ? AND user_id = ? ORDER BY id DESC LIMIT 50",
    )
    .all(agentId, userId) as {
    id: number;
    agent_id: number;
    prompt: string;
    output: string | null;
    status: "ok" | "error";
    error_code: string | null;
    tools_used: string;
    created_at: number;
  }[];
  return rows.map((r) => ({
    id: r.id,
    agentId: r.agent_id,
    prompt: r.prompt,
    output: r.output,
    status: r.status,
    errorCode: r.error_code,
    toolsUsed: JSON.parse(r.tools_used) as string[],
    createdAt: r.created_at,
  }));
}

// ─── Tools (read-only, couple-scoped) ────────────────────────────────────────

export const AGENT_TOOL_DEFS: AgentToolDef[] = [
  {
    name: "get_wedding_overview",
    description:
      "The couple's wedding basics: display name, wedding date, guest target, budget ceiling and its currency, venue name and city.",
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
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_budget_lines",
    description:
      "Budget lines: category, label, planned, actual and paid amounts, in the couple's currency.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_planning_items",
    description: "Planning tasks and decisions: title, kind, due date, whether done, topic.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
];

function runOverview(coupleId: number): unknown {
  return db
    .prepare(
      `SELECT display_name, wedding_date, target_guest_count, target_guest_count_min,
              target_guest_count_max, budget_ceiling_huf, currency, venue_name, venue_city
         FROM couples WHERE id = ?`,
    )
    .get(coupleId);
}

function runListGuests(coupleId: number, input: Record<string, unknown>): unknown[] {
  const status = (RSVP_STATUSES as readonly string[]).includes(String(input.rsvp_status))
    ? String(input.rsvp_status)
    : null;
  const sql = `SELECT full_name, group_tag, rsvp_status, meal_choice, dietary,
                      is_plus_one, plus_one_name, plus_one_meal
                 FROM guests
                WHERE couple_id = ? AND (? IS NULL OR rsvp_status = ?)
                ORDER BY full_name
                LIMIT ${TOOL_ROW_LIMIT}`;
  return db.prepare(sql).all(coupleId, status, status) as unknown[];
}

function runListBudgetLines(coupleId: number): unknown[] {
  return db
    .prepare(
      `SELECT category, label, planned_huf AS planned_amount, actual_huf AS actual_amount,
              paid_huf AS paid_amount
         FROM budget_lines WHERE couple_id = ? ORDER BY category, id LIMIT ${TOOL_ROW_LIMIT}`,
    )
    .all(coupleId) as unknown[];
}

function runListPlanningItems(coupleId: number): unknown[] {
  return db
    .prepare(
      `SELECT title, kind, due_date, done, topic FROM planning_items
        WHERE couple_id = ? ORDER BY due_date IS NULL, due_date, id LIMIT ${TOOL_ROW_LIMIT}`,
    )
    .all(coupleId) as unknown[];
}

/** Runs one tool for one couple. Unknown names are an error result, not a throw. */
export function executeAgentTool(
  coupleId: number,
  name: string,
  input: Record<string, unknown>,
): { content: string; isError: boolean } {
  let data: unknown;
  switch (name) {
    case "get_wedding_overview":
      data = runOverview(coupleId);
      break;
    case "list_guests":
      data = runListGuests(coupleId, input);
      break;
    case "list_budget_lines":
      data = runListBudgetLines(coupleId);
      break;
    case "list_planning_items":
      data = runListPlanningItems(coupleId);
      break;
    default:
      return { content: `Unknown tool ${name}`, isError: true };
  }
  let text = JSON.stringify(data ?? null, null, 2);
  if (text.length > MAX_TOOL_CHARS) text = `${text.slice(0, MAX_TOOL_CHARS)}\n...[truncated]`;
  return { content: text, isError: false };
}

// ─── Run loop ────────────────────────────────────────────────────────────────

const SYSTEM_BASE = `You are a personal assistant for a couple planning their wedding, running inside the Weddly app.
You can read the couple's own data with the tools provided. You cannot change anything.
Only state figures the tools returned; say so plainly when the data does not answer the question.`;

/** Deterministic stand-in for the model, used when AGENT_FAKE=1 (tests only).
 *  It calls one tool, then answers from what the tool returned, so the whole
 *  loop (tool_use -> executor -> tool_result -> final text) runs with no network. */
function fakeTurn(messages: AgentMessage[]): AgentTurn {
  const last = messages[messages.length - 1];
  if (last && typeof last.content === "string") {
    return {
      content: [{ type: "tool_use", id: "fake_1", name: "list_guests", input: {} }],
      stopReason: "tool_use",
    };
  }
  const result = Array.isArray(last?.content)
    ? last.content.find(
        (b): b is Extract<AgentBlock, { type: "tool_result" }> => b.type === "tool_result",
      )
    : undefined;
  let count = 0;
  try {
    const parsed = JSON.parse(result?.content ?? "[]");
    count = Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    count = 0;
  }
  return {
    content: [{ type: "text", text: `FAKE: the guest list has ${count} entries.` }],
    stopReason: "end_turn",
  };
}

function agentFake(): boolean {
  return process.env.AGENT_FAKE === "1";
}

function recordRun(
  userId: number,
  agentId: number,
  prompt: string,
  output: string | null,
  status: "ok" | "error",
  errorCode: string | null,
  toolsUsed: string[],
): number {
  const info = db
    .prepare(
      "INSERT INTO user_agent_runs (agent_id, user_id, prompt, output, status, error_code, tools_used, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(agentId, userId, prompt, output, status, errorCode, JSON.stringify(toolsUsed), Date.now());
  return Number(info.lastInsertRowid);
}

const AGENT_ERROR_STATUS: Record<string, number> = {
  key_rejected: 422,
  timeout: 504,
  refused: 422,
  upstream_error: 502,
};

export async function runAgent(
  userId: number,
  agentId: number,
  rawPrompt: unknown,
): Promise<UserAgentRunResult> {
  const agent = toAgent(ownedAgentRow(userId, agentId));
  const prompt = typeof rawPrompt === "string" ? rawPrompt.trim() : "";
  if (prompt.length < 1 || prompt.length > MAX_PROMPT) {
    throw new HttpError(400, `Prompt must be 1-${MAX_PROMPT} characters`, {
      code: "invalid_prompt",
    });
  }

  const apiKey = readKey(userId);
  if (!apiKey) {
    throw new HttpError(409, "Add your Anthropic API key before running an agent", {
      code: "agent_key_missing",
    });
  }
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet", { code: "no_couple" });

  const system = agent.instructions ? `${SYSTEM_BASE}\n\n${agent.instructions}` : SYSTEM_BASE;
  const messages: AgentMessage[] = [{ role: "user", content: prompt }];
  const toolsUsed: string[] = [];

  const fail = (code: string, status: number, message: string): never => {
    recordRun(userId, agentId, prompt, null, "error", code, toolsUsed);
    throw new HttpError(status, message, { code });
  };

  try {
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
        const output = turn.content
          .filter((b): b is Extract<AgentBlock, { type: "text" }> => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        const runId = recordRun(userId, agentId, prompt, output, "ok", null, toolsUsed);
        return { runId, output, toolsUsed };
      }

      const results: AgentBlock[] = calls.map((call) => {
        toolsUsed.push(call.name);
        const input = (call.input && typeof call.input === "object" ? call.input : {}) as Record<
          string,
          unknown
        >;
        const outcome = executeAgentTool(couple.id, call.name, input);
        return {
          type: "tool_result",
          tool_use_id: call.id,
          content: outcome.content,
          is_error: outcome.isError,
        };
      });
      messages.push({ role: "user", content: results });
    }
    return fail("step_limit", 422, "The agent did not finish within its step limit.");
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof AgentApiError) {
      const status = AGENT_ERROR_STATUS[err.code] ?? 502;
      return fail(
        err.code === "key_rejected" ? "agent_key_rejected" : err.code,
        status,
        err.message,
      );
    }
    throw err;
  }
}
