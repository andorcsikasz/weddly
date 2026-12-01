import { beforeAll, describe, expect, test } from "bun:test";
import "../setup";
import { db } from "../../src/db";
import { executeAgentTool } from "../../src/domain/user_agents";
import { bootstrapCouple, req, wipeAll } from "../helpers";

// Bring-your-own-agent: a user's own Anthropic key, their agents, and each agent's
// chat thread. Runs with AGENT_FAKE=1 (tests/setup.ts): the scripted model picks a
// tool from the question's keywords and quotes the tool's result, so an answer
// that names the couple's witness or cake price proves the reply was read from
// their rows. What is under test is everything around the model: key storage,
// couple scoping, ownership, the thread, and the search that the tools run.

const VALID_KEY = "sk-ant-api03-TESTKEY1234567890abcd";

async function user(email: string): Promise<{ token: string; coupleId: number }> {
  return bootstrapCouple(email);
}

/** Error bodies are { error, detail }; the domain passes its machine code as detail.code. */
function codeOf(data: unknown): string | undefined {
  return (data as { detail?: { code?: string } }).detail?.code;
}

function addGuest(coupleId: number, name: string, rsvp = "pending"): void {
  const now = Date.now();
  db.prepare(
    "INSERT INTO guests (couple_id, full_name, rsvp_status, invite_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(coupleId, name, rsvp, `T${coupleId}${name.length}${now}`, now, now);
}

function addWitness(coupleId: number, name: string): void {
  const now = Date.now();
  db.prepare(
    "INSERT INTO wedding_party_members (couple_id, name, role, role_label, status, created_at, updated_at) VALUES (?, ?, 'bride_witness', 'Tanú', 'said_yes', ?, ?)",
  ).run(coupleId, name, now, now);
}

function addCake(coupleId: number, name: string, priceHuf: number): void {
  const now = Date.now();
  db.prepare(
    "INSERT INTO couple_suppliers (id, couple_id, name, category, price_huf, paid, created_at, updated_at) VALUES (?, ?, ?, 'cake_dessert', ?, 0, ?, ?)",
  ).run(
    `sup_${coupleId}_${now}_${Math.random().toString(36).slice(2, 8)}`,
    coupleId,
    name,
    priceHuf,
    now,
    now,
  );
}

interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  toolsUsed: string[];
}

describe("user agents: API key", () => {
  let a: { token: string; coupleId: number };

  beforeAll(async () => {
    wipeAll();
    a = await user("agent-key@weddly.test");
  });

  test("status is unconfigured until a key is saved", async () => {
    const r = await req<{ configured: boolean; hint: string | null }>(
      "GET",
      "/api/agents/key",
      undefined,
      { token: a.token },
    );
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ configured: false, hint: null });
  });

  test("a string that is not an Anthropic key is refused", async () => {
    const r = await req(
      "PUT",
      "/api/agents/key",
      { api_key: "sk-proj-not-anthropic" },
      { token: a.token },
    );
    expect(r.status).toBe(400);
    expect(codeOf(r.data)).toBe("invalid_agent_key");
  });

  test("a valid key is stored encrypted and only its last four characters are returned", async () => {
    const r = await req<{ configured: boolean; hint: string }>(
      "PUT",
      "/api/agents/key",
      { api_key: VALID_KEY },
      { token: a.token },
    );
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ configured: true, hint: "abcd" });
    expect(JSON.stringify(r.data)).not.toContain(VALID_KEY);

    const row = db
      .prepare(
        "SELECT key_enc FROM user_agent_keys WHERE user_id = (SELECT partner_a_id FROM couples WHERE id = ?)",
      )
      .get(a.coupleId) as { key_enc: string } | null;
    expect(row).not.toBeNull();
    expect(row?.key_enc).not.toContain(VALID_KEY);
  });

  test("the key is never echoed back by the status endpoint", async () => {
    const r = await req("GET", "/api/agents/key", undefined, { token: a.token });
    expect(JSON.stringify(r.data)).not.toContain(VALID_KEY);
  });

  test("the key can be removed", async () => {
    const put = await req("PUT", "/api/agents/key", { api_key: VALID_KEY }, { token: a.token });
    expect(put.status).toBe(200);
    const del = await req("DELETE", "/api/agents/key", undefined, { token: a.token });
    expect(del.status).toBe(200);
    expect(del.data).toEqual({ configured: false, hint: null });
  });

  test("the key endpoints require sign-in", async () => {
    const r = await req("GET", "/api/agents/key");
    expect(r.status).toBe(401);
  });
});

describe("user agents: CRUD and ownership", () => {
  let a: { token: string; coupleId: number };
  let b: { token: string; coupleId: number };
  let agentId = 0;

  beforeAll(async () => {
    wipeAll();
    a = await user("agent-crud-a@weddly.test");
    b = await user("agent-crud-b@weddly.test");
  });

  test("create, list and patch an agent", async () => {
    const created = await req<{ id: number; model: string; instructions: string }>(
      "POST",
      "/api/agents",
      { name: "Budget watcher", instructions: "Flag overspend.", model: "claude-haiku-5-5" },
      { token: a.token },
    );
    expect(created.status).toBe(201);
    agentId = created.data.id;
    expect(created.data.model).toBe("claude-haiku-5-5");

    const list = await req<{ agents: { id: number }[] }>("GET", "/api/agents", undefined, {
      token: a.token,
    });
    expect(list.data.agents.map((x) => x.id)).toContain(agentId);

    const patched = await req<{ name: string; instructions: string }>(
      "PATCH",
      `/api/agents/${agentId}`,
      { name: "Renamed" },
      { token: a.token },
    );
    expect(patched.status).toBe(200);
    expect(patched.data.name).toBe("Renamed");
    // PATCH keeps fields that were not sent.
    expect(patched.data.instructions).toBe("Flag overspend.");
  });

  test("an unknown model is refused", async () => {
    const r = await req("POST", "/api/agents", { name: "x", model: "gpt-4" }, { token: a.token });
    expect(r.status).toBe(400);
  });

  test("another user cannot see, edit, chat with or delete the agent", async () => {
    const list = await req<{ agents: { id: number }[] }>("GET", "/api/agents", undefined, {
      token: b.token,
    });
    expect(list.data.agents.map((x) => x.id)).not.toContain(agentId);

    const patch = await req(
      "PATCH",
      `/api/agents/${agentId}`,
      { name: "hijack" },
      { token: b.token },
    );
    expect(patch.status).toBe(404);
    const thread = await req("GET", `/api/agents/${agentId}/messages`, undefined, {
      token: b.token,
    });
    expect(thread.status).toBe(404);
    const send = await req(
      "POST",
      `/api/agents/${agentId}/messages`,
      { text: "hi" },
      { token: b.token },
    );
    expect(send.status).toBe(404);
    const clear = await req("DELETE", `/api/agents/${agentId}/messages`, undefined, {
      token: b.token,
    });
    expect(clear.status).toBe(404);
    const del = await req("DELETE", `/api/agents/${agentId}`, undefined, { token: b.token });
    expect(del.status).toBe(404);
  });
});

describe("user agents: chat", () => {
  let a: { token: string; coupleId: number };
  let b: { token: string; coupleId: number };
  let agentA = 0;
  let agentB = 0;

  beforeAll(async () => {
    wipeAll();
    a = await user("agent-chat-a@weddly.test");
    b = await user("agent-chat-b@weddly.test");
    addGuest(a.coupleId, "Anna Kovacs", "yes");
    addGuest(a.coupleId, "Bence Nagy");
    addWitness(a.coupleId, "Vera Horvath");
    addCake(a.coupleId, "Édes Torta Műhely", 350000);
    agentA = (
      await req<{ id: number }>(
        "POST",
        "/api/agents",
        { name: "Wedding helper" },
        { token: a.token },
      )
    ).data.id;
    agentB = (
      await req<{ id: number }>("POST", "/api/agents", { name: "Other helper" }, { token: b.token })
    ).data.id;
  });

  test("a message without a saved key is refused and nothing is stored", async () => {
    const r = await req(
      "POST",
      `/api/agents/${agentA}/messages`,
      { text: "Who is my witness?" },
      { token: a.token },
    );
    expect(r.status).toBe(409);
    expect(codeOf(r.data)).toBe("agent_key_missing");

    const thread = await req<{ messages: ChatMessage[] }>(
      "GET",
      `/api/agents/${agentA}/messages`,
      undefined,
      { token: a.token },
    );
    expect(thread.data.messages).toEqual([]);
  });

  test("'who is my witness' is answered from the couple's wedding party", async () => {
    await req("PUT", "/api/agents/key", { api_key: VALID_KEY }, { token: a.token });
    const r = await req<{ userMessage: ChatMessage; assistantMessage: ChatMessage }>(
      "POST",
      `/api/agents/${agentA}/messages`,
      { text: "Who is my witness?" },
      { token: a.token },
    );
    expect(r.status).toBe(200);
    expect(r.data.userMessage.role).toBe("user");
    expect(r.data.userMessage.content).toBe("Who is my witness?");
    expect(r.data.assistantMessage.role).toBe("assistant");
    expect(r.data.assistantMessage.toolsUsed).toEqual(["list_wedding_party"]);
    expect(r.data.assistantMessage.content).toContain("Vera Horvath");
  });

  test("'how much does the cake cost' is answered from the couple's vendors", async () => {
    const r = await req<{ assistantMessage: ChatMessage }>(
      "POST",
      `/api/agents/${agentA}/messages`,
      { text: "How much does the cake cost?" },
      { token: a.token },
    );
    expect(r.status).toBe(200);
    expect(r.data.assistantMessage.toolsUsed).toEqual(["list_suppliers"]);
    expect(r.data.assistantMessage.content).toContain("Édes Torta Műhely");
    expect(r.data.assistantMessage.content).toContain("350000");
  });

  test("the thread keeps both sides in order, oldest first", async () => {
    const thread = await req<{ messages: ChatMessage[] }>(
      "GET",
      `/api/agents/${agentA}/messages`,
      undefined,
      { token: a.token },
    );
    expect(thread.status).toBe(200);
    expect(thread.data.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(thread.data.messages[0]?.content).toBe("Who is my witness?");
  });

  test("another couple's agent answers from their own data, not ours", async () => {
    await req("PUT", "/api/agents/key", { api_key: VALID_KEY }, { token: b.token });
    const r = await req<{ assistantMessage: ChatMessage }>(
      "POST",
      `/api/agents/${agentB}/messages`,
      { text: "Who is my witness?" },
      { token: b.token },
    );
    expect(r.status).toBe(200);
    expect(r.data.assistantMessage.content).not.toContain("Vera Horvath");
    expect(r.data.assistantMessage.content).toContain("[]");
  });

  test("an empty message is refused", async () => {
    const r = await req(
      "POST",
      `/api/agents/${agentA}/messages`,
      { text: "   " },
      { token: a.token },
    );
    expect(r.status).toBe(400);
  });

  test("clearing the thread keeps the agent and its key", async () => {
    const clear = await req("DELETE", `/api/agents/${agentA}/messages`, undefined, {
      token: a.token,
    });
    expect(clear.status).toBe(200);
    const thread = await req<{ messages: ChatMessage[] }>(
      "GET",
      `/api/agents/${agentA}/messages`,
      undefined,
      { token: a.token },
    );
    expect(thread.data.messages).toEqual([]);
    const agents = await req<{ agents: { id: number }[] }>("GET", "/api/agents", undefined, {
      token: a.token,
    });
    expect(agents.data.agents.map((x) => x.id)).toContain(agentA);
  });

  test("no message in the thread contains the API key", async () => {
    await req(
      "POST",
      `/api/agents/${agentA}/messages`,
      { text: "How much does the cake cost?" },
      { token: a.token },
    );
    const thread = await req<{ messages: ChatMessage[] }>(
      "GET",
      `/api/agents/${agentA}/messages`,
      undefined,
      { token: a.token },
    );
    for (const m of thread.data.messages) {
      expect(m.content).not.toContain(VALID_KEY);
    }
  });
});

describe("user agents: tool search", () => {
  let a: { coupleId: number };

  beforeAll(async () => {
    wipeAll();
    a = await user("agent-search@weddly.test");
    addWitness(a.coupleId, "Vera Horvath");
  });

  test("a LIKE wildcard typed by the user matches nothing unless it is in the name", () => {
    const wildcard = executeAgentTool(a.coupleId, "list_wedding_party", { search: "%" });
    expect(wildcard.isError).toBe(false);
    expect(wildcard.content).toBe("[]");

    const plain = executeAgentTool(a.coupleId, "list_wedding_party", { search: "vera" });
    expect(plain.content).toContain("Vera Horvath");
  });

  test("an unknown tool name is reported as an error result, not thrown", () => {
    const r = executeAgentTool(a.coupleId, "delete_everything", {});
    expect(r.isError).toBe(true);
  });
});
