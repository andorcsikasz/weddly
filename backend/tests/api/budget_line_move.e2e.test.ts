// Moving a budget line to another category (drag on /app/budget). A move
// shifts the line's planned cost from one category's total to another's, so it
// is guarded like a planned edit: a frozen category on either side refuses it,
// honeymoon (its own page) is never a source or a target, and an unknown
// category is a 400. Amounts, notes and the label come with the line.

import "../setup";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { BudgetLine } from "@shared/types";
import { db } from "../../src/db";
import { bootstrapCouple, req, wipeAll } from "../helpers";

async function createLine(token: string, category: string): Promise<BudgetLine> {
  const r = await req<{ line: BudgetLine }>(
    "POST",
    "/api/budget/lines",
    { category, label: "Tourist tax for 22 people", planned_huf: 0, actual_huf: 28_633 },
    { token },
  );
  expect(r.status).toBe(201);
  return r.data.line;
}

describe("budget line move — change a line's category", () => {
  beforeEach(() => {
    wipeAll();
  });
  afterEach(() => {
    wipeAll();
  });

  test("moves a line and keeps its amounts and label", async () => {
    const { token } = await bootstrapCouple("blm-move@weddly.test");
    const line = await createLine(token, "other");

    const r = await req<{ line: BudgetLine }>(
      "PATCH",
      `/api/budget/lines/${line.id}`,
      { category: "catering" },
      { token },
    );
    expect(r.status).toBe(200);
    expect(r.data.line.category).toBe("catering");
    expect(r.data.line.label).toBe("Tourist tax for 22 people");
    expect(r.data.line.actual_huf).toBe(28_633);
  });

  test("clears the preset key, which named a subcategory of the old category", async () => {
    const { token } = await bootstrapCouple("blm-preset@weddly.test");
    const line = await createLine(token, "other");
    db.prepare("UPDATE budget_lines SET preset_key = ? WHERE id = ?").run("tax", line.id);

    const r = await req<{ line: BudgetLine }>(
      "PATCH",
      `/api/budget/lines/${line.id}`,
      { category: "venue" },
      { token },
    );
    expect(r.status).toBe(200);
    const row = db.prepare("SELECT preset_key FROM budget_lines WHERE id = ?").get(line.id) as {
      preset_key: string | null;
    };
    expect(row.preset_key).toBeNull();
  });

  test("refuses to move a line into honeymoon", async () => {
    const { token } = await bootstrapCouple("blm-honeymoon@weddly.test");
    const line = await createLine(token, "other");
    const r = await req(
      "PATCH",
      `/api/budget/lines/${line.id}`,
      { category: "honeymoon" },
      { token },
    );
    expect(r.status).toBe(400);
  });

  test("refuses an unknown category", async () => {
    const { token } = await bootstrapCouple("blm-bad@weddly.test");
    const line = await createLine(token, "other");
    const r = await req(
      "PATCH",
      `/api/budget/lines/${line.id}`,
      { category: "not-a-category" },
      { token },
    );
    expect(r.status).toBe(400);
  });

  test("refuses a move out of a frozen category", async () => {
    const { token } = await bootstrapCouple("blm-frozen@weddly.test");
    const me = await req<{ couple: { id: number } }>("GET", "/api/couples/current", undefined, {
      token,
    });
    const coupleId = me.data.couple.id;
    const line = await createLine(token, "catering");
    db.prepare("UPDATE couples SET frozen_categories_json = ? WHERE id = ?").run(
      JSON.stringify(["catering"]),
      coupleId,
    );

    const r = await req("PATCH", `/api/budget/lines/${line.id}`, { category: "other" }, { token });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.data)).toContain("frozen");
  });
});
