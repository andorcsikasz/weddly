import { beforeAll, describe, expect, test } from "bun:test";
import "../setup";
import { db, now } from "../../src/db";
import { createAgent } from "../../src/domain/user_agents";
import { executeAgentTool } from "../../src/domain/user_agents";
import { bootstrapCouple, req, wipeAll } from "../helpers";

// The assistant proposes money, RSVP and quote changes; the couple confirms.
// Under test: a proposal writes nothing; confirm applies it once and audits it;
// a second confirm loses; a change made since the proposal refuses rather than
// overwrites; an old proposal expires; cancel leaves the data alone; another
// couple's rows cannot be proposed.

interface Ctx {
  token: string;
  coupleId: number;
  userId: number;
  agentId: number;
}

function guest(coupleId: number, name: string): number {
  const t = now();
  return Number(
    db
      .prepare(
        "INSERT INTO guests (couple_id, full_name, rsvp_status, invite_code, created_at, updated_at) VALUES (?, ?, 'pending', ?, ?, ?)",
      )
      .run(coupleId, name, `P${coupleId}${Math.random().toString(36).slice(2, 10)}`, t, t)
      .lastInsertRowid,
  );
}

function propose(c: Ctx, tool: string, input: Record<string, unknown>) {
  return executeAgentTool(c.coupleId, tool, input, { userId: c.userId, agentId: c.agentId });
}

function latestProposal(c: Ctx): number {
  const row = db
    .prepare("SELECT id FROM user_agent_actions WHERE user_id = ? ORDER BY id DESC LIMIT 1")
    .get(c.userId) as { id: number };
  return row.id;
}

describe("assistant proposals", () => {
  let c: Ctx;
  let foreign: Ctx;

  beforeAll(async () => {
    wipeAll();
    const a = await bootstrapCouple("agent-actions-a@weddly.test");
    const b = await bootstrapCouple("agent-actions-b@weddly.test");
    const ownerOf = (coupleId: number) =>
      (
        db.prepare("SELECT partner_a_id AS id FROM couples WHERE id = ?").get(coupleId) as {
          id: number;
        }
      ).id;
    const ua = ownerOf(a.coupleId);
    const ub = ownerOf(b.coupleId);
    c = { ...a, userId: ua, agentId: createAgent(ua, { name: "Helper" }).id };
    foreign = { ...b, userId: ub, agentId: createAgent(ub, { name: "Helper" }).id };
  });

  test("a proposed RSVP change writes nothing until confirmed", async () => {
    const gid = guest(c.coupleId, "Kata Rsvp");
    const r = propose(c, "propose_rsvp_change", { guest_id: gid, rsvp_status: "yes" });
    expect(r.isError).toBe(false);
    expect(JSON.parse(r.content).waiting_for_couple).toBe(true);
    const row = db.prepare("SELECT rsvp_status FROM guests WHERE id = ?").get(gid) as {
      rsvp_status: string;
    };
    expect(row.rsvp_status).toBe("pending");
    const listed = await req<{ actions: Array<{ id: number; kind: string; subject: string }> }>(
      "GET",
      `/api/agents/${c.agentId}/actions`,
      undefined,
      { token: c.token },
    );
    expect(
      listed.data.actions.some((a) => a.kind === "set_rsvp" && a.subject === "Kata Rsvp"),
    ).toBe(true);
  });

  test("confirm applies the change once, and a second confirm loses", async () => {
    const id = latestProposal(c);
    const first = await req<{ result: string }>(
      "POST",
      `/api/agents/actions/${id}/confirm`,
      undefined,
      { token: c.token },
    );
    expect(first.status).toBe(200);
    const gid = (
      db.prepare("SELECT id FROM guests WHERE full_name = 'Kata Rsvp'").get() as { id: number }
    ).id;
    expect(
      (
        db.prepare("SELECT rsvp_status FROM guests WHERE id = ?").get(gid) as {
          rsvp_status: string;
        }
      ).rsvp_status,
    ).toBe("yes");
    const audit = db
      .prepare(
        "SELECT COUNT(*) AS n FROM audit_log WHERE couple_id = ? AND action = 'guest.rsvp_changed'",
      )
      .get(c.coupleId) as { n: number };
    expect(audit.n).toBe(1);
    const again = await req("POST", `/api/agents/actions/${id}/confirm`, undefined, {
      token: c.token,
    });
    expect(again.status).toBe(409);
  });

  test("a budget change refuses when the line moved after it was proposed", async () => {
    const t = now();
    const line = Number(
      db
        .prepare(
          "INSERT INTO budget_lines (couple_id, category, label, planned_huf, actual_huf, created_at, updated_at) VALUES (?, 'venue', 'Hall', 5000, 0, ?, ?)",
        )
        .run(c.coupleId, t, t).lastInsertRowid,
    );
    const r = propose(c, "propose_budget_line_change", { line_id: line, planned_huf: 6000 });
    expect(r.isError).toBe(false);
    const id = latestProposal(c);
    // Somebody edits the line by hand before the couple confirms.
    db.prepare("UPDATE budget_lines SET planned_huf = 5500 WHERE id = ?").run(line);
    const res = await req("POST", `/api/agents/actions/${id}/confirm`, undefined, {
      token: c.token,
    });
    expect(res.status).toBe(409);
    expect(
      (
        db.prepare("SELECT planned_huf FROM budget_lines WHERE id = ?").get(line) as {
          planned_huf: number;
        }
      ).planned_huf,
    ).toBe(5500);
    const row = db.prepare("SELECT status FROM user_agent_actions WHERE id = ?").get(id) as {
      status: string;
    };
    expect(row.status).toBe("failed");
  });

  test("a payment proposal applies on confirm, and cancel leaves it unpaid", async () => {
    const t = now();
    const sid = `sup_actions_${t}`;
    db.prepare(
      "INSERT INTO couple_suppliers (id, couple_id, name, category, created_at, updated_at) VALUES (?, ?, 'Florist Co', 'flowers', ?, ?)",
    ).run(sid, c.coupleId, t, t);
    const inst = Number(
      db
        .prepare(
          "INSERT INTO supplier_installments (couple_id, supplier_id, label, amount_huf, due_date, sort_order, created_at, updated_at) VALUES (?, ?, 'Deposit', 200, '2000-01-01', 0, ?, ?)",
        )
        .run(c.coupleId, sid, t, t).lastInsertRowid,
    );
    const inst2 = Number(
      db
        .prepare(
          "INSERT INTO supplier_installments (couple_id, supplier_id, label, amount_huf, due_date, sort_order, created_at, updated_at) VALUES (?, ?, 'Balance', 300, '2000-02-01', 1, ?, ?)",
        )
        .run(c.coupleId, sid, t, t).lastInsertRowid,
    );

    propose(c, "propose_installment_payment", { installment_id: inst, paid: true });
    const confirmId = latestProposal(c);
    const ok = await req("POST", `/api/agents/actions/${confirmId}/confirm`, undefined, {
      token: c.token,
    });
    expect(ok.status).toBe(200);
    expect(
      (
        db.prepare("SELECT paid_at FROM supplier_installments WHERE id = ?").get(inst) as {
          paid_at: number | null;
        }
      ).paid_at,
    ).not.toBeNull();

    propose(c, "propose_installment_payment", { installment_id: inst2, paid: true });
    const cancelId = latestProposal(c);
    const cancelled = await req<{ action: { status: string } }>(
      "POST",
      `/api/agents/actions/${cancelId}/cancel`,
      undefined,
      { token: c.token },
    );
    expect(cancelled.data.action.status).toBe("cancelled");
    expect(
      (
        db.prepare("SELECT paid_at FROM supplier_installments WHERE id = ?").get(inst2) as {
          paid_at: number | null;
        }
      ).paid_at,
    ).toBeNull();
  });

  test("a proposal older than a day expires instead of applying", async () => {
    const gid = guest(c.coupleId, "Old Proposal");
    propose(c, "propose_rsvp_change", { guest_id: gid, rsvp_status: "no" });
    const id = latestProposal(c);
    db.prepare("UPDATE user_agent_actions SET created_at = ? WHERE id = ?").run(
      Date.now() - 2 * 24 * 60 * 60 * 1000,
      id,
    );
    const res = await req("POST", `/api/agents/actions/${id}/confirm`, undefined, {
      token: c.token,
    });
    expect(res.status).toBe(409);
    expect(
      (
        db.prepare("SELECT rsvp_status FROM guests WHERE id = ?").get(gid) as {
          rsvp_status: string;
        }
      ).rsvp_status,
    ).toBe("pending");
  });

  test("another couple's guest or budget line cannot be proposed against", () => {
    const theirs = guest(foreign.coupleId, "Stranger");
    expect(
      propose(c, "propose_rsvp_change", { guest_id: theirs, rsvp_status: "yes" }).isError,
    ).toBe(true);
    const t = now();
    const theirLine = Number(
      db
        .prepare(
          "INSERT INTO budget_lines (couple_id, category, label, planned_huf, actual_huf, created_at, updated_at) VALUES (?, 'venue', 'Theirs', 1, 0, ?, ?)",
        )
        .run(foreign.coupleId, t, t).lastInsertRowid,
    );
    expect(
      propose(c, "propose_budget_line_change", { line_id: theirLine, planned_huf: 2 }).isError,
    ).toBe(true);
  });

  test("proposals refuse bad amounts and unknown values", () => {
    const t = now();
    const line = Number(
      db
        .prepare(
          "INSERT INTO budget_lines (couple_id, category, label, planned_huf, actual_huf, created_at, updated_at) VALUES (?, 'music', 'Band', 1000, 0, ?, ?)",
        )
        .run(c.coupleId, t, t).lastInsertRowid,
    );
    expect(
      propose(c, "propose_budget_line_change", { line_id: line, planned_huf: -5 }).isError,
    ).toBe(true);
    expect(propose(c, "propose_budget_line_change", { line_id: line }).isError).toBe(true);
    const gid = guest(c.coupleId, "Bad Status");
    expect(
      propose(c, "propose_rsvp_change", { guest_id: gid, rsvp_status: "definitely" }).isError,
    ).toBe(true);
  });
  test("a quote answer proposed and confirmed is accepted once, and the booking holds", async () => {
    const t = now();
    const booking = Number(
      db
        .prepare(
          "INSERT INTO supplier_bookings (supplier_id, couple_id, event_date, status, created_at, updated_at) VALUES ('listing-quote-x', ?, '2999-06-01', 'vendor_seen', ?, ?)",
        )
        .run(c.coupleId, t, t).lastInsertRowid,
    );
    const quote = Number(
      db
        .prepare(
          "INSERT INTO booking_quotes (booking_id, currency, title, valid_until, sent_at, created_at, updated_at) VALUES (?, 'EUR', 'Full day', '2999-01-01', ?, ?, ?)",
        )
        .run(booking, t, t, t).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO booking_quote_lines (quote_id, label, unit_amount, qty, sort_order) VALUES (?, 'Coverage', 900, 1, 0)",
    ).run(quote);

    const proposed = propose(c, "propose_quote_answer", { quote_id: quote, decision: "accept" });
    expect(proposed.isError).toBe(false);
    const id = latestProposal(c);
    expect(
      (
        db.prepare("SELECT accepted_at FROM booking_quotes WHERE id = ?").get(quote) as {
          accepted_at: number | null;
        }
      ).accepted_at,
    ).toBeNull();

    const res = await req("POST", `/api/agents/actions/${id}/confirm`, undefined, {
      token: c.token,
    });
    expect(res.status).toBe(200);
    expect(
      (
        db.prepare("SELECT accepted_at FROM booking_quotes WHERE id = ?").get(quote) as {
          accepted_at: number | null;
        }
      ).accepted_at,
    ).not.toBeNull();
    const again = await req("POST", `/api/agents/actions/${id}/confirm`, undefined, {
      token: c.token,
    });
    expect(again.status).toBe(409);
  });

  test("a quote of another couple cannot be answered through the assistant", () => {
    const t = now();
    const booking = Number(
      db
        .prepare(
          "INSERT INTO supplier_bookings (supplier_id, couple_id, event_date, status, created_at, updated_at) VALUES ('listing-quote-y', ?, '2999-06-01', 'vendor_seen', ?, ?)",
        )
        .run(foreign.coupleId, t, t).lastInsertRowid,
    );
    const quote = Number(
      db
        .prepare(
          "INSERT INTO booking_quotes (booking_id, currency, title, valid_until, sent_at, created_at, updated_at) VALUES (?, 'EUR', 'Theirs', '2999-01-01', ?, ?, ?)",
        )
        .run(booking, t, t, t).lastInsertRowid,
    );
    expect(
      propose(c, "propose_quote_answer", { quote_id: quote, decision: "decline" }).isError,
    ).toBe(true);
  });
});
