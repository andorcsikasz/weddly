// Accommodation ↔ budget: a lodging's price is a planned cost, mirrored into
// the budget as one "accommodation" line. Covers the lifecycle the mirror has
// to survive: create, reprice (the same line, never a second one), clear the
// price (line goes), delete the lodging (line goes), and the one thing that
// must never happen: deleting a lodging removes a line the couple typed by
// hand.

import "../setup";

import { describe, expect, test } from "bun:test";
import { bootstrapCouple, req, wipeAll } from "../helpers";

interface BudgetLine {
  id: number;
  category: string;
  label: string;
  planned_huf: number;
  actual_huf: number;
}

interface Lodging {
  id: number;
  name: string;
  price_huf: number | null;
  budget_line_id: number | null;
}

async function createLodging(token: string, body: Record<string, unknown>): Promise<Lodging> {
  const res = await req<{ accommodation: Lodging }>("POST", "/api/accommodations", body, { token });
  expect(res.status).toBe(201);
  return res.data.accommodation;
}

async function patchLodging(
  token: string,
  id: number,
  body: Record<string, unknown>,
): Promise<Lodging> {
  const res = await req<{ accommodation: Lodging }>("PATCH", `/api/accommodations/${id}`, body, {
    token,
  });
  expect(res.status).toBe(200);
  return res.data.accommodation;
}

async function accommodationLines(token: string): Promise<BudgetLine[]> {
  const res = await req<{ lines: BudgetLine[] }>("GET", "/api/budget/lines", undefined, { token });
  expect(res.status).toBe(200);
  return res.data.lines.filter((l) => l.category === "accommodation");
}

describe("accommodation price → budget line", () => {
  test("a priced lodging gets one planned accommodation line", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("acc-budget-create@weddly.test");
    const lodging = await createLodging(token, {
      name: "Teleki-Wattay",
      capacity: 30,
      price_huf: 450000,
    });

    expect(lodging.budget_line_id).not.toBeNull();
    const lines = await accommodationLines(token);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.id).toBe(lodging.budget_line_id as number);
    expect(lines[0]?.label).toBe("Teleki-Wattay");
    expect(lines[0]?.planned_huf).toBe(450000);
    // Planned only: the couple marks it paid in the budget, not here.
    expect(lines[0]?.actual_huf).toBe(0);
  });

  test("a lodging without a price gets no line", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("acc-budget-noprice@weddly.test");
    const lodging = await createLodging(token, { name: "Friend's barn", capacity: 8 });

    expect(lodging.budget_line_id).toBeNull();
    expect(await accommodationLines(token)).toHaveLength(0);
  });

  test("repricing and renaming update the SAME line, never add a second", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("acc-budget-reprice@weddly.test");
    const lodging = await createLodging(token, { name: "Star Inn", price_huf: 100000 });
    const lineId = lodging.budget_line_id;

    const updated = await patchLodging(token, lodging.id, {
      name: "Star Inn Annex",
      price_huf: 120000,
    });

    expect(updated.budget_line_id).toBe(lineId);
    const lines = await accommodationLines(token);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.label).toBe("Star Inn Annex");
    expect(lines[0]?.planned_huf).toBe(120000);
  });

  test("clearing the price removes the line and unlinks the lodging", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("acc-budget-clear@weddly.test");
    const lodging = await createLodging(token, { name: "Pension", price_huf: 90000 });
    expect(await accommodationLines(token)).toHaveLength(1);

    const cleared = await patchLodging(token, lodging.id, { price_huf: null });

    expect(cleared.budget_line_id).toBeNull();
    expect(await accommodationLines(token)).toHaveLength(0);
  });

  test("deleting a lodging removes its line", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("acc-budget-delete@weddly.test");
    const lodging = await createLodging(token, { name: "Apartment", price_huf: 70000 });
    expect(await accommodationLines(token)).toHaveLength(1);

    const del = await req("DELETE", `/api/accommodations/${lodging.id}`, undefined, { token });
    expect(del.status).toBe(200);

    expect(await accommodationLines(token)).toHaveLength(0);
  });

  test("deleting a lodging never touches a hand-typed accommodation line", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("acc-budget-handtyped@weddly.test");
    // A line the couple typed themselves in the budget. Nothing links to it.
    const manual = await req<{ line: BudgetLine }>(
      "POST",
      "/api/budget/lines",
      { category: "accommodation", label: "Deposit to the hotel", planned_huf: 50000 },
      { token },
    );
    expect(manual.status).toBe(201);
    const lodging = await createLodging(token, { name: "Hotel", price_huf: 200000 });

    await req("DELETE", `/api/accommodations/${lodging.id}`, undefined, { token });

    const lines = await accommodationLines(token);
    expect(lines.map((l) => l.label)).toEqual(["Deposit to the hotel"]);
  });
});
