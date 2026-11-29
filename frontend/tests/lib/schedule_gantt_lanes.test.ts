// The Gantt's lane grouping and drag arithmetic. The drag rules are what make a
// move land where the pointer said: a grid snap, a clamp to the two-day clock,
// and a beat that was filed in a lane which has since vanished must not
// disappear from the chart.

import { describe, expect, it } from "bun:test";
import type { ScheduleCategory, ScheduleEvent } from "@shared/schedule";
import {
  GANTT_SNAP_MINUTES,
  dragDeltaMinutes,
  groupIntoLanes,
  mergeScheduleEvents,
  movedStart,
} from "@/pages/schedule/ganttLanes";

function ev(id: number, starts: number, category_id: number | null = null): ScheduleEvent {
  return {
    id,
    couple_id: 1,
    label: `E${id}`,
    starts_at_minutes: starts,
    duration_minutes: 30,
    location: null,
    notes: null,
    responsible: null,
    couple_supplier_id: null,
    category_id,
    sort_order: 0,
    is_key_moment: false,
    created_at: 0,
    updated_at: 0,
  };
}

function lane(id: number, name: string): ScheduleCategory {
  return {
    id,
    couple_id: 1,
    name,
    couple_supplier_id: null,
    sort_order: id,
    created_at: 0,
    updated_at: 0,
  };
}

describe("groupIntoLanes", () => {
  it("puts the general timeline first, then lanes in their own order", () => {
    const lanes = groupIntoLanes(
      [ev(1, 600), ev(2, 700, 5), ev(3, 800, null)],
      [lane(5, "Fotós"), lane(6, "Zenekar")],
    );
    expect(lanes.map((l) => l.key)).toEqual(["general", "lane-5", "lane-6"]);
    expect(lanes[0]?.events.map((e) => e.id)).toEqual([1, 3]);
    expect(lanes[1]?.events.map((e) => e.id)).toEqual([2]);
    expect(lanes[2]?.events).toEqual([]);
  });

  it("keeps a lane with no beats, so a freshly made lane is visible", () => {
    const lanes = groupIntoLanes([ev(1, 600)], [lane(9, "Üres")]);
    const empty = lanes.find((l) => l.category?.id === 9);
    expect(empty).toBeDefined();
    expect(empty?.events).toEqual([]);
  });

  it("folds a beat whose lane no longer exists into the general timeline", () => {
    const lanes = groupIntoLanes([ev(1, 600, 404)], [lane(5, "Fotós")]);
    expect(lanes[0]?.events.map((e) => e.id)).toEqual([1]);
    expect(lanes.flatMap((l) => l.events)).toHaveLength(1);
  });

  it("with no lanes at all, everything is in the general timeline", () => {
    const lanes = groupIntoLanes([ev(1, 600), ev(2, 700)], []);
    expect(lanes).toHaveLength(1);
    expect(lanes[0]?.category).toBeNull();
    expect(lanes[0]?.events).toHaveLength(2);
  });
});

describe("dragDeltaMinutes", () => {
  it("scales pixels to minutes across the track", () => {
    // 600px track over a 600-minute span: 1px is 1 minute.
    expect(dragDeltaMinutes(60, 600, 600)).toBe(60);
    expect(dragDeltaMinutes(-120, 600, 600)).toBe(-120);
  });

  it("snaps to the grid so a move is never a stray minute", () => {
    expect(GANTT_SNAP_MINUTES).toBe(5);
    expect(dragDeltaMinutes(7, 600, 600)).toBe(5);
    expect(dragDeltaMinutes(9, 600, 600)).toBe(10);
    expect(dragDeltaMinutes(-7, 600, 600)).toBe(-5);
  });

  it("is zero when there is nothing sensible to scale against", () => {
    expect(dragDeltaMinutes(200, 0, 600)).toBe(0);
    expect(dragDeltaMinutes(200, 600, 0)).toBe(0);
  });
});

describe("movedStart", () => {
  it("adds the delta", () => {
    expect(movedStart(15 * 60, 30)).toBe(15 * 60 + 30);
  });

  it("never goes before midnight of the wedding day", () => {
    expect(movedStart(20, -300)).toBe(0);
  });

  it("never goes past the end of the two-day clock", () => {
    expect(movedStart(2870, 500)).toBe(2879);
  });
});

describe("mergeScheduleEvents", () => {
  it("replaces rows by id so beats a tie moved take their new positions", () => {
    const current = [ev(1, 600), ev(2, 700), ev(3, 800)];
    const merged = mergeScheduleEvents(current, [{ ...ev(2, 760) }, { ...ev(3, 860) }]);
    expect(merged.map((e) => e.starts_at_minutes)).toEqual([600, 760, 860]);
  });

  it("appends a row it has not seen", () => {
    const merged = mergeScheduleEvents([ev(1, 600)], [ev(9, 900)]);
    expect(merged.map((e) => e.id)).toEqual([1, 9]);
  });

  it("returns the same list when nothing moved", () => {
    const current = [ev(1, 600)];
    expect(mergeScheduleEvents(current, [])).toBe(current);
  });
});
