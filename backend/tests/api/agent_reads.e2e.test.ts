import { beforeAll, describe, expect, test } from "bun:test";
import "../setup";
import { db, now } from "../../src/db";
import { executeAgentTool } from "../../src/domain/user_agents";
import { localToday } from "../../src/domain/agent_reads";
import { bootstrapCouple, wipeAll } from "../helpers";

// The assistant's read tools: budget, payments due, RSVP picture, unseated
// guests, gifts, and the planning filters. Run through the tool executor with
// seeded rows, so what is under test is the query and the couple scoping, not
// the model.

function run(coupleId: number, name: string, input: Record<string, unknown> = {}) {
  const out = executeAgentTool(coupleId, name, input);
  return { ...out, data: out.isError ? null : JSON.parse(out.content) };
}

function guest(
  coupleId: number,
  name: string,
  rsvp: string,
  group = "other",
  extra: Record<string, unknown> = {},
) {
  const t = now();
  const r = db
    .prepare(
      `INSERT INTO guests (couple_id, full_name, group_tag, rsvp_status, invite_code, meal_choice, dietary, is_plus_one, accommodation_needed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      coupleId,
      name,
      group,
      rsvp,
      `R${coupleId}${Math.random().toString(36).slice(2, 10)}`,
      (extra.meal as string | undefined) ?? null,
      (extra.dietary as string | undefined) ?? null,
      extra.plusOne ? 1 : 0,
      extra.accommodation ? 1 : 0,
      t,
      t,
    );
  return Number(r.lastInsertRowid);
}

describe("assistant read tools", () => {
  let c: { token: string; coupleId: number };
  let other: { token: string; coupleId: number };
  let supplierId: string;

  beforeAll(async () => {
    wipeAll();
    c = await bootstrapCouple("agent-reads-a@weddly.test");
    other = await bootstrapCouple("agent-reads-b@weddly.test");
    const t = now();
    db.prepare("UPDATE couples SET budget_ceiling_huf = 10000 WHERE id = ?").run(c.coupleId);
    db.prepare(
      "INSERT INTO budget_lines (couple_id, category, label, planned_huf, actual_huf, paid_huf, created_at, updated_at) VALUES (?, 'venue', 'Venue', 6000, 7500, 2000, ?, ?)",
    ).run(c.coupleId, t, t);
    db.prepare(
      "INSERT INTO budget_lines (couple_id, category, label, planned_huf, actual_huf, paid_huf, created_at, updated_at) VALUES (?, 'music', 'DJ', 1000, 900, 0, ?, ?)",
    ).run(c.coupleId, t, t);
    supplierId = `sup_reads_${t}`;
    db.prepare(
      "INSERT INTO couple_suppliers (id, couple_id, name, category, created_at, updated_at) VALUES (?, ?, 'Cake Co', 'cake_dessert', ?, ?)",
    ).run(supplierId, c.coupleId, t, t);
    db.prepare(
      "INSERT INTO supplier_installments (couple_id, supplier_id, label, amount_huf, due_date, paid_at, sort_order, created_at, updated_at) VALUES (?, ?, 'Deposit', 300, '2000-01-01', NULL, 0, ?, ?)",
    ).run(c.coupleId, supplierId, t, t);
    db.prepare(
      "INSERT INTO supplier_installments (couple_id, supplier_id, label, amount_huf, due_date, paid_at, sort_order, created_at, updated_at) VALUES (?, ?, 'Final', 700, '2999-01-01', NULL, 1, ?, ?)",
    ).run(c.coupleId, supplierId, t, t);
    db.prepare(
      "INSERT INTO supplier_installments (couple_id, supplier_id, label, amount_huf, due_date, paid_at, sort_order, created_at, updated_at) VALUES (?, ?, 'Paid', 100, '2000-02-01', ?, 2, ?, ?)",
    ).run(c.coupleId, supplierId, t, t, t);

    guest(c.coupleId, "Yes Person", "yes", "her_family", {
      meal: "meat",
      dietary: "nuts",
      accommodation: true,
    });
    guest(c.coupleId, "Plus Yes", "yes", "his_friends", { plusOne: true });
    guest(c.coupleId, "Maybe Person", "maybe", "her_friends", { meal: "fish" });
    guest(c.coupleId, "No Person", "no", "work");
    guest(c.coupleId, "Pending Person", "pending", "other");
    guest(other.coupleId, "Other Couple Guest", "yes");

    db.prepare(
      "INSERT INTO planning_items (couple_id, kind, title, done, due_date, created_at, updated_at) VALUES (?, 'task', 'Book photographer', 0, '2000-01-01', ?, ?)",
    ).run(c.coupleId, t, t);
    db.prepare(
      "INSERT INTO planning_items (couple_id, kind, title, done, created_at, updated_at) VALUES (?, 'task', 'Send invites', 1, ?, ?)",
    ).run(c.coupleId, t, t);
    db.prepare(
      "INSERT INTO planning_items (couple_id, kind, title, scheduled_time, done, created_at, updated_at) VALUES (?, 'schedule', 'First dance', '19:30', 0, ?, ?)",
    ).run(c.coupleId, t, t);
    db.prepare(
      "INSERT INTO received_gifts (couple_id, title, note, created_at, updated_at) VALUES (?, 'Silver tray', 'thank-you sent', ?, ?)",
    ).run(c.coupleId, t, t);
  });

  test("budget summary totals the lines and names the worst overspend", () => {
    const r = run(c.coupleId, "get_budget_summary");
    expect(r.isError).toBe(false);
    expect(r.data.ceiling).toBe(10000);
    expect(r.data.total_planned).toBe(7000);
    expect(r.data.total_actual).toBe(8400);
    expect(r.data.total_paid).toBe(2000);
    expect(r.data.lines_over_plan).toBe(1);
    expect(r.data.worst_overspends[0].label).toBe("Venue");
    expect(r.data.worst_overspends[0].over_by).toBe(1500);
  });

  test("payments due lists unpaid installments, overdue ones flagged, paid ones absent", () => {
    const all = run(c.coupleId, "list_payments_due");
    expect(all.data.map((x: { label: string }) => x.label)).toEqual(["Deposit", "Final"]);
    expect(all.data[0].overdue).toBe(1);
    expect(all.data[1].overdue).toBe(0);
    const overdue = run(c.coupleId, "list_payments_due", { overdue_only: true });
    expect(overdue.data.length).toBe(1);
    expect(overdue.data[0].supplier).toBe("Cake Co");
  });

  test("RSVP summary counts answers and expected people including yes plus-ones", () => {
    const r = run(c.coupleId, "get_rsvp_summary");
    expect(r.data.counts).toEqual({ yes: 2, maybe: 1, no: 1, pending: 1 });
    expect(r.data.plus_ones_who_said_yes).toBe(1);
    expect(r.data.expected_people).toBe(3);
    expect(r.data.with_dietary_notes).toBe(1);
    expect(r.data.needing_accommodation).toBe(1);
  });

  test("unseated guests excludes those who declined and other couples' guests", () => {
    const r = run(c.coupleId, "list_unseated_guests");
    const names = (r.data as Array<{ name: string }>).map((x) => x.name);
    expect(names).toContain("Yes Person");
    expect(names).toContain("Pending Person");
    expect(names).not.toContain("No Person");
    expect(names).not.toContain("Other Couple Guest");
  });

  test("gifts are searchable and carry the couple's note", () => {
    const r = run(c.coupleId, "list_received_gifts", { search: "tray" });
    expect(r.data).toEqual([
      expect.objectContaining({ title: "Silver tray", note: "thank-you sent" }),
    ]);
  });

  test("planning items filter by kind and open tasks", () => {
    const tasks = run(c.coupleId, "list_planning_items", { kind: "task", open_only: true });
    expect(tasks.data.map((x: { title: string }) => x.title)).toEqual(["Book photographer"]);
    const sched = run(c.coupleId, "list_planning_items", { kind: "schedule" });
    expect(sched.data[0].scheduled_time).toBe("19:30");
  });

  test("the reads are scoped to the asking couple", () => {
    expect(run(other.coupleId, "get_rsvp_summary").data.counts.yes).toBe(1);
    expect(run(other.coupleId, "list_payments_due").data).toEqual([]);
  });

  test("today is the couple's local calendar date", () => {
    expect(localToday(new Date(2026, 4, 9, 23, 30))).toBe("2026-05-09");
  });
});
