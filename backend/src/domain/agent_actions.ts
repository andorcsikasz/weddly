// Changes the assistant proposes and the couple confirms. The model never writes
// these itself: a propose_* tool stores a row in user_agent_actions describing
// the change and what the data looked like at that moment. Nothing moves until
// the couple presses Confirm, and the confirm re-checks the data first, so a
// change made in the meantime refuses instead of overwriting it.
//
// Covered: RSVP status, paying a supplier installment, the planned/actual
// amounts of a budget line, and accepting or declining a vendor quote. Quote
// answers are executed by the route layer (routes/booking_quotes.ts
// answerQuoteAsCouple), because that is where the vendor is notified.

import type { AgentActionKind, AgentAction, AgentActionStatus } from "@shared/user_agents";
import { isQuoteAnswerable, quoteTotal } from "@shared/booking_quotes";
import { db, now } from "../db";
import { addAuditLog } from "../lib/audit";
import type { AgentToolDef } from "../lib/agent_client";
import { HttpError } from "../lib/http";
import { entitlementBlock } from "./billing";
import { getQuoteWithBooking, statusOf } from "./booking_quotes";
import { isRsvpStatus } from "./guests";
import { updateInstallment } from "./supplier_installments";

/** A proposal older than this is refused at confirm time: the couple should see a fresh one. */
const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_AMOUNT = 1_000_000_000;

export const ACTION_TOOL_NAMES: ReadonlySet<string> = new Set([
  "propose_rsvp_change",
  "propose_installment_payment",
  "propose_budget_line_change",
  "propose_quote_answer",
]);

export const ACTION_TOOL_DEFS: AgentToolDef[] = [
  {
    name: "propose_rsvp_change",
    description:
      "Proposes changing one guest's RSVP. Nothing changes until the couple confirms. Use the guest_id from the guest tools.",
    input_schema: {
      type: "object",
      properties: {
        guest_id: { type: "integer" },
        rsvp_status: { type: "string", enum: ["yes", "maybe", "no", "pending"] },
      },
      required: ["guest_id", "rsvp_status"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_installment_payment",
    description:
      "Proposes marking a supplier payment installment as paid, or as not yet paid. Nothing is paid until the couple confirms.",
    input_schema: {
      type: "object",
      properties: {
        installment_id: {
          type: "integer",
          description: "The installment id from list_payments_due.",
        },
        paid: { type: "boolean" },
      },
      required: ["installment_id", "paid"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_budget_line_change",
    description:
      "Proposes new planned and/or actual amounts for one budget line, in whole units of the couple's currency. Nothing changes until the couple confirms.",
    input_schema: {
      type: "object",
      properties: {
        line_id: { type: "integer", description: "The budget line id." },
        planned_huf: { type: "integer", description: "New planned amount." },
        actual_huf: { type: "integer", description: "New actual amount." },
      },
      required: ["line_id"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_quote_answer",
    description:
      "Proposes accepting or declining a vendor's quote. Accepting confirms the booking and tells the vendor. Nothing is answered until the couple confirms.",
    input_schema: {
      type: "object",
      properties: {
        quote_id: { type: "integer", description: "The quote id from list_vendor_quotes." },
        decision: { type: "string", enum: ["accept", "decline"] },
        reason: { type: "string", description: "Optional reason, when declining." },
      },
      required: ["quote_id", "decision"],
      additionalProperties: false,
    },
  },
];

export interface ActionActor {
  userId: number;
  coupleId: number;
  agentId: number;
}

interface ActionRow {
  id: number;
  agent_id: number;
  user_id: number;
  couple_id: number;
  kind: string;
  payload_json: string;
  status: string;
  result_text: string | null;
  created_at: number;
}

type Payload = Record<string, unknown>;

function billingPath(kind: AgentActionKind): string | null {
  switch (kind) {
    case "set_rsvp":
      return "/api/guests";
    case "mark_installment_paid":
      return "/api/couple-suppliers";
    case "update_budget_line":
      return "/api/budget";
    case "answer_quote":
      // Answering a quote is never a PRO feature (docs: reading and answering stay open).
      return null;
  }
}

function refuseIfReadOnly(userId: number, kind: AgentActionKind): void {
  const path = billingPath(kind);
  if (!path) return;
  if (entitlementBlock("POST", path, userId)) {
    throw new HttpError(402, "The couple's workspace is read-only right now.", {
      code: "billing_blocked",
    });
  }
}

function toWholeAmount(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_AMOUNT) {
    throw new HttpError(400, `${field} must be a whole amount of 0 or more`, {
      code: "bad_amount",
    });
  }
  return v;
}

function storeProposal(actor: ActionActor, kind: AgentActionKind, payload: Payload): number {
  const r = db
    .prepare(
      `INSERT INTO user_agent_actions (agent_id, user_id, couple_id, kind, payload_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'proposed', ?)`,
    )
    .run(actor.agentId, actor.userId, actor.coupleId, kind, JSON.stringify(payload), now());
  return Number(r.lastInsertRowid);
}

function proposalReply(id: number, what: string) {
  return {
    proposal_id: id,
    waiting_for_couple: true,
    note: `${what} is waiting for the couple to confirm it with the button under the chat. Nothing has changed yet.`,
  };
}

// ─── propose ─────────────────────────────────────────────────────────────────

function proposeRsvp(actor: ActionActor, input: Payload): unknown {
  refuseIfReadOnly(actor.userId, "set_rsvp");
  const guestId = input.guest_id;
  const next = input.rsvp_status;
  if (typeof guestId !== "number" || !Number.isInteger(guestId))
    throw new HttpError(400, "guest_id must be a whole number");
  if (typeof next !== "string" || !isRsvpStatus(next))
    throw new HttpError(400, "rsvp_status is not valid");
  const g = db
    .prepare("SELECT full_name, rsvp_status FROM guests WHERE id = ? AND couple_id = ?")
    .get(guestId, actor.coupleId) as { full_name: string; rsvp_status: string } | null;
  if (!g) throw new HttpError(404, "No guest with that id in this wedding.");
  const payload = {
    guest_id: guestId,
    subject: g.full_name,
    changes: [{ field: "rsvp_status", from: g.rsvp_status, to: next }],
    before: { rsvp_status: g.rsvp_status },
    after: { rsvp_status: next },
  };
  const id = storeProposal(actor, "set_rsvp", payload);
  return proposalReply(id, `Changing ${g.full_name}'s RSVP`);
}

function proposeInstallment(actor: ActionActor, input: Payload): unknown {
  refuseIfReadOnly(actor.userId, "mark_installment_paid");
  const id = input.installment_id;
  if (typeof id !== "number" || !Number.isInteger(id))
    throw new HttpError(400, "installment_id must be a whole number");
  if (typeof input.paid !== "boolean") throw new HttpError(400, "paid must be true or false");
  const row = db
    .prepare(
      `SELECT i.id, i.supplier_id, i.label, i.amount_huf, i.paid_at, s.name AS supplier
         FROM supplier_installments i JOIN couple_suppliers s ON s.id = i.supplier_id
        WHERE i.id = ? AND i.couple_id = ?`,
    )
    .get(id, actor.coupleId) as {
    id: number;
    supplier_id: string;
    label: string | null;
    amount_huf: number;
    paid_at: number | null;
    supplier: string;
  } | null;
  if (!row) throw new HttpError(404, "No payment with that id in this wedding.");
  const wasPaid = row.paid_at !== null;
  const subject = `${row.supplier}: ${row.label ?? "payment"}`;
  const payload = {
    installment_id: id,
    supplier_id: row.supplier_id,
    subject,
    changes: [
      { field: "paid", from: wasPaid ? "paid" : "unpaid", to: input.paid ? "paid" : "unpaid" },
    ],
    before: { paid: wasPaid },
    after: { paid: input.paid },
  };
  const proposal = storeProposal(actor, "mark_installment_paid", payload);
  return proposalReply(proposal, `Marking "${subject}" as ${input.paid ? "paid" : "unpaid"}`);
}

function parseFrozen(raw: string | null | undefined): Set<string> {
  try {
    const parsed = JSON.parse(raw ?? "[]");
    return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
  } catch {
    return new Set();
  }
}

function proposeBudgetLine(actor: ActionActor, input: Payload): unknown {
  refuseIfReadOnly(actor.userId, "update_budget_line");
  const id = input.line_id;
  if (typeof id !== "number" || !Number.isInteger(id))
    throw new HttpError(400, "line_id must be a whole number");
  const line = db
    .prepare(
      `SELECT id, label, category, planned_huf, actual_huf, couple_supplier_id, listing_id
         FROM budget_lines WHERE id = ? AND couple_id = ?`,
    )
    .get(id, actor.coupleId) as {
    id: number;
    label: string;
    category: string;
    planned_huf: number;
    actual_huf: number;
    couple_supplier_id: string | null;
    listing_id: string | null;
  } | null;
  if (!line) throw new HttpError(404, "No budget line with that id in this wedding.");
  // Same locks the budget editor applies: a supplier-owned line is edited on the supplier card.
  if (line.couple_supplier_id || line.listing_id) {
    throw new HttpError(409, "That line is managed by a supplier card, so change it there.", {
      code: "locked",
    });
  }
  const couple = db
    .prepare("SELECT frozen_categories_json FROM couples WHERE id = ?")
    .get(actor.coupleId) as {
    frozen_categories_json: string | null;
  };
  const frozen = parseFrozen(couple.frozen_categories_json);

  const before: Payload = {};
  const after: Payload = {};
  const rows: Array<{ field: string; from: number; to: number }> = [];
  if (input.planned_huf !== undefined) {
    const to = toWholeAmount(input.planned_huf, "planned_huf");
    if (frozen.has(line.category) && to !== line.planned_huf) {
      throw new HttpError(409, "This category is frozen, so its planned amounts cannot change.", {
        code: "frozen",
      });
    }
    rows.push({ field: "planned", from: line.planned_huf, to });
    before.planned_huf = line.planned_huf;
    after.planned_huf = to;
  }
  if (input.actual_huf !== undefined) {
    const to = toWholeAmount(input.actual_huf, "actual_huf");
    rows.push({ field: "actual", from: line.actual_huf, to });
    before.actual_huf = line.actual_huf;
    after.actual_huf = to;
  }
  if (rows.length === 0) throw new HttpError(400, "Give planned_huf and/or actual_huf to change.");
  const payload = { line_id: id, subject: line.label, changes: rows, before, after };
  const proposal = storeProposal(actor, "update_budget_line", payload);
  return proposalReply(proposal, `Changing the budget line "${line.label}"`);
}

function proposeQuote(actor: ActionActor, input: Payload): unknown {
  const id = input.quote_id;
  if (typeof id !== "number" || !Number.isInteger(id))
    throw new HttpError(400, "quote_id must be a whole number");
  if (input.decision !== "accept" && input.decision !== "decline")
    throw new HttpError(400, "decision must be accept or decline");
  const found = getQuoteWithBooking(id);
  if (!found) throw new HttpError(404, "No quote with that id.");
  // Ownership: the booking must belong to the acting user's couple.
  if (found.booking.couple_id !== actor.coupleId)
    throw new HttpError(404, "No quote with that id.");
  const status = statusOf(found.quote, Date.now());
  if (!isQuoteAnswerable(status)) {
    throw new HttpError(409, `This quote is ${status} and can no longer be answered.`, {
      code: "quote_not_answerable",
    });
  }
  const lines = db
    .prepare("SELECT unit_amount, qty FROM booking_quote_lines WHERE quote_id = ?")
    .all(id) as Array<{ unit_amount: number; qty: number }>;
  const vendor = db
    .prepare("SELECT name FROM listings WHERE id = ?")
    .get(found.booking.supplier_id) as { name: string } | null;
  const subject = vendor ? `${vendor.name}: ${found.quote.title}` : found.quote.title;
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : null;
  const payload = {
    quote_id: id,
    booking_id: found.booking.id,
    decision: input.decision,
    reason: reason || null,
    subject,
    currency: found.quote.currency,
    total: quoteTotal(lines),
    changes: [{ field: "decision", from: null, to: input.decision }],
    before: { status },
    after: {},
  };
  const proposal = storeProposal(actor, "answer_quote", payload);
  return proposalReply(
    proposal,
    `${input.decision === "accept" ? "Accepting" : "Declining"} the quote "${subject}"`,
  );
}

// ─── entry point for the tool loop ───────────────────────────────────────────

export function executeActionTool(actor: ActionActor, name: string, input: Payload): unknown {
  switch (name) {
    case "propose_rsvp_change":
      return proposeRsvp(actor, input);
    case "propose_installment_payment":
      return proposeInstallment(actor, input);
    case "propose_budget_line_change":
      return proposeBudgetLine(actor, input);
    case "propose_quote_answer":
      return proposeQuote(actor, input);
    default:
      throw new HttpError(400, `Unknown action tool ${name}`);
  }
}

// ─── listing ─────────────────────────────────────────────────────────────────

function toView(row: ActionRow): AgentAction {
  const p = JSON.parse(row.payload_json) as Payload;
  const changes = (p.changes as AgentAction["changes"] | undefined) ?? [];
  return {
    id: row.id,
    kind: row.kind as AgentActionKind,
    status: row.status as AgentActionStatus,
    subject: String(p.subject ?? ""),
    changes,
    currency: typeof p.currency === "string" ? p.currency : null,
    createdAt: row.created_at,
    resultText: row.result_text,
  };
}

/** Proposals still open for this user on this agent, oldest first. */
export function listOpenActions(userId: number, agentId: number): AgentAction[] {
  const rows = db
    .prepare(
      "SELECT * FROM user_agent_actions WHERE user_id = ? AND agent_id = ? AND status = 'proposed' ORDER BY id",
    )
    .all(userId, agentId) as ActionRow[];
  return rows.map(toView);
}

/** The payload the executor needs, for a proposal this user owns. */
export function loadProposal(
  userId: number,
  actionId: number,
): { row: ActionRow; payload: Payload } {
  const row = db
    .prepare("SELECT * FROM user_agent_actions WHERE id = ? AND user_id = ?")
    .get(actionId, userId) as ActionRow | null;
  if (!row) throw new HttpError(404, "Proposal not found");
  return { row, payload: JSON.parse(row.payload_json) as Payload };
}

/** Moves a proposal from open to running. A second confirm loses the race, so
 *  a double click writes once. An expired proposal is closed here, not applied. */
export function claimProposal(
  userId: number,
  actionId: number,
): { row: ActionRow; payload: Payload } {
  const loaded = loadProposal(userId, actionId);
  if (loaded.row.status !== "proposed") {
    throw new HttpError(409, "This change has already been handled.", { code: "already_handled" });
  }
  if (Date.now() - loaded.row.created_at > PROPOSAL_TTL_MS) {
    closeProposal(
      actionId,
      "failed",
      "This proposal is more than a day old. Ask again for a fresh one.",
    );
    throw new HttpError(409, "This proposal has expired. Ask the assistant again.", {
      code: "expired",
    });
  }
  const r = db
    .prepare(
      "UPDATE user_agent_actions SET status = 'running' WHERE id = ? AND status = 'proposed'",
    )
    .run(actionId);
  if (r.changes !== 1)
    throw new HttpError(409, "This change has already been handled.", { code: "already_handled" });
  return loaded;
}

export function closeProposal(
  actionId: number,
  status: "done" | "failed",
  resultText: string,
): void {
  db.prepare(
    "UPDATE user_agent_actions SET status = ?, result_text = ?, resolved_at = ? WHERE id = ?",
  ).run(status, resultText, now(), actionId);
}

export function cancelProposal(userId: number, actionId: number): AgentAction {
  const { row } = loadProposal(userId, actionId);
  if (row.status !== "proposed")
    throw new HttpError(409, "This change has already been handled.", { code: "already_handled" });
  db.prepare(
    "UPDATE user_agent_actions SET status = 'cancelled', resolved_at = ? WHERE id = ? AND status = 'proposed'",
  ).run(now(), actionId);
  return toView({ ...row, status: "cancelled" });
}

// ─── execution for the kinds the domain owns ─────────────────────────────────

/** Applies a claimed proposal, after checking the data still reads as it did
 *  when the change was proposed. Quote answers are not handled here. */
export function applyProposal(
  userId: number,
  coupleId: number,
  kind: AgentActionKind,
  payload: Payload,
): string {
  refuseIfReadOnly(userId, kind);
  switch (kind) {
    case "set_rsvp": {
      const guestId = payload.guest_id as number;
      const before = (payload.before as { rsvp_status: string }).rsvp_status;
      const to = (payload.after as { rsvp_status: string }).rsvp_status;
      const cur = db
        .prepare("SELECT rsvp_status FROM guests WHERE id = ? AND couple_id = ?")
        .get(guestId, coupleId) as { rsvp_status: string } | null;
      if (!cur) throw new HttpError(404, "That guest is no longer in the list.");
      if (cur.rsvp_status !== before) throw stale();
      const t = now();
      db.prepare(
        "UPDATE guests SET rsvp_status = ?, rsvp_responded_at = ?, updated_at = ? WHERE id = ? AND couple_id = ?",
      ).run(to, t, t, guestId, coupleId);
      addAuditLog({
        actor_user_id: userId,
        couple_id: coupleId,
        action: "guest.rsvp_changed",
        target_kind: "guest",
        target_id: guestId,
        after: { rsvp_status: to, via: "assistant" },
      });
      return `${payload.subject as string} is now ${to}.`;
    }
    case "mark_installment_paid": {
      const installmentId = payload.installment_id as number;
      const supplierId = payload.supplier_id as string;
      const before = (payload.before as { paid: boolean }).paid;
      const to = (payload.after as { paid: boolean }).paid;
      const cur = db
        .prepare("SELECT paid_at FROM supplier_installments WHERE id = ? AND couple_id = ?")
        .get(installmentId, coupleId) as { paid_at: number | null } | null;
      if (!cur) throw new HttpError(404, "That payment is no longer in the list.");
      if ((cur.paid_at !== null) !== before) throw stale();
      const updated = updateInstallment(coupleId, supplierId, installmentId, { paid: to });
      if (!updated) throw new HttpError(404, "That payment is no longer in the list.");
      addAuditLog({
        actor_user_id: userId,
        couple_id: coupleId,
        action: "supplier_installment.paid_changed",
        target_kind: "supplier_installment",
        target_id: installmentId,
        after: { paid: to, via: "assistant" },
      });
      return `"${payload.subject as string}" is marked ${to ? "paid" : "unpaid"}.`;
    }
    case "update_budget_line": {
      const lineId = payload.line_id as number;
      const before = payload.before as Record<string, number>;
      const after = payload.after as Record<string, number>;
      const cur = db
        .prepare("SELECT planned_huf, actual_huf FROM budget_lines WHERE id = ? AND couple_id = ?")
        .get(lineId, coupleId) as { planned_huf: number; actual_huf: number } | null;
      if (!cur) throw new HttpError(404, "That budget line is no longer there.");
      if (
        (before.planned_huf !== undefined && cur.planned_huf !== before.planned_huf) ||
        (before.actual_huf !== undefined && cur.actual_huf !== before.actual_huf)
      ) {
        throw stale();
      }
      const planned = after.planned_huf ?? cur.planned_huf;
      const actual = after.actual_huf ?? cur.actual_huf;
      db.prepare(
        "UPDATE budget_lines SET planned_huf = ?, actual_huf = ?, updated_at = ? WHERE id = ? AND couple_id = ?",
      ).run(planned, actual, now(), lineId, coupleId);
      addAuditLog({
        actor_user_id: userId,
        couple_id: coupleId,
        action: "budget_line.updated",
        target_kind: "budget_line",
        target_id: lineId,
        after: { planned_huf: planned, actual_huf: actual, via: "assistant" },
      });
      return `"${payload.subject as string}" is now planned ${planned}, actual ${actual}.`;
    }
    case "answer_quote":
      throw new HttpError(500, "Quote answers are applied by the route layer.");
  }
}

function stale(): HttpError {
  return new HttpError(
    409,
    "The data changed after this was proposed, so nothing was changed. Ask the assistant again.",
    {
      code: "stale",
    },
  );
}

export function quoteDecisionOf(payload: Payload): {
  quoteId: number;
  decision: "accept" | "decline";
  reason: string | null;
} {
  return {
    quoteId: payload.quote_id as number,
    decision: payload.decision as "accept" | "decline",
    reason: (payload.reason as string | null) ?? null,
  };
}
