// Bring-your-own-agent endpoints. A user stores their own Anthropic key, creates
// agents, and chats with them. All routes are per-user (requireAuth); nothing here
// is couple-shared, because the key belongs to one person.
//
//   GET    /api/agents/key                 { configured, hint }   (never the key)
//   PUT    /api/agents/key                 body { api_key }
//   DELETE /api/agents/key
//   GET    /api/agents                     list
//   POST   /api/agents                     body { name, instructions?, model? }
//   PATCH  /api/agents/:id                 partial update
//   DELETE /api/agents/:id
//   GET    /api/agents/:id/messages        the chat thread, oldest first
//   POST   /api/agents/:id/messages        body { text } -> { userMessage, assistantMessage }
//   DELETE /api/agents/:id/messages        clear the thread (keeps the agent and key)
//
// Sends are rate-limited per user: each reply is a model call on the user's own
// key, but a script looping over the endpoint should still not hammer the API
// from our hostname.

import {
  agentKeyStatus,
  clearMessages,
  createAgent,
  deleteAgent,
  deleteAgentKey,
  listAgents,
  listMessages,
  saveAgentKey,
  sendMessage,
  updateAgent,
} from "../domain/user_agents";
import { type Ctx, HttpError, json, readJson, requireAuth, type Router } from "../lib/http";
import { rateLimit } from "../lib/rate_limit";

const AGENT_SEND_BUCKET = { capacity: 20, refillRate: 1 / 20 };

function parseId(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "Invalid agent id");
  return n;
}

async function handleKeyStatus(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  return json(agentKeyStatus(userId));
}

async function handleKeySave(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const body = await readJson<{ api_key?: unknown }>(ctx.req);
  return json(saveAgentKey(userId, body.api_key));
}

async function handleKeyDelete(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  return json(deleteAgentKey(userId));
}

async function handleList(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  return json({ agents: listAgents(userId) });
}

async function handleCreate(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const body = await readJson<{ name?: unknown; instructions?: unknown; model?: unknown }>(ctx.req);
  return json(createAgent(userId, body), { status: 201 });
}

async function handlePatch(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const body = await readJson<{ name?: unknown; instructions?: unknown; model?: unknown }>(ctx.req);
  return json(updateAgent(userId, parseId(ctx.params.id), body));
}

async function handleDelete(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  deleteAgent(userId, parseId(ctx.params.id));
  return json({ ok: true });
}

async function handleMessages(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  return json({ messages: listMessages(userId, parseId(ctx.params.id)) });
}

async function handleSend(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  rateLimit(`user:${userId}`, "agent_send", AGENT_SEND_BUCKET);
  const body = await readJson<{ text?: unknown }>(ctx.req);
  return json(await sendMessage(userId, parseId(ctx.params.id), body.text));
}

async function handleClear(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  clearMessages(userId, parseId(ctx.params.id));
  return json({ ok: true });
}

export function registerUserAgentRoutes(router: Router) {
  router.get("/api/agents/key", handleKeyStatus, true);
  router.put("/api/agents/key", handleKeySave, true);
  router.delete("/api/agents/key", handleKeyDelete, true);
  router.get("/api/agents", handleList, true);
  router.post("/api/agents", handleCreate, true);
  router.patch("/api/agents/:id", handlePatch, true);
  router.delete("/api/agents/:id", handleDelete, true);
  router.get("/api/agents/:id/messages", handleMessages, true);
  router.post("/api/agents/:id/messages", handleSend, true);
  router.delete("/api/agents/:id/messages", handleClear, true);
}
