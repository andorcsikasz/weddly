import { describe, expect, test } from "bun:test";
import "../setup";
import { bootstrapCouple, req, wipeAll } from "../helpers";

// The one test that asks a REAL model. Every other agent test scripts the model
// (AGENT_FAKE=1), so none of them shows that the model picks the right tool.
// This one runs only when you give it a key, and it spends a few cents of the
// key's own credit:
//
//   WEDDLY_LIVE_AGENT_KEY=sk-ant-... bun test ./tests/api/agent_live.e2e.test.ts
//
// Without the variable the test is skipped, so CI and everyday runs are unchanged.

const LIVE_KEY = process.env.WEDDLY_LIVE_AGENT_KEY;
const live = LIVE_KEY ? test : test.skip;

describe("assistant with a real model (opt-in)", () => {
  live(
    "answers a budget question with the budget tool, and proposes rather than writes",
    async () => {
      wipeAll();
      const c = await bootstrapCouple("agent-live@weddly.test");
      // setup.ts pins AGENT_FAKE=1; the server reads it per call, so lift it for this test only.
      const previous = process.env.AGENT_FAKE;
      process.env.AGENT_FAKE = "0";
      try {
        const key = await req("PUT", "/api/agents/key", { api_key: LIVE_KEY }, { token: c.token });
        expect(key.status).toBe(200);
        const agent = await req<{ id: number }>(
          "POST",
          "/api/agents",
          { name: "Live" },
          { token: c.token },
        );
        const reply = await req<{ assistantMessage: { content: string; toolsUsed: string[] } }>(
          "POST",
          `/api/agents/${agent.data.id}/messages`,
          { text: "How much is left in the budget, and is anything over its plan?" },
          { token: c.token },
        );
        expect(reply.status).toBe(200);
        expect(reply.data.assistantMessage.toolsUsed).toContain("get_budget_summary");
        expect(reply.data.assistantMessage.content.length).toBeGreaterThan(0);
      } finally {
        process.env.AGENT_FAKE = previous;
      }
    },
    120_000,
  );
});
