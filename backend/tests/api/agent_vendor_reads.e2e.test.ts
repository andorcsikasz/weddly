import { beforeAll, describe, expect, test } from "bun:test";
import "../setup";
import { db, now } from "../../src/db";
import { executeAgentTool } from "../../src/domain/user_agents";
import { bootstrapCouple, wipeAll } from "../helpers";

// The assistant's second batch of read tools: honeymoon, households, vendor
// inquiries, conversations, quotes and the wedding party. Run through the tool
// executor on seeded rows. Under test: couple scoping (another couple's booking
// is refused), derived quote status and totals, and that invite codes and
// contact details never reach the model.

function run(coupleId: number, name: string, input: Record<string, unknown> = {}) {
  const out = executeAgentTool(coupleId, name, input);
  return { ...out, data: out.isError ? null : JSON.parse(out.content) };
}

function insertBooking(
  coupleId: number,
  supplierId: string,
  date: string,
  status: string,
  notes: string | null,
) {
  const t = now();
  return Number(
    db
      .prepare(
        "INSERT INTO supplier_bookings (supplier_id, couple_id, event_date, status, notes, amount_huf, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)",
      )
      .run(supplierId, coupleId, date, status, notes, t, t).lastInsertRowid,
  );
}

describe("assistant vendor, household, honeymoon and party reads", () => {
  let c: { token: string; coupleId: number };
  let other: { token: string; coupleId: number };
  let bookingId: number;
  let foreignBookingId: number;

  beforeAll(async () => {
    wipeAll();
    c = await bootstrapCouple("agent-vendor-reads-a@weddly.test");
    other = await bootstrapCouple("agent-vendor-reads-b@weddly.test");
    const t = now();

    db.prepare(
      `UPDATE couples SET honeymoon_destination = 'Lisbon', honeymoon_start_date = '2027-06-01',
              honeymoon_end_date = '2027-06-08', honeymoon_origin_iata = 'BUD' WHERE id = ?`,
    ).run(c.coupleId);
    db.prepare(
      "INSERT INTO planning_items (couple_id, kind, title, topic, done, created_at, updated_at) VALUES (?, 'task', 'Book flights', 'honeymoon', 0, ?, ?)",
    ).run(c.coupleId, t, t);

    const hh = Number(
      db
        .prepare(
          "INSERT INTO households (couple_id, code, label, notes, created_at, updated_at) VALUES (?, 'SECRETCODE1', 'Kovács family', 'Grandma is hard of hearing', ?, ?)",
        )
        .run(c.coupleId, t, t).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO guests (couple_id, full_name, group_tag, rsvp_status, invite_code, household_id, email, created_at, updated_at) VALUES (?, 'Anna Kovács', 'her_family', 'yes', 'INVITECODE01', ?, 'anna@example.test', ?, ?)",
    ).run(c.coupleId, hh, t, t);

    bookingId = insertBooking(
      c.coupleId,
      "listing-photo-1",
      "2027-06-05",
      "vendor_seen",
      "Asked about drone shots",
    );
    foreignBookingId = insertBooking(
      other.coupleId,
      "listing-photo-1",
      "2027-06-05",
      "requested",
      null,
    );
    db.prepare(
      "INSERT INTO booking_messages (booking_id, sender_kind, body, created_at) VALUES (?, 'couple', 'Do you cover the reception?', ?)",
    ).run(bookingId, t);
    db.prepare(
      "INSERT INTO booking_messages (booking_id, sender_kind, body, created_at) VALUES (?, 'vendor', 'Yes, all day.', ?)",
    ).run(bookingId, t + 1000);

    const q = Number(
      db
        .prepare(
          "INSERT INTO booking_quotes (booking_id, currency, title, valid_until, deposit_amount, sent_at, created_at, updated_at) VALUES (?, 'EUR', 'Full day', '2000-01-01', 300, ?, ?, ?)",
        )
        .run(bookingId, t, t, t).lastInsertRowid,
    );
    db.prepare(
      "INSERT INTO booking_quote_lines (quote_id, label, unit_amount, qty, sort_order) VALUES (?, 'Coverage', 1000, 1, 0)",
    ).run(q);
    db.prepare(
      "INSERT INTO booking_quote_lines (quote_id, label, unit_amount, qty, sort_order) VALUES (?, 'Album', 250, 2, 1)",
    ).run(q);

    db.prepare(
      "INSERT INTO wedding_party_members (couple_id, name, role, role_label, status, created_at, updated_at) VALUES (?, 'Péter', 'best_man', 'Vőfély', 'said_yes', ?, ?)",
    ).run(c.coupleId, t, t);
    db.prepare(
      "INSERT INTO wedding_party_members (couple_id, name, role, role_label, status, created_at, updated_at) VALUES (?, 'Lili', 'bridesmaid', 'Koszorúslány', 'not_asked', ?, ?)",
    ).run(c.coupleId, t, t);
  });

  test("honeymoon returns the destination, dates and its planning tasks", () => {
    const r = run(c.coupleId, "get_honeymoon");
    expect(r.data.destination).toBe("Lisbon");
    expect(r.data.origin_airport).toBe("BUD");
    expect(r.data.tasks).toEqual([expect.objectContaining({ title: "Book flights", done: 0 })]);
  });

  test("households list members and notes but never the invite code", () => {
    const r = run(c.coupleId, "list_households");
    expect(r.data[0].label).toBe("Kovács family");
    expect(r.data[0].members).toEqual([{ name: "Anna Kovács", status: "yes" }]);
    expect(r.content).not.toContain("SECRETCODE1");
    expect(r.content).not.toContain("INVITECODE01");
    expect(r.content).not.toContain("anna@example.test");
  });

  test("vendor inquiries show the couple's own bookings only", () => {
    const r = run(c.coupleId, "list_vendor_inquiries");
    expect(r.data.map((b: { booking_id: number }) => b.booking_id)).toEqual([bookingId]);
    expect(r.data[0].status).toBe("vendor_seen");
  });

  test("vendor messages are in order and labelled by sender", () => {
    const r = run(c.coupleId, "list_vendor_messages", { booking_id: bookingId });
    expect(r.data.map((m: { from: string }) => m.from)).toEqual(["couple", "vendor"]);
    expect(r.data[1].text).toBe("Yes, all day.");
  });

  test("another couple's conversation is refused", () => {
    const r = run(c.coupleId, "list_vendor_messages", { booking_id: foreignBookingId });
    expect(r.data.error).toContain("No inquiry");
    const q = run(c.coupleId, "list_vendor_quotes", { booking_id: foreignBookingId });
    expect(q.data).toEqual([]);
  });

  test("quote status is derived and the total is summed from the lines", () => {
    const r = run(c.coupleId, "list_vendor_quotes", { booking_id: bookingId });
    expect(r.data[0].total).toBe(1500);
    expect(r.data[0].deposit).toBe(300);
    // valid_until is in the past, so an unanswered sent quote reads as expired.
    expect(r.data[0].status).toBe("expired");
    expect(r.data[0].lines.length).toBe(2);
  });

  test("wedding party status counts answers and lists who has not answered", () => {
    const r = run(c.coupleId, "get_wedding_party_status");
    expect(r.data.counts).toEqual({ said_yes: 1, not_asked: 1 });
    expect(r.data.not_yet_answered).toEqual([
      { name: "Lili", role: "Koszorúslány", status: "not_asked" },
    ]);
  });
});
