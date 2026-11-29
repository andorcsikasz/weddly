// Smart-guide snapping for the seating canvas. Pure geometry: a moving table or
// obstacle snaps its edges and centre onto the nearest line of another object
// (or the room's centre / edges) within a threshold, and reports the line so the
// canvas can draw it. Placement is nudged, never refused.
import "./setup";

import { describe, expect, test } from "bun:test";
import { aabbHalf, clampCentreInRoom, snapFootprint } from "../src/pages/seating/SeatingMap";

const ROOM_W = 12_000;
const ROOM_H = 9_000;

describe("aabbHalf", () => {
  test("an unrotated box keeps its half-sides", () => {
    expect(aabbHalf(900, 300, 0)).toEqual({ hx: 900, hy: 300 });
  });

  test("a quarter turn swaps the axes", () => {
    const r = aabbHalf(900, 300, 90);
    expect(r.hx).toBeCloseTo(300, 6);
    expect(r.hy).toBeCloseTo(900, 6);
  });
});

describe("snapFootprint", () => {
  test("a table dragged near another table's left edge snaps onto it", () => {
    const other = { cx: 3000, cy: 4000, hx: 500, hy: 500 }; // left edge at 2500
    // Moving box's left edge sits 20 mm off the 2500 line.
    const moving = { cx: 2520 + 400, cy: 7000, hx: 400, hy: 400 };
    const r = snapFootprint(moving, [other], ROOM_W, ROOM_H, 50);
    expect(r.guideX).toBe(2500);
    expect(r.x).toBe(2900);
    expect(r.guideY).toBeNull();
    expect(r.y).toBe(7000);
  });

  test("the nearest line wins when two are in range", () => {
    const a = { cx: 2000, cy: 4000, hx: 500, hy: 500 }; // right edge 2500
    const b = { cx: 3000, cy: 4000, hx: 500, hy: 500 }; // left edge 2500, centre 3000
    // Moving centre at 2990: centre->3000 is 10 away, its edge->2500 is far.
    const moving = { cx: 2990, cy: 7000, hx: 100, hy: 100 };
    const r = snapFootprint(moving, [a, b], ROOM_W, ROOM_H, 50);
    expect(r.x).toBe(3000);
    expect(r.guideX).toBe(3000);
  });

  test("nothing within the threshold means no snap and no guide", () => {
    const other = { cx: 3000, cy: 4000, hx: 500, hy: 500 };
    const moving = { cx: 6500, cy: 6000, hx: 400, hy: 400 };
    const r = snapFootprint(moving, [other], ROOM_W, ROOM_H, 50);
    expect(r).toEqual({ x: 6500, y: 6000, guideX: null, guideY: null });
  });

  test("the room's centre line is a snap target", () => {
    const moving = { cx: 5980, cy: 2000, hx: 200, hy: 200 };
    const r = snapFootprint(moving, [], ROOM_W, ROOM_H, 50);
    expect(r.guideX).toBe(ROOM_W / 2);
    expect(r.x).toBe(ROOM_W / 2);
  });

  test("a pillar (zero-size box) aligns its centre to a table's centre line", () => {
    const table = { cx: 4000, cy: 4000, hx: 900, hy: 300 };
    const pillar = { cx: 4030, cy: 7000, hx: 150, hy: 150 };
    const r = snapFootprint(pillar, [table], ROOM_W, ROOM_H, 50);
    expect(r.x).toBe(4000);
    expect(r.guideX).toBe(4000);
  });
});

describe("walls", () => {
  test("a block within the wall magnet lands flush against the wall", () => {
    // Left edge 15 mm off the wall at x=0: inside a 20 mm wall magnet, outside
    // the 8 mm object threshold, so only the wall magnet can catch it.
    const block = { cx: 615, cy: 4000, hx: 600, hy: 200 };
    const r = snapFootprint(block, [], ROOM_W, ROOM_H, 8, 20);
    expect(r.guideX).toBe(0);
    expect(r.x).toBe(600);
  });

  test("the wall threshold does not widen the pull toward other objects", () => {
    const table = { cx: 3000, cy: 4000, hx: 500, hy: 500 }; // left edge 2500
    const block = { cx: 2500 - 600 - 15, cy: 7000, hx: 600, hy: 200 };
    const r = snapFootprint(block, [table], ROOM_W, ROOM_H, 8, 20);
    expect(r.guideX).toBeNull();
    expect(r.x).toBe(block.cx);
  });

  test("the wall magnet is wider than the object magnet, not the other way", () => {
    const block = { cx: 630, cy: 4000, hx: 600, hy: 200 }; // 30 mm off the wall
    const r = snapFootprint(block, [], ROOM_W, ROOM_H, 8, 20);
    expect(r.guideX).toBeNull();
  });
});

describe("clampCentreInRoom", () => {
  test("a block cannot hang off the wall by its half-length", () => {
    expect(clampCentreInRoom(-500, 600, ROOM_W)).toBe(600);
    expect(clampCentreInRoom(ROOM_W + 900, 600, ROOM_W)).toBe(ROOM_W - 600);
  });

  test("a box already inside the room is untouched", () => {
    expect(clampCentreInRoom(4000, 600, ROOM_W)).toBe(4000);
  });

  test("a box wider than the room is centred, not pinned to one wall", () => {
    expect(clampCentreInRoom(0, 8000, ROOM_W)).toBe(ROOM_W / 2);
  });
});
