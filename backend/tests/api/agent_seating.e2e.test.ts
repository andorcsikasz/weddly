import { beforeAll, describe, expect, test } from "bun:test";
import "../setup";
import { db } from "../../src/db";
import { executeAgentTool } from "../../src/domain/user_agents";
import { bootstrapCouple, wipeAll } from "../helpers";

// The assistant's seating tools. Runs with AGENT_FAKE=1, so these call the tool
// executor directly (the scripted model is not what is under test). What is
// under test: a long table is sized from metres, guests are seated families
// first then friends, nobody already seated moves, a declined guest is skipped,
// a table of another couple is refused, and every change is audited.

function addGuest(coupleId: number, name: string, group: string, rsvp = "yes"): number {
  const now = Date.now();
  const r = db
    .prepare(
      "INSERT INTO guests (couple_id, full_name, group_tag, rsvp_status, invite_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      coupleId,
      name,
      group,
      rsvp,
      `S${coupleId}${Math.random().toString(36).slice(2, 10)}`,
      now,
      now,
    );
  return Number(r.lastInsertRowid);
}

function run(coupleId: number, userId: number, name: string, input: Record<string, unknown>) {
  const out = executeAgentTool(coupleId, name, input, { userId });
  return { ...out, data: out.isError ? null : JSON.parse(out.content) };
}

function seatNames(tableId: number): string[] {
  return (
    db
      .prepare(
        `SELECT g.full_name AS name FROM seat_assignments a JOIN guests g ON g.id = a.guest_id
          WHERE a.table_id = ? ORDER BY a.seat_index`,
      )
      .all(tableId) as Array<{ name: string }>
  ).map((r) => r.name);
}

describe("assistant seating tools", () => {
  let owner: { token: string; coupleId: number; userId: number };
  let stranger: { token: string; coupleId: number; userId: number };

  beforeAll(async () => {
    wipeAll();
    const a = await bootstrapCouple("seating-agent-a@weddly.test");
    const b = await bootstrapCouple("seating-agent-b@weddly.test");
    const ownerOf = (coupleId: number) =>
      (
        db.prepare("SELECT partner_a_id AS id FROM couples WHERE id = ?").get(coupleId) as {
          id: number;
        }
      ).id;
    owner = { ...a, userId: ownerOf(a.coupleId) };
    stranger = { ...b, userId: ownerOf(b.coupleId) };
  });

  test("a 4 x 1 m table is a long table of 12 seats, whichever order the sides are given", () => {
    const first = run(owner.coupleId, owner.userId, "create_long_table", {
      length_m: 4,
      width_m: 1,
    });
    expect(first.isError).toBe(false);
    expect(first.data.seats).toBe(12);
    expect(first.data.length_m).toBe(4);
    expect(first.data.width_m).toBe(1);

    const swapped = run(owner.coupleId, owner.userId, "create_long_table", {
      width_m: 4,
      length_m: 1,
    });
    expect(swapped.data.length_m).toBe(4);
    expect(swapped.data.width_m).toBe(1);

    const row = db
      .prepare("SELECT shape, length_mm, width_mm, seats FROM seating_tables WHERE id = ?")
      .get(first.data.id) as { shape: string; length_mm: number; width_mm: number; seats: number };
    expect(row).toEqual({ shape: "long", length_mm: 4000, width_mm: 1000, seats: 12 });
  });

  test("absurd sizes are refused as tool errors, not written", () => {
    const before = (
      db
        .prepare("SELECT COUNT(*) AS n FROM seating_tables WHERE couple_id = ?")
        .get(owner.coupleId) as { n: number }
    ).n;
    const tiny = run(owner.coupleId, owner.userId, "create_long_table", {
      length_m: 0.1,
      width_m: 1,
    });
    expect(tiny.isError).toBe(true);
    const missing = run(owner.coupleId, owner.userId, "create_long_table", { length_m: 4 });
    expect(missing.isError).toBe(true);
    const after = (
      db
        .prepare("SELECT COUNT(*) AS n FROM seating_tables WHERE couple_id = ?")
        .get(owner.coupleId) as { n: number }
    ).n;
    expect(after).toBe(before);
  });

  test("families are seated before friends, the declined are skipped, overflow is reported", () => {
    addGuest(owner.coupleId, "Zsófi Friend", "his_friends");
    addGuest(owner.coupleId, "Anna Family", "her_family");
    addGuest(owner.coupleId, "Bence Family", "his_family");
    addGuest(owner.coupleId, "Dóra Work", "work");
    addGuest(owner.coupleId, "Eszter Friend", "her_friends");
    addGuest(owner.coupleId, "Declined Person", "his_family", "no");
    // 14 people for a 12-seat table: the last two do not fit.
    for (let i = 0; i < 9; i++) addGuest(owner.coupleId, `Other ${i}`, "other");

    const table = run(owner.coupleId, owner.userId, "create_long_table", {
      length_m: 4,
      width_m: 1,
      label: "Top table",
    });
    const result = run(owner.coupleId, owner.userId, "seat_guests_at_table", {
      table_id: table.data.id,
    });
    expect(result.isError).toBe(false);
    expect(result.data.seated_count).toBe(12);
    expect(result.data.families_seated).toBe(2);
    expect(result.data.friends_seated).toBe(2);
    expect(result.data.not_seated_count).toBe(2);

    const seated = seatNames(table.data.id);
    expect(seated.slice(0, 2)).toEqual(["Bence Family", "Anna Family"]);
    expect(seated).toContain("Zsófi Friend");
    expect(seated).not.toContain("Declined Person");
    expect(seated.indexOf("Anna Family")).toBeLessThan(seated.indexOf("Zsófi Friend"));
    expect(seated.indexOf("Eszter Friend")).toBeLessThan(seated.indexOf("Dóra Work"));
  });

  test("a second run seats nobody already seated, and does not move them", () => {
    const seatedBefore = seatNames(
      (
        db
          .prepare("SELECT id FROM seating_tables WHERE couple_id = ? AND label = 'Top table'")
          .get(owner.coupleId) as { id: number }
      ).id,
    );
    const table = db
      .prepare("SELECT id FROM seating_tables WHERE couple_id = ? AND label = 'Top table'")
      .get(owner.coupleId) as { id: number };
    const again = run(owner.coupleId, owner.userId, "seat_guests_at_table", { table_id: table.id });
    expect(again.data.seated_count).toBe(0);
    expect(seatNames(table.id)).toEqual(seatedBefore);
  });

  test("disabled seats are not filled", () => {
    const t = run(owner.coupleId, owner.userId, "create_long_table", {
      length_m: 2,
      width_m: 1,
      label: "Small",
    });
    db.prepare("UPDATE seating_tables SET disabled_seats_json = '[0,1]' WHERE id = ?").run(
      t.data.id,
    );
    const r = run(owner.coupleId, owner.userId, "list_seating_tables", {});
    const row = (r.data as Array<{ id: number; seats: number; seats_free: number }>).find(
      (x) => x.id === t.data.id,
    );
    expect(row?.seats).toBe(t.data.seats - 2);
    const seat = run(owner.coupleId, owner.userId, "seat_guests_at_table", { table_id: t.data.id });
    expect(seat.data.seated_count).toBeLessThanOrEqual(t.data.seats - 2);
    const idx = db
      .prepare("SELECT seat_index FROM seat_assignments WHERE table_id = ?")
      .all(t.data.id) as Array<{ seat_index: number }>;
    expect(idx.map((x) => x.seat_index)).not.toContain(0);
    expect(idx.map((x) => x.seat_index)).not.toContain(1);
  });

  test("another couple's table cannot be seated", () => {
    const foreign = run(stranger.coupleId, stranger.userId, "create_long_table", {
      length_m: 3,
      width_m: 1,
    });
    const r = run(owner.coupleId, owner.userId, "seat_guests_at_table", {
      table_id: foreign.data.id,
    });
    expect(r.isError).toBe(true);
  });

  test("each change is audited as made by the assistant", () => {
    const rows = db
      .prepare(
        "SELECT action, after_json FROM audit_log WHERE couple_id = ? AND action IN ('table.create','seat.assign_bulk')",
      )
      .all(owner.coupleId) as Array<{ action: string; after_json: string }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.after_json.includes("assistant"))).toBe(true);
  });

  test("read tool lists the plan with free seats", () => {
    const r = run(owner.coupleId, owner.userId, "list_seating_tables", {});
    expect(r.isError).toBe(false);
    expect(Array.isArray(r.data)).toBe(true);
  });

  test("seating tools refuse to run without an acting user", () => {
    const out = executeAgentTool(owner.coupleId, "create_long_table", { length_m: 4, width_m: 1 });
    expect(out.isError).toBe(true);
  });
});
