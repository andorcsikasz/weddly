import { beforeAll, describe, expect, test } from "bun:test";
import "../setup";
import { db } from "../../src/db";
import { bootstrapCouple, req, wipeAll } from "../helpers";

// Bring-your-own-agent: a user's own Anthropic key, their agents, and the run
// loop. Runs with AGENT_FAKE=1 (tests/setup.ts), so the scripted model calls
// list_guests and answers from the result. What is under test is everything
// around the model: key storage, couple scoping, ownership, and the audit trail.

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

function guestCount(coupleId: number): number {
  return (
    db.prepare("SELECT COUNT(*) AS n FROM guests WHERE couple_id = ?").get(coupleId) as {
      n: number;
    }
  ).n;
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
      {
        token: a.token,
      },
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

  test("another user cannot see, edit, run or delete the agent", async () => {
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
    const runs = await req("GET", `/api/agents/${agentId}/runs`, undefined, { token: b.token });
    expect(runs.status).toBe(404);
    const run = await req(
      "POST",
      `/api/agents/${agentId}/run`,
      { prompt: "hi" },
      { token: b.token },
    );
    expect(run.status).toBe(404);
    const del = await req("DELETE", `/api/agents/${agentId}`, undefined, { token: b.token });
    expect(del.status).toBe(404);
  });
});

describe("user agents: running", () => {
  let a: { token: string; coupleId: number };
  let b: { token: string; coupleId: number };
  let agentA = 0;
  let agentB = 0;

  beforeAll(async () => {
    wipeAll();
    a = await user("agent-run-a@weddly.test");
    b = await user("agent-run-b@weddly.test");
    addGuest(a.coupleId, "Anna Kovacs", "yes");
    addGuest(a.coupleId, "Bence Nagy");
    agentA = (
      await req<{ id: number }>("POST", "/api/agents", { name: "Guest helper" }, { token: a.token })
    ).data.id;
    agentB = (
      await req<{ id: number }>("POST", "/api/agents", { name: "Other helper" }, { token: b.token })
    ).data.id;
  });

  test("a run without a saved key is refused with a clear code", async () => {
    const r = await req(
      "POST",
      `/api/agents/${agentA}/run`,
      { prompt: "How many guests?" },
      { token: a.token },
    );
    expect(r.status).toBe(409);
    expect(codeOf(r.data)).toBe("agent_key_missing");
  });

  test("a run on the user's key reads their own couple and records the run", async () => {
    await req("PUT", "/api/agents/key", { api_key: VALID_KEY }, { token: a.token });
    const r = await req<{ runId: number; output: string; toolsUsed: string[] }>(
      "POST",
      `/api/agents/${agentA}/run`,
      { prompt: "How many guests?" },
      { token: a.token },
    );
    expect(r.status).toBe(200);
    expect(r.data.toolsUsed).toEqual(["list_guests"]);
    expect(r.data.output).toBe(`FAKE: the guest list has ${guestCount(a.coupleId)} entries.`);

    const runs = await req<{ runs: { status: string; toolsUsed: string[] }[] }>(
      "GET",
      `/api/agents/${agentA}/runs`,
      undefined,
      { token: a.token },
    );
    expect(runs.data.runs[0]?.status).toBe("ok");
    expect(runs.data.runs[0]?.toolsUsed).toEqual(["list_guests"]);
  });

  test("tools only see the user's own couple, never another workspace's guests", async () => {
    await req("PUT", "/api/agents/key", { api_key: VALID_KEY }, { token: b.token });
    const r = await req<{ output: string }>(
      "POST",
      `/api/agents/${agentB}/run`,
      { prompt: "How many guests?" },
      { token: b.token },
    );
    expect(r.status).toBe(200);
    // B's couple has no guests, while A's has two. A count of 0 shows B's tool
    // never reached A's rows.
    expect(guestCount(b.coupleId)).toBe(0);
    expect(r.data.output).toBe("FAKE: the guest list has 0 entries.");
  });

  test("an empty prompt is refused", async () => {
    const r = await req("POST", `/api/agents/${agentA}/run`, { prompt: "   " }, { token: a.token });
    expect(r.status).toBe(400);
  });

  test("the run loop keeps the key out of the recorded prompt and output", async () => {
    const runs = await req<{ runs: { prompt: string; output: string | null }[] }>(
      "GET",
      `/api/agents/${agentA}/runs`,
      undefined,
      { token: a.token },
    );
    for (const run of runs.data.runs) {
      expect(`${run.prompt} ${run.output ?? ""}`).not.toContain(VALID_KEY);
    }
  });
});
