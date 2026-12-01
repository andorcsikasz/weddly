import "../setup";

import { describe, expect, test } from "bun:test";
import { req, wipeAll, bootstrapCouple } from "../helpers";

// Floor-plan obstacles: pillars and blocks that occupy floor space without
// seating anyone. They live in their own table, so the plan's tables, seats
// and capacity must be unaffected by them.

interface Obstacle {
  id: number;
  label: string;
  kind: string;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  length_mm: number;
  rotation_deg: number;
  couple_id: number;
}

async function addObstacle(token: string, body: Record<string, unknown> = {}) {
  return req<{ obstacle: Obstacle }>(
    "POST",
    "/api/seating/obstacles",
    { kind: "block", x_mm: 3000, y_mm: 2000, width_mm: 800, length_mm: 1600, ...body },
    { token },
  );
}

describe("seating obstacles", () => {
  test("every preset kind is stored and reads back as itself, not as a block", async () => {
    await wipeAll();
    const { token } = await bootstrapCouple("obstacles-kinds@weddly.test");
    const kinds = [
      "pillar",
      "block",
      "food",
      "dance_floor",
      "gate",
      "stage",
      "bar",
      "dj",
      "cake",
      "gifts",
      "photo",
    ];
    for (const kind of kinds) {
      const created = await addObstacle(token, { kind, label: kind });
      expect(created.status).toBe(201);
      expect(created.data.obstacle.kind).toBe(kind);
    }
    const plan = await req<{ obstacles: Obstacle[] }>("GET", "/api/seating/plan", undefined, {
      token,
    });
    const stored = plan.data.obstacles.map((o) => o.kind).sort();
    expect(stored).toEqual([...kinds].sort());
  });

  test("an unknown kind is refused", async () => {
    await wipeAll();
    const { token } = await bootstrapCouple("obstacles-badkind@weddly.test");
    const res = await addObstacle(token, { kind: "fountain" });
    expect(res.status).toBe(400);
  });

  test("create, read in the plan, update, delete", async () => {
    await wipeAll();
    const { token } = await bootstrapCouple("obstacles-crud@weddly.test");

    const created = await addObstacle(token, { label: "Bar", rotation_deg: 405 });
    expect(created.status).toBe(201);
    expect(created.data.obstacle.label).toBe("Bar");
    expect(created.data.obstacle.kind).toBe("block");
    // 405° normalises to 45°, the same rule tables follow.
    expect(created.data.obstacle.rotation_deg).toBe(45);
    const id = created.data.obstacle.id;

    const plan = await req<{ tables: unknown[]; obstacles: Obstacle[] }>(
      "GET",
      "/api/seating/plan",
      undefined,
      { token },
    );
    expect(plan.status).toBe(200);
    expect(plan.data.obstacles.map((o) => o.id)).toEqual([id]);
    expect(plan.data.tables).toHaveLength(0);

    const moved = await req<{ obstacle: Obstacle }>(
      "PATCH",
      `/api/seating/obstacles/${id}`,
      { x_mm: 5000, y_mm: 1000 },
      { token },
    );
    expect(moved.status).toBe(200);
    expect(moved.data.obstacle.x_mm).toBe(5000);
    // Fields left out of a PATCH carry through unchanged.
    expect(moved.data.obstacle.label).toBe("Bar");
    expect(moved.data.obstacle.length_mm).toBe(1600);

    const gone = await req<{ ok: boolean }>("DELETE", `/api/seating/obstacles/${id}`, undefined, {
      token,
    });
    expect(gone.status).toBe(200);
    const after = await req<{ obstacles: Obstacle[] }>("GET", "/api/seating/plan", undefined, {
      token,
    });
    expect(after.data.obstacles).toHaveLength(0);
  });

  test("a pillar is a circle: one diameter, length follows width", async () => {
    await wipeAll();
    const { token } = await bootstrapCouple("obstacles-pillar@weddly.test");
    const r = await addObstacle(token, { kind: "pillar", width_mm: 600, length_mm: 1200 });
    expect(r.status).toBe(201);
    expect(r.data.obstacle.kind).toBe("pillar");
    expect(r.data.obstacle.length_mm).toBe(600);
  });

  test("validation: unknown kind, out-of-range size, bad label are refused", async () => {
    await wipeAll();
    const { token } = await bootstrapCouple("obstacles-validate@weddly.test");
    const badKind = await addObstacle(token, { kind: "table" });
    expect(badKind.status).toBe(400);
    const tiny = await addObstacle(token, { width_mm: 50 });
    expect(tiny.status).toBe(400);
    const huge = await addObstacle(token, { length_mm: 20_000 });
    expect(huge.status).toBe(400);
    const longLabel = await addObstacle(token, { label: "x".repeat(61) });
    expect(longLabel.status).toBe(400);
  });

  test("obstacles never count as tables or seats", async () => {
    await wipeAll();
    const { token } = await bootstrapCouple("obstacles-seats@weddly.test");
    await addObstacle(token, { label: "Stage" });
    await addObstacle(token, { kind: "pillar", label: "Pillar" });
    const plan = await req<{ tables: unknown[]; assignments: unknown[]; obstacles: Obstacle[] }>(
      "GET",
      "/api/seating/plan",
      undefined,
      { token },
    );
    expect(plan.data.obstacles).toHaveLength(2);
    expect(plan.data.tables).toHaveLength(0);
    expect(plan.data.assignments).toHaveLength(0);
  });

  test("another couple cannot read, move or delete an obstacle", async () => {
    await wipeAll();
    const owner = await bootstrapCouple("obstacles-owner@weddly.test");
    const other = await bootstrapCouple("obstacles-other@weddly.test");
    const created = await addObstacle(owner.token, { label: "Mine" });
    const id = created.data.obstacle.id;

    const peek = await req<{ obstacles: Obstacle[] }>("GET", "/api/seating/plan", undefined, {
      token: other.token,
    });
    expect(peek.data.obstacles).toHaveLength(0);

    const move = await req(
      "PATCH",
      `/api/seating/obstacles/${id}`,
      { x_mm: 1 },
      {
        token: other.token,
      },
    );
    expect(move.status).toBe(404);
    const del = await req("DELETE", `/api/seating/obstacles/${id}`, undefined, {
      token: other.token,
    });
    expect(del.status).toBe(404);
  });
});
