// Read-only summaries and lists the assistant can use to answer "how are we
// doing?" questions: budget position, payments due, RSVP headcount, who is not
// seated yet, received gifts, and the schedule. Every query is bound to the
// couple's own id. Contact details (emails, phones, invite codes) are never
// selected, and the model never writes SQL.

import { quoteStatus, quoteTotal } from "@shared/booking_quotes";
import { db } from "../db";

const ROW_LIMIT = 200;
/** Longest slice of one vendor message the assistant reads. */
const MESSAGE_CHARS = 500;

export const AGENT_READ_TOOL_DEFS = [
  {
    name: "get_budget_summary",
    description:
      "The budget position in one answer: the ceiling, total planned, total actual, how much is paid, how many lines are over their plan, and the top five lines by overspend. Amounts are in the couple's currency.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_payments_due",
    description:
      "Supplier payment installments not yet paid: supplier, label, amount, due date, and whether it is overdue today. Sorted by due date; undated ones come last.",
    input_schema: {
      type: "object",
      properties: {
        overdue_only: {
          type: "boolean",
          description: "Only installments whose due date has passed.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_rsvp_summary",
    description:
      "Headcount and RSVP picture: counts per answer (yes, maybe, no, pending), people expected including plus-ones who said yes, meal choices, dietary notes count, and guests needing accommodation.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_unseated_guests",
    description:
      "Guests who have not been given a seat yet and have not declined, with their group. Use it for 'who still needs a seat?'.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_received_gifts",
    description:
      "Gifts the couple has recorded: the gift's title, the giver's name (household or guest) and the couple's own note, e.g. whether a thank-you was sent.",
    input_schema: {
      type: "object",
      properties: {
        search: {
          type: "string",
          description: "Matches part of the gift title, note or giver name.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_honeymoon",
    description:
      "The honeymoon plan: destination, start and end dates, the departure airport code, the honeymoon planning tasks with their done state, and the honeymoon budget lines with their totals.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_households",
    description:
      "The households (family units that RSVP together): label, the couple's notes, and the names of their members with RSVP status. Invite codes are not included.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_vendor_inquiries",
    description:
      "The vendors the couple has asked: vendor name, category, event date, status (requested, vendor_seen, confirmed, declined, cancelled, expired), the couple's notes and the agreed amount if any. Each has a booking id for the other vendor tools.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_vendor_messages",
    description:
      "Recent messages in one vendor conversation, oldest first: who wrote it (the couple or the vendor), when, and the text (long messages are cut short).",
    input_schema: {
      type: "object",
      properties: {
        booking_id: {
          type: "integer",
          description: "The inquiry's booking id from list_vendor_inquiries.",
        },
      },
      required: ["booking_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_vendor_quotes",
    description:
      "Price offers from vendors: for each quote its status (draft, sent, viewed, accepted, declined, expired, withdrawn), title, total, deposit asked, valid-until date, and its line items. Optionally for one inquiry.",
    input_schema: {
      type: "object",
      properties: {
        booking_id: { type: "integer", description: "Only quotes for this inquiry." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_wedding_party_status",
    description:
      "How the wedding party has answered: counts per answer, and the names of people not yet asked or still pending. Contact details are not included.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
] as const;

export const AGENT_READ_TOOL_NAMES: ReadonlySet<string> = new Set(
  AGENT_READ_TOOL_DEFS.map((d) => d.name),
);

/** The couple's "today" in their own local calendar, as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function currencyOf(coupleId: number): string {
  const row = db.prepare("SELECT currency FROM couples WHERE id = ?").get(coupleId) as {
    currency: string | null;
  } | null;
  return row?.currency ?? "EUR";
}

function budgetSummary(coupleId: number): unknown {
  const ceiling = db
    .prepare("SELECT budget_ceiling_huf AS ceiling FROM couples WHERE id = ?")
    .get(coupleId) as { ceiling: number | null } | null;
  const totals = db
    .prepare(
      `SELECT COALESCE(SUM(planned_huf),0) AS planned, COALESCE(SUM(actual_huf),0) AS actual,
              COALESCE(SUM(paid_huf),0) AS paid, COUNT(*) AS lines,
              SUM(CASE WHEN actual_huf > planned_huf THEN 1 ELSE 0 END) AS over_lines
         FROM budget_lines WHERE couple_id = ?`,
    )
    .get(coupleId) as {
    planned: number;
    actual: number;
    paid: number;
    lines: number;
    over_lines: number;
  };
  const worst = db
    .prepare(
      `SELECT category, label, planned_huf AS planned, actual_huf AS actual,
              actual_huf - planned_huf AS over_by
         FROM budget_lines WHERE couple_id = ? AND actual_huf > planned_huf
        ORDER BY over_by DESC LIMIT 5`,
    )
    .all(coupleId);
  return {
    currency: currencyOf(coupleId),
    ceiling: ceiling?.ceiling ?? null,
    total_planned: totals.planned,
    total_actual: totals.actual,
    total_paid: totals.paid,
    left_to_plan_under_ceiling: ceiling?.ceiling != null ? ceiling.ceiling - totals.planned : null,
    lines: totals.lines,
    lines_over_plan: totals.over_lines,
    worst_overspends: worst,
  };
}

function paymentsDue(coupleId: number, input: Record<string, unknown>): unknown[] {
  const today = localToday();
  const overdueOnly = input.overdue_only === true;
  return db
    .prepare(
      `SELECT s.name AS supplier, i.label, i.amount_huf AS amount, i.due_date,
              (i.due_date IS NOT NULL AND i.due_date < ?) AS overdue
         FROM supplier_installments i
         JOIN couple_suppliers s ON s.id = i.supplier_id
        WHERE i.couple_id = ? AND i.paid_at IS NULL
          AND (? = 0 OR (i.due_date IS NOT NULL AND i.due_date < ?))
        ORDER BY i.due_date IS NULL, i.due_date, i.sort_order
        LIMIT ${ROW_LIMIT}`,
    )
    .all(today, coupleId, overdueOnly ? 1 : 0, today) as unknown[];
}

function rsvpSummary(coupleId: number): unknown {
  const byStatus = db
    .prepare(
      "SELECT rsvp_status AS status, COUNT(*) AS n FROM guests WHERE couple_id = ? GROUP BY rsvp_status",
    )
    .all(coupleId) as Array<{ status: string; n: number }>;
  const counts = { yes: 0, maybe: 0, no: 0, pending: 0 } as Record<
    "yes" | "maybe" | "no" | "pending",
    number
  >;
  for (const r of byStatus) {
    if (r.status in counts) counts[r.status as keyof typeof counts] = r.n;
  }
  const plusOnesYes = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM guests WHERE couple_id = ? AND rsvp_status = 'yes' AND is_plus_one = 1",
      )
      .get(coupleId) as { n: number }
  ).n;
  const meals = db
    .prepare(
      `SELECT meal_choice AS meal, COUNT(*) AS n FROM guests
        WHERE couple_id = ? AND rsvp_status IN ('yes','maybe') AND meal_choice IS NOT NULL
        GROUP BY meal_choice`,
    )
    .all(coupleId);
  const dietary = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM guests WHERE couple_id = ? AND rsvp_status IN ('yes','maybe') AND dietary IS NOT NULL AND TRIM(dietary) <> ''",
      )
      .get(coupleId) as { n: number }
  ).n;
  const accommodation = (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM guests WHERE couple_id = ? AND accommodation_needed = 1 AND rsvp_status IN ('yes','maybe')",
      )
      .get(coupleId) as { n: number }
  ).n;
  return {
    counts,
    expected_people: counts.yes + plusOnesYes,
    plus_ones_who_said_yes: plusOnesYes,
    meals_among_yes_and_maybe: meals,
    with_dietary_notes: dietary,
    needing_accommodation: accommodation,
  };
}

function unseatedGuests(coupleId: number): unknown {
  return db
    .prepare(
      `SELECT full_name AS name, group_tag AS group_tag, rsvp_status AS rsvp_status FROM guests
        WHERE couple_id = ? AND rsvp_status != 'no'
          AND id NOT IN (SELECT guest_id FROM seat_assignments)
        ORDER BY group_tag, full_name COLLATE NOCASE LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId);
}

function receivedGifts(coupleId: number, input: Record<string, unknown>): unknown[] {
  const raw = typeof input.search === "string" ? input.search.trim() : "";
  const term = raw ? `%${raw.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  return db
    .prepare(
      `SELECT g.title, g.note,
              COALESCE(h.label, gu.full_name) AS from_whom
         FROM received_gifts g
         LEFT JOIN households h ON h.id = g.household_id
         LEFT JOIN guests gu ON gu.id = g.guest_id
        WHERE g.couple_id = ?
          AND (? IS NULL OR g.title LIKE ? ESCAPE '\\' OR g.note LIKE ? ESCAPE '\\'
               OR COALESCE(h.label, gu.full_name, '') LIKE ? ESCAPE '\\')
        ORDER BY g.sort_order, g.id LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId, term, term, term, term) as unknown[];
}

function honeymoon(coupleId: number): unknown {
  const c = db
    .prepare(
      `SELECT honeymoon_destination AS destination, honeymoon_start_date AS start_date,
              honeymoon_end_date AS end_date, honeymoon_origin_iata AS origin_airport
         FROM couples WHERE id = ?`,
    )
    .get(coupleId) as Record<string, unknown> | null;
  const tasks = db
    .prepare(
      `SELECT title, done, due_date FROM planning_items
        WHERE couple_id = ? AND topic = 'honeymoon' AND kind = 'task'
        ORDER BY done, due_date IS NULL, due_date, id LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId);
  const budget = db
    .prepare(
      `SELECT label, planned_huf AS planned, actual_huf AS actual, paid_huf AS paid
         FROM budget_lines WHERE couple_id = ? AND category = 'honeymoon'
        ORDER BY id LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId) as Array<{ planned: number; actual: number; paid: number }>;
  const totals = budget.reduce(
    (t, l) => ({
      planned: t.planned + l.planned,
      actual: t.actual + l.actual,
      paid: t.paid + l.paid,
    }),
    { planned: 0, actual: 0, paid: 0 },
  );
  return { ...(c ?? {}), tasks, budget: { lines: budget, totals } };
}

function households(coupleId: number): unknown[] {
  const rows = db
    .prepare(
      `SELECT id, label, notes FROM households WHERE couple_id = ? ORDER BY label LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId) as Array<{ id: number; label: string; notes: string | null }>;
  const members = db
    .prepare(
      "SELECT household_id AS hid, full_name AS name, rsvp_status AS status FROM guests WHERE couple_id = ? AND household_id IS NOT NULL ORDER BY full_name COLLATE NOCASE",
    )
    .all(coupleId) as Array<{ hid: number; name: string; status: string }>;
  return rows.map((h) => ({
    label: h.label,
    notes: h.notes,
    members: members.filter((m) => m.hid === h.id).map(({ name, status }) => ({ name, status })),
  }));
}

function vendorInquiries(coupleId: number): unknown[] {
  return db
    .prepare(
      `SELECT b.id AS booking_id, COALESCE(l.name, '') AS vendor, COALESCE(l.category, '') AS category,
              b.event_date, b.status, b.notes, b.amount_huf AS amount
         FROM supplier_bookings b
         LEFT JOIN listings l ON l.id = b.supplier_id
        WHERE b.couple_id = ?
        ORDER BY b.event_date, b.id LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId) as unknown[];
}

function ownBooking(coupleId: number, bookingId: unknown): bookingId is number {
  if (typeof bookingId !== "number" || !Number.isInteger(bookingId)) return false;
  return (
    db
      .prepare("SELECT 1 FROM supplier_bookings WHERE id = ? AND couple_id = ?")
      .get(bookingId, coupleId) !== null
  );
}

function vendorMessages(coupleId: number, input: Record<string, unknown>): unknown {
  if (!ownBooking(coupleId, input.booking_id)) return { error: "No inquiry with that booking_id." };
  const rows = db
    .prepare(
      `SELECT sender_kind, body, created_at FROM booking_messages
        WHERE booking_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
    )
    .all(input.booking_id) as Array<{ sender_kind: string; body: string; created_at: number }>;
  return rows.reverse().map((m) => ({
    from: m.sender_kind === "vendor" ? "vendor" : "couple",
    at: new Date(m.created_at).toISOString(),
    text: m.body.length > MESSAGE_CHARS ? `${m.body.slice(0, MESSAGE_CHARS)}…` : m.body,
  }));
}

function vendorQuotes(coupleId: number, input: Record<string, unknown>): unknown[] {
  const filter = typeof input.booking_id === "number" ? input.booking_id : null;
  if (filter !== null && !ownBooking(coupleId, filter)) return [];
  const today = localToday();
  const quotes = db
    .prepare(
      `SELECT q.id, q.booking_id, q.currency, q.title, q.deposit_amount, q.valid_until,
              q.sent_at, q.viewed_at, q.accepted_at, q.declined_at, q.withdrawn_at, q.decline_reason
         FROM booking_quotes q
         JOIN supplier_bookings b ON b.id = q.booking_id
        WHERE b.couple_id = ? AND (? IS NULL OR q.booking_id = ?)
        ORDER BY q.booking_id, q.created_at DESC LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId, filter, filter) as Array<Record<string, unknown> & { id: number }>;
  const lineStmt = db.prepare(
    "SELECT label, unit_amount, qty FROM booking_quote_lines WHERE quote_id = ? ORDER BY sort_order",
  );
  return quotes.map((q) => {
    const lines = lineStmt.all(q.id) as Array<{ label: string; unit_amount: number; qty: number }>;
    return {
      booking_id: q.booking_id,
      status: quoteStatus(
        {
          sent_at: q.sent_at as number | null,
          viewed_at: q.viewed_at as number | null,
          accepted_at: q.accepted_at as number | null,
          declined_at: q.declined_at as number | null,
          withdrawn_at: q.withdrawn_at as number | null,
          valid_until: q.valid_until as string | null,
        },
        today,
      ),
      title: q.title,
      currency: q.currency,
      total: quoteTotal(lines),
      deposit: q.deposit_amount,
      valid_until: q.valid_until,
      decline_reason: q.decline_reason,
      lines,
    };
  });
}

function weddingPartyStatus(coupleId: number): unknown {
  const byStatus = db
    .prepare(
      "SELECT status, COUNT(*) AS n FROM wedding_party_members WHERE couple_id = ? GROUP BY status",
    )
    .all(coupleId) as Array<{ status: string; n: number }>;
  const open = db
    .prepare(
      `SELECT name, role_label AS role, status FROM wedding_party_members
        WHERE couple_id = ? AND status IN ('not_asked','pending')
        ORDER BY name COLLATE NOCASE LIMIT ${ROW_LIMIT}`,
    )
    .all(coupleId);
  return {
    counts: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
    not_yet_answered: open,
  };
}

/** Runs one read tool from this module. Returns undefined for a name it does not own. */
export function runAgentReadTool(
  coupleId: number,
  name: string,
  input: Record<string, unknown>,
): unknown | undefined {
  switch (name) {
    case "get_budget_summary":
      return budgetSummary(coupleId);
    case "list_payments_due":
      return paymentsDue(coupleId, input);
    case "get_rsvp_summary":
      return rsvpSummary(coupleId);
    case "list_unseated_guests":
      return unseatedGuests(coupleId);
    case "list_received_gifts":
      return receivedGifts(coupleId, input);
    case "get_honeymoon":
      return honeymoon(coupleId);
    case "list_households":
      return households(coupleId);
    case "list_vendor_inquiries":
      return vendorInquiries(coupleId);
    case "list_vendor_messages":
      return vendorMessages(coupleId, input);
    case "list_vendor_quotes":
      return vendorQuotes(coupleId, input);
    case "get_wedding_party_status":
      return weddingPartyStatus(coupleId);
    default:
      return undefined;
  }
}
