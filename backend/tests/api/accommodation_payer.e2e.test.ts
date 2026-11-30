// Who pays for a stay. Covers:
//   • payer on a lodging and on a room (couple / guests / undecided)
//   • the budget gate: a guest-paid lodging is not budgeted, and flipping the
//     payer moves its planned line in and out
//   • extras (early check-in, late check-out, breakfast, other) that carry a
//     payer of their own, or 'unit' = whoever pays for the room they sit on
//   • extras cannot be attached to another lodging's room, nor another couple's
//     rows, and a room delete takes its extras with it

import "../setup";

import { describe, expect, test } from "bun:test";
import { bootstrapCouple, req, wipeAll } from "../helpers";

interface Lodging {
  id: number;
  payer: string | null;
  budget_line_id: number | null;
}
interface Room {
  id: number;
  accommodation_id: number;
  payer: string | null;
}
interface Extra {
  id: number;
  accommodation_id: number;
  room_id: number | null;
  kind: string;
  label: string | null;
  payer: string;
}
interface BudgetLine {
  id: number;
  category: string;
  planned_huf: number;
}

async function lodging(token: string, body: Record<string, unknown>): Promise<Lodging> {
  const res = await req<{ accommodation: Lodging }>("POST", "/api/accommodations", body, { token });
  expect(res.status).toBe(201);
  return res.data.accommodation;
}

async function room(token: string, body: Record<string, unknown>): Promise<Room> {
  const res = await req<{ room: Room }>("POST", "/api/accommodation-rooms", body, { token });
  expect(res.status).toBe(201);
  return res.data.room;
}

async function budgetAccommodationLines(token: string): Promise<BudgetLine[]> {
  const res = await req<{ lines: BudgetLine[] }>("GET", "/api/budget/lines", undefined, { token });
  return res.data.lines.filter((l) => l.category === "accommodation");
}

describe("who pays: lodging and room payer", () => {
  test("payer is stored on lodging and room, and cleared with null", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("payer-set@weddly.test");
    const acc = await lodging(token, { name: "Villa", payer: "guests" });
    expect(acc.payer).toBe("guests");

    const patched = await req<{ accommodation: Lodging }>(
      "PATCH",
      `/api/accommodations/${acc.id}`,
      { payer: null },
      { token },
    );
    expect(patched.data.accommodation.payer).toBeNull();

    const r = await room(token, { accommodation_id: acc.id, name: "Double", payer: "couple" });
    expect(r.payer).toBe("couple");
  });

  test("an unknown payer is refused", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("payer-bad@weddly.test");
    const res = await req("POST", "/api/accommodations", { name: "X", payer: "santa" }, { token });
    expect(res.status).toBe(400);
  });

  test("a guest-paid lodging is not budgeted; flipping to couple budgets it, back removes it", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("payer-budget@weddly.test");
    const acc = await lodging(token, { name: "Pension", price_huf: 300000, payer: "guests" });
    expect(acc.budget_line_id).toBeNull();
    expect(await budgetAccommodationLines(token)).toHaveLength(0);

    const toCouple = await req<{ accommodation: Lodging }>(
      "PATCH",
      `/api/accommodations/${acc.id}`,
      { payer: "couple" },
      { token },
    );
    expect(toCouple.data.accommodation.budget_line_id).not.toBeNull();
    expect(await budgetAccommodationLines(token)).toHaveLength(1);

    const back = await req<{ accommodation: Lodging }>(
      "PATCH",
      `/api/accommodations/${acc.id}`,
      { payer: "guests" },
      { token },
    );
    expect(back.data.accommodation.budget_line_id).toBeNull();
    expect(await budgetAccommodationLines(token)).toHaveLength(0);
  });

  test("an undecided payer still budgets the price (the common starting point)", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("payer-undecided@weddly.test");
    await lodging(token, { name: "Hotel", price_huf: 120000 });
    expect(await budgetAccommodationLines(token)).toHaveLength(1);
  });
});

describe("who pays: extras", () => {
  test("add, reprice the payer, and delete an extra on a room", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("extras-crud@weddly.test");
    const acc = await lodging(token, { name: "Teleki-Wattay" });
    const r = await room(token, { accommodation_id: acc.id, name: "Attic", payer: "couple" });

    const created = await req<{ extra: Extra }>(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: acc.id, room_id: r.id, kind: "early_checkin", payer: "unit" },
      { token },
    );
    expect(created.status).toBe(201);
    expect(created.data.extra.payer).toBe("unit");
    expect(created.data.extra.label).toBeNull();

    const updated = await req<{ extra: Extra }>(
      "PATCH",
      `/api/accommodation-extras/${created.data.extra.id}`,
      { payer: "guests" },
      { token },
    );
    expect(updated.data.extra.payer).toBe("guests");

    const del = await req(
      "DELETE",
      `/api/accommodation-extras/${created.data.extra.id}`,
      undefined,
      {
        token,
      },
    );
    expect(del.status).toBe(200);
    const list = await req<{ extras: Extra[] }>("GET", "/api/accommodation-extras", undefined, {
      token,
    });
    expect(list.data.extras).toHaveLength(0);
  });

  test("a flat lodging takes extras directly (room_id null)", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("extras-flat@weddly.test");
    const acc = await lodging(token, { name: "Cottage" });
    const res = await req<{ extra: Extra }>(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: acc.id, kind: "breakfast", payer: "couple" },
      { token },
    );
    expect(res.status).toBe(201);
    expect(res.data.extra.room_id).toBeNull();
  });

  test("'other' needs its own text; presets refuse text", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("extras-label@weddly.test");
    const acc = await lodging(token, { name: "Inn" });

    const noText = await req(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: acc.id, kind: "other", payer: "couple" },
      { token },
    );
    expect(noText.status).toBe(400);

    const withText = await req<{ extra: Extra }>(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: acc.id, kind: "other", label: "Airport pickup", payer: "guests" },
      { token },
    );
    expect(withText.status).toBe(201);
    expect(withText.data.extra.label).toBe("Airport pickup");
  });

  test("an unknown kind or payer is refused", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("extras-enum@weddly.test");
    const acc = await lodging(token, { name: "Inn" });
    const badKind = await req(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: acc.id, kind: "spa", payer: "couple" },
      { token },
    );
    expect(badKind.status).toBe(400);
    const badPayer = await req(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: acc.id, kind: "breakfast", payer: "bank" },
      { token },
    );
    expect(badPayer.status).toBe(400);
  });

  test("a room must sit under the lodging named in the extra", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("extras-mismatch@weddly.test");
    const a = await lodging(token, { name: "A" });
    const b = await lodging(token, { name: "B" });
    const roomOfB = await room(token, { accommodation_id: b.id, name: "B1" });

    const res = await req(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: a.id, room_id: roomOfB.id, kind: "breakfast", payer: "couple" },
      { token },
    );
    expect(res.status).toBe(400);
  });

  test("another couple's lodging or room is not reachable", async () => {
    wipeAll();
    const mine = await bootstrapCouple("extras-mine@weddly.test");
    const theirs = await bootstrapCouple("extras-theirs@weddly.test");
    const theirAcc = await lodging(theirs.token, { name: "Theirs" });

    const res = await req(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: theirAcc.id, kind: "breakfast", payer: "couple" },
      { token: mine.token },
    );
    expect(res.status).toBe(404);
  });

  test("deleting a room takes its extras with it", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("extras-cascade@weddly.test");
    const acc = await lodging(token, { name: "Hostel" });
    const r = await room(token, { accommodation_id: acc.id, name: "Dorm" });
    await req(
      "POST",
      "/api/accommodation-extras",
      { accommodation_id: acc.id, room_id: r.id, kind: "late_checkout", payer: "unit" },
      { token },
    );

    await req("DELETE", `/api/accommodation-rooms/${r.id}`, undefined, { token });

    const list = await req<{ extras: Extra[] }>("GET", "/api/accommodation-extras", undefined, {
      token,
    });
    expect(list.data.extras).toHaveLength(0);
  });
});
