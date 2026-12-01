// The aisle advisory only flags a pair when the CHAIRS facing each other leave
// too little walking room. Two tables pushed together with no chair on the
// touching sides are one united table and must stay silent.

import { describe, expect, test } from "bun:test";
import { aisleConflict, tableRects } from "../src/pages/seating/layout";
import type { SeatingTable } from "@shared/types";

function longTable(
  id: number,
  x: number,
  y: number,
  seats: number,
  disabled: number[] = [],
): SeatingTable {
  return {
    id,
    couple_id: 1,
    label: `T${id}`,
    shape: "long",
    seats,
    x_mm: x,
    y_mm: y,
    width_mm: 800,
    length_mm: 1600,
    rotation_deg: 0,
    disabled_seats: disabled,
    baby_seats: [],
    is_kids_table: false,
    created_at: 0,
    updated_at: 0,
  } as unknown as SeatingTable;
}

describe("aisleConflict", () => {
  test("two tables butted end to end with no chairs on the touching ends are united, not flagged", () => {
    // Long tables run along x. The layout puts an end chair at each short
    // end (indices 3 and 7 for 8 seats). Crossing out the two that face each
    // other leaves nothing in the gap, which is what the couple does by hand.
    const a = longTable(1, 0, 0, 8, [3]);
    const b = longTable(2, 1600, 0, 8, [7]);
    expect(aisleConflict(a, b)).toBe(false);
  });

  test("the same pair with a 50 cm gap still has no chair in it, so no warning", () => {
    const a = longTable(1, 0, 0, 8, [3]);
    const b = longTable(2, 2100, 0, 8, [7]);
    expect(aisleConflict(a, b)).toBe(false);
  });

  test("chairs on the facing long sides, bodies touching, are flagged", () => {
    // Stacked along y: the bottom chairs of the top table meet the top chairs
    // of the bottom table, so the seated envelopes overlap.
    const a = longTable(1, 0, 0, 8);
    const b = longTable(2, 0, 800, 8);
    expect(aisleConflict(a, b)).toBe(true);
  });

  test("chairs on facing long sides with less than 80 cm of walking room are flagged", () => {
    // 2000 mm centre to centre leaves 1200 mm between bodies; the chair backs
    // (360 mm each) take 720 of it, leaving 480 mm.
    const a = longTable(1, 0, 0, 8);
    const b = longTable(2, 0, 2000, 8);
    expect(aisleConflict(a, b)).toBe(true);
  });

  test("chairs facing each other with plenty of room are not flagged", () => {
    const a = longTable(1, 0, 0, 8);
    const b = longTable(2, 0, 4000, 8);
    expect(aisleConflict(a, b)).toBe(false);
  });

  test("a side with no usable chairs does not extend the seated rectangle", () => {
    const withChairs = tableRects(longTable(1, 0, 0, 8)).seated;
    const noChairs = tableRects(longTable(1, 0, 0, 0)).seated;
    const body = tableRects(longTable(1, 0, 0, 0)).body;
    expect(noChairs).toEqual(body);
    expect(withChairs.maxY - withChairs.minY).toBeGreaterThan(body.maxY - body.minY);
  });
});
