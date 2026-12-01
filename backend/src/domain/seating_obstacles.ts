// Floor-plan obstacles: the row mapper and the couple-scoped reader shared by
// the seating plan route and both seating PDF paths, so the printed plan and
// the on-screen one read the same rows through the same mapper.

import { isObstacleKind } from "@shared/seating";
import type { ObstacleKind, SeatingObstacle } from "@shared/types";
import { db } from "../db";

export interface ObstacleRow {
  id: number;
  couple_id: number;
  label: string;
  kind: string;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  length_mm: number;
  rotation_deg: number;
  created_at: number;
  updated_at: number;
}

export function toObstacle(r: ObstacleRow): SeatingObstacle {
  return {
    id: r.id,
    couple_id: r.couple_id,
    label: r.label,
    // Pass the stored kind through. Collapsing unknown kinds to "block" made
    // every preset saved after the first two reload as a plain block.
    kind: (isObstacleKind(r.kind) ? r.kind : "block") as ObstacleKind,
    x_mm: r.x_mm,
    y_mm: r.y_mm,
    width_mm: r.width_mm,
    length_mm: r.length_mm,
    rotation_deg: ((r.rotation_deg % 360) + 360) % 360,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

export function listObstaclesForCouple(coupleId: number): SeatingObstacle[] {
  return (
    db
      .prepare("SELECT * FROM seating_obstacles WHERE couple_id = ? ORDER BY id ASC")
      .all(coupleId) as ObstacleRow[]
  ).map(toObstacle);
}
