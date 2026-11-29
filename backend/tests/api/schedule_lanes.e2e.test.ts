import "../setup";

import { describe, expect, test } from "bun:test";
import { bootstrapCouple, req, wipeAll } from "../helpers";

// Lanes of the run of show: the general timeline (no row) plus couple-made
// lanes, each optionally linked to one of the couple's own suppliers. Beats
// carry a category_id. Covers ownership, the cap, the delete-clears-beats rule,
// and the optimistic-concurrency guard the Gantt drag relies on.

async function makeLane(
  token: string,
  body: Record<string, unknown> = {},
): Promise<{ id: number; name: string; couple_supplier_id: string | null; sort_order: number }> {
  const r = await req<{
    category: { id: number; name: string; couple_supplier_id: string | null; sort_order: number };
  }>("POST", "/api/schedule/categories", { name: "Photographer", ...body }, { token });
  expect(r.status).toBe(201);
  return r.data.category;
}

async function makeSupplier(token: string, name = "Studio Fény"): Promise<string> {
  const r = await req<{ supplier: { id: string } }>(
    "POST",
    "/api/couple-suppliers",
    { name, category: "photography" },
    { token },
  );
  expect(r.status).toBe(201);
  return r.data.supplier.id;
}

async function makeEvent(
  token: string,
  body: Record<string, unknown> = {},
): Promise<{
  id: number;
  updated_at: number;
  category_id: number | null;
  starts_at_minutes: number;
}> {
  const r = await req<{
    event: {
      id: number;
      updated_at: number;
      category_id: number | null;
      starts_at_minutes: number;
    };
  }>(
    "POST",
    "/api/schedule",
    { label: "Fotózás", starts_at_minutes: 15 * 60, duration_minutes: 60, ...body },
    { token },
  );
  expect(r.status).toBe(201);
  return r.data.event;
}

describe("schedule lanes", () => {
  test("GET /api/schedule returns events and an empty lane list by default", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    await makeEvent(token);
    const r = await req<{
      events: { category_id: number | null }[];
      categories: unknown[];
    }>("GET", "/api/schedule", undefined, { token });
    expect(r.status).toBe(200);
    expect(r.data.categories).toEqual([]);
    expect(r.data.events[0]?.category_id).toBeNull();
  });

  test("creates a lane, appends sort order, and trims the name", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const a = await makeLane(token, { name: "  Fotós  " });
    const b = await makeLane(token, { name: "Zenekar" });
    expect(a.name).toBe("Fotós");
    expect(b.sort_order).toBeGreaterThan(a.sort_order);
  });

  test("a lane can be linked to the couple's own supplier, and the list returns it", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const supplierId = await makeSupplier(token);
    const lane = await makeLane(token, { couple_supplier_id: supplierId });
    expect(lane.couple_supplier_id).toBe(supplierId);
    const r = await req<{ categories: { id: number; couple_supplier_id: string | null }[] }>(
      "GET",
      "/api/schedule",
      undefined,
      { token },
    );
    expect(r.data.categories.find((c) => c.id === lane.id)?.couple_supplier_id).toBe(supplierId);
  });

  test("refuses a supplier that is not the couple's own", async () => {
    wipeAll();
    const mine = await bootstrapCouple("mine@weddly.test");
    const theirs = await bootstrapCouple("theirs@weddly.test");
    const foreignSupplier = await makeSupplier(theirs.token, "Másé");
    const r = await req(
      "POST",
      "/api/schedule/categories",
      { name: "Fotós", couple_supplier_id: foreignSupplier },
      { token: mine.token },
    );
    expect(r.status).toBe(400);
    expect((r.data as { detail?: { code?: string } }).detail?.code).toBe("supplier_not_found");
  });

  test("validates the lane name", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const blank = await req("POST", "/api/schedule/categories", { name: "   " }, { token });
    expect(blank.status).toBe(400);
    const long = await req("POST", "/api/schedule/categories", { name: "x".repeat(61) }, { token });
    expect(long.status).toBe(400);
    const missing = await req("POST", "/api/schedule/categories", {}, { token });
    expect(missing.status).toBe(400);
  });

  test("caps lanes at 20 per couple", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    for (let i = 0; i < 20; i++) await makeLane(token, { name: `Sáv ${i}` });
    const r = await req("POST", "/api/schedule/categories", { name: "Huszonegyedik" }, { token });
    expect(r.status).toBe(400);
    expect((r.data as { detail?: { code?: string } }).detail?.code).toBe("category_max");
  });

  test("a beat can be filed in an own lane, and a foreign or unknown lane is refused", async () => {
    wipeAll();
    const mine = await bootstrapCouple("mine2@weddly.test");
    const theirs = await bootstrapCouple("theirs2@weddly.test");
    const myLane = await makeLane(mine.token);
    const theirLane = await makeLane(theirs.token);

    const filed = await makeEvent(mine.token, { category_id: myLane.id });
    expect(filed.category_id).toBe(myLane.id);

    const foreign = await req(
      "POST",
      "/api/schedule",
      { label: "X", starts_at_minutes: 600, category_id: theirLane.id },
      { token: mine.token },
    );
    expect(foreign.status).toBe(400);
    expect((foreign.data as { detail?: { code?: string } }).detail?.code).toBe(
      "category_not_found",
    );

    const unknown = await req(
      "POST",
      "/api/schedule",
      { label: "X", starts_at_minutes: 600, category_id: 999999 },
      { token: mine.token },
    );
    expect(unknown.status).toBe(400);

    const junk = await req(
      "POST",
      "/api/schedule",
      { label: "X", starts_at_minutes: 600, category_id: "abc" },
      { token: mine.token },
    );
    expect(junk.status).toBe(400);
  });

  test("a PATCH that only moves the time keeps the lane", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const lane = await makeLane(token);
    const ev = await makeEvent(token, { category_id: lane.id });
    const r = await req<{ event: { starts_at_minutes: number; category_id: number | null } }>(
      "PATCH",
      `/api/schedule/${ev.id}`,
      { starts_at_minutes: 17 * 60 + 15 },
      { token, headers: { "If-Match": String(ev.updated_at) } },
    );
    expect(r.status).toBe(200);
    expect(r.data.event.starts_at_minutes).toBe(17 * 60 + 15);
    expect(r.data.event.category_id).toBe(lane.id);
  });

  test("a stale If-Match on a drag is refused with 409", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const ev = await makeEvent(token);
    const r = await req(
      "PATCH",
      `/api/schedule/${ev.id}`,
      { starts_at_minutes: 18 * 60 },
      { token, headers: { "If-Match": String(ev.updated_at - 1) } },
    );
    expect(r.status).toBe(409);
  });

  test("PATCH category_id null moves a beat back to the general timeline", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const lane = await makeLane(token);
    const ev = await makeEvent(token, { category_id: lane.id });
    const r = await req<{ event: { category_id: number | null } }>(
      "PATCH",
      `/api/schedule/${ev.id}`,
      { category_id: null },
      { token },
    );
    expect(r.status).toBe(200);
    expect(r.data.event.category_id).toBeNull();
  });

  test("duplicating a beat keeps its lane", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const lane = await makeLane(token);
    const ev = await makeEvent(token, { category_id: lane.id });
    const r = await req<{ event: { category_id: number | null; label: string } }>(
      "POST",
      `/api/schedule/${ev.id}/duplicate`,
      undefined,
      { token },
    );
    expect(r.status).toBe(201);
    expect(r.data.event.category_id).toBe(lane.id);
  });

  test("renaming a lane and linking a supplier are partial PATCHes", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const lane = await makeLane(token, { name: "Fotós" });
    const supplierId = await makeSupplier(token);
    const r = await req<{ category: { name: string; couple_supplier_id: string | null } }>(
      "PATCH",
      `/api/schedule/categories/${lane.id}`,
      { couple_supplier_id: supplierId },
      { token },
    );
    expect(r.status).toBe(200);
    expect(r.data.category.name).toBe("Fotós");
    expect(r.data.category.couple_supplier_id).toBe(supplierId);

    const renamed = await req<{ category: { name: string; couple_supplier_id: string | null } }>(
      "PATCH",
      `/api/schedule/categories/${lane.id}`,
      { name: "Fotográfus" },
      { token },
    );
    expect(renamed.data.category.name).toBe("Fotográfus");
    expect(renamed.data.category.couple_supplier_id).toBe(supplierId);
  });

  test("another couple's lane is invisible: 404 on edit and delete", async () => {
    wipeAll();
    const mine = await bootstrapCouple("mine3@weddly.test");
    const theirs = await bootstrapCouple("theirs3@weddly.test");
    const theirLane = await makeLane(theirs.token);
    const patch = await req(
      "PATCH",
      `/api/schedule/categories/${theirLane.id}`,
      { name: "Hijacked" },
      { token: mine.token },
    );
    expect(patch.status).toBe(404);
    const del = await req("DELETE", `/api/schedule/categories/${theirLane.id}`, undefined, {
      token: mine.token,
    });
    expect(del.status).toBe(404);
  });

  test("deleting a lane keeps its beats and moves them to the general timeline", async () => {
    wipeAll();
    const { token } = await bootstrapCouple();
    const lane = await makeLane(token);
    const ev = await makeEvent(token, { category_id: lane.id });

    const del = await req("DELETE", `/api/schedule/categories/${lane.id}`, undefined, { token });
    expect(del.status).toBe(200);

    const list = await req<{
      events: { id: number; category_id: number | null }[];
      categories: { id: number }[];
    }>("GET", "/api/schedule", undefined, { token });
    expect(list.data.categories).toEqual([]);
    const kept = list.data.events.find((e) => e.id === ev.id);
    expect(kept).toBeDefined();
    expect(kept?.category_id).toBeNull();
  });
});
