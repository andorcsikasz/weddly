// Pure helpers for the schedule Gantt: lane grouping and drag arithmetic.
// Kept free of React so the rules can be unit-tested directly.

import { type ScheduleCategory, type ScheduleEvent, SCHEDULE_MAX_MINUTES } from "@shared/schedule";

/** A drag lands on this grid, so a beat moves in clean steps rather than by
 *  whatever sub-minute distance the pointer covered. */
export const GANTT_SNAP_MINUTES = 5;

/** Pointer travel under this many pixels is a click (open the editor), not a
 *  drag. Small enough that a deliberate nudge counts, large enough that a
 *  shaky tap does not move a beat. */
export const GANTT_DRAG_THRESHOLD_PX = 4;

export interface GanttLane {
  key: string;
  /** Null = the general timeline. */
  category: ScheduleCategory | null;
  events: ScheduleEvent[];
}

/** Split beats into lanes. The general timeline always comes first. A beat
 *  whose lane no longer exists (deleted on another device, not yet refetched)
 *  falls back to the general timeline rather than vanishing from the chart. */
export function groupIntoLanes(
  events: ScheduleEvent[],
  categories: ScheduleCategory[],
): GanttLane[] {
  const known = new Set(categories.map((c) => c.id));
  const general: ScheduleEvent[] = [];
  const byLane = new Map<number, ScheduleEvent[]>();
  for (const e of events) {
    if (e.category_id === null || !known.has(e.category_id)) {
      general.push(e);
      continue;
    }
    const bucket = byLane.get(e.category_id);
    if (bucket) bucket.push(e);
    else byLane.set(e.category_id, [e]);
  }
  const lanes: GanttLane[] = [{ key: "general", category: null, events: general }];
  for (const c of categories) {
    lanes.push({ key: `lane-${c.id}`, category: c, events: byLane.get(c.id) ?? [] });
  }
  return lanes;
}

/** Minutes a horizontal drag moves a beat, snapped to the grid. Zero when the
 *  track has no measurable width (nothing sensible to scale against). */
export function dragDeltaMinutes(dxPx: number, trackWidthPx: number, spanMinutes: number): number {
  if (trackWidthPx <= 0 || spanMinutes <= 0) return 0;
  const raw = (dxPx / trackWidthPx) * spanMinutes;
  return Math.round(raw / GANTT_SNAP_MINUTES) * GANTT_SNAP_MINUTES;
}

/** Where a beat starts after a move, held inside the two-day clock the schedule
 *  stores (0..SCHEDULE_MAX_MINUTES). A drop past either end pins to that end. */
export function movedStart(originMinutes: number, deltaMinutes: number): number {
  return Math.min(SCHEDULE_MAX_MINUTES, Math.max(0, originMinutes + deltaMinutes));
}

/** Merge rows the server sent back (the saved beat plus any beats a tie moved)
 *  into the local list: replace by id, append what is new. */
export function mergeScheduleEvents(
  current: ScheduleEvent[],
  incoming: ScheduleEvent[],
): ScheduleEvent[] {
  if (incoming.length === 0) return current;
  const byId = new Map(incoming.map((e) => [e.id, e]));
  const next = current.map((e) => byId.get(e.id) ?? e);
  for (const e of incoming) {
    if (!current.some((c) => c.id === e.id)) next.push(e);
  }
  return next;
}
