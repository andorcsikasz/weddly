// The summary panel's chair arithmetic. Pure, so the numbers the couple reads
// are pinned here rather than inferred from a rendered page.

import { describe, expect, test } from "bun:test";
import { seatingChairTotals } from "@shared/seating";

describe("seatingChairTotals", () => {
  test("empty room reads as zero everywhere", () => {
    expect(seatingChairTotals([], [])).toEqual({
      tableCount: 0,
      chairsTotal: 0,
      chairsDisabled: 0,
      chairsUsable: 0,
      occupied: 0,
      freeChairs: 0,
    });
  });

  test("totals every table's seats and subtracts crossed-out chairs", () => {
    const totals = seatingChairTotals(
      [
        { id: 1, seats: 10, disabled_seats: [0, 9] },
        { id: 2, seats: 70 },
      ],
      [],
    );
    expect(totals.tableCount).toBe(2);
    expect(totals.chairsTotal).toBe(80);
    expect(totals.chairsDisabled).toBe(2);
    expect(totals.chairsUsable).toBe(78);
    expect(totals.freeChairs).toBe(78);
  });

  test("occupied counts guests on usable chairs and free is the remainder", () => {
    const totals = seatingChairTotals(
      [{ id: 1, seats: 4, disabled_seats: [3] }],
      [
        { table_id: 1, seat_index: 0 },
        { table_id: 1, seat_index: 1 },
      ],
    );
    expect(totals.occupied).toBe(2);
    expect(totals.freeChairs).toBe(1);
  });

  test("an assignment on a crossed-out chair or a missing table is ignored", () => {
    const totals = seatingChairTotals(
      [{ id: 1, seats: 4, disabled_seats: [3] }],
      [
        { table_id: 1, seat_index: 3 },
        { table_id: 99, seat_index: 0 },
        { table_id: 1, seat_index: 7 },
      ],
    );
    expect(totals.occupied).toBe(0);
    expect(totals.freeChairs).toBe(3);
  });

  test("free never goes negative even when the chair count shrank under the guests", () => {
    const totals = seatingChairTotals(
      [{ id: 1, seats: 2 }],
      [
        { table_id: 1, seat_index: 0 },
        { table_id: 1, seat_index: 1 },
      ],
    );
    expect(totals.freeChairs).toBe(0);
  });
});
