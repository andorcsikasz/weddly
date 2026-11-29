// Day-of run-of-show CRUD helpers. All queries take a coupleId so the caller
// is responsible for scoping to the authenticated couple via getCoupleForUser.

import type {
  ScheduleCategory,
  ScheduleEvent,
  ScheduleLink,
  ScheduleLinkPoint,
  UpsertScheduleCategoryInput,
  UpsertScheduleEventInput,
} from "@shared/schedule";
import {
  SCHEDULE_MAX_CATEGORY_NAME_LEN,
  SCHEDULE_MAX_DURATION,
  SCHEDULE_MAX_LABEL_LEN,
  SCHEDULE_MAX_LOCATION_LEN,
  SCHEDULE_MAX_MINUTES,
  SCHEDULE_MAX_NOTES_LEN,
  SCHEDULE_MAX_RESPONSIBLE_LEN,
  SCHEDULE_MAX_SUPPLIER_ID_LEN,
  SCHEDULE_MIN_DURATION,
} from "@shared/schedule";
import { db, now } from "../db";
import { HttpError } from "../lib/http";

export interface ScheduleEventRow {
  id: number;
  couple_id: number;
  label: string;
  starts_at_minutes: number;
  duration_minutes: number | null;
  location: string | null;
  notes: string | null;
  responsible: string | null;
  couple_supplier_id: string | null;
  category_id: number | null;
  sort_order: number;
  is_key_moment: number;
  created_at: number;
  updated_at: number;
}

export interface ScheduleCategoryRow {
  id: number;
  couple_id: number;
  name: string;
  couple_supplier_id: string | null;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export function toScheduleCategory(row: ScheduleCategoryRow): ScheduleCategory {
  return {
    id: row.id,
    couple_id: row.couple_id,
    name: row.name,
    couple_supplier_id: row.couple_supplier_id,
    sort_order: row.sort_order,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toScheduleEvent(row: ScheduleEventRow): ScheduleEvent {
  return {
    id: row.id,
    couple_id: row.couple_id,
    label: row.label,
    starts_at_minutes: row.starts_at_minutes,
    duration_minutes: row.duration_minutes,
    location: row.location,
    notes: row.notes,
    responsible: row.responsible,
    couple_supplier_id: row.couple_supplier_id,
    category_id: row.category_id ?? null,
    sort_order: row.sort_order,
    is_key_moment: row.is_key_moment === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** Strict-ish runtime validation. Returns the normalised values; throws
 *  HttpError(400) on any violation so the route layer can let it bubble. */
export interface ParsedScheduleEvent {
  label: string;
  starts_at_minutes: number;
  duration_minutes: number | null;
  location: string | null;
  notes: string | null;
  responsible: string | null;
  couple_supplier_id: string | null;
  category_id: number | null;
  sort_order: number;
  is_key_moment: boolean;
}

function parseLabel(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, "label required");
  const trimmed = raw.trim();
  if (!trimmed) throw new HttpError(400, "label required");
  if (trimmed.length > SCHEDULE_MAX_LABEL_LEN) {
    throw new HttpError(400, `label too long (max ${SCHEDULE_MAX_LABEL_LEN} chars)`);
  }
  return trimmed;
}

function parseStartsAt(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > SCHEDULE_MAX_MINUTES) {
    throw new HttpError(400, `starts_at_minutes must be an integer 0..${SCHEDULE_MAX_MINUTES}`);
  }
  return n;
}

function parseDuration(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < SCHEDULE_MIN_DURATION || n > SCHEDULE_MAX_DURATION) {
    throw new HttpError(
      400,
      `duration_minutes must be an integer ${SCHEDULE_MIN_DURATION}..${SCHEDULE_MAX_DURATION}`,
    );
  }
  return n;
}

function parseOptionalString(raw: unknown, max: number, field: string): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw new HttpError(400, `${field} must be a string`);
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) throw new HttpError(400, `${field} too long (max ${max} chars)`);
  return trimmed;
}

function parseKeyMoment(raw: unknown, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  if (typeof raw === "boolean") return raw;
  if (raw === 1 || raw === 0) return raw === 1;
  throw new HttpError(400, "is_key_moment must be a boolean");
}

/** Lane reference. Null/empty means the general timeline. Ownership of a
 *  non-null id is checked by the route (it needs the couple), not here. */
function parseCategoryId(raw: unknown, fallback: number | null): number | null {
  if (raw === undefined) return fallback;
  if (raw === null || raw === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "category_id must be a lane id");
  return n;
}

function parseSortOrder(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < -1_000_000 || n > 1_000_000) {
    throw new HttpError(400, "sort_order out of range");
  }
  return n;
}

/** Full parse for POST. Every required field must be present. */
export function parseUpsertCreate(body: Partial<UpsertScheduleEventInput>): ParsedScheduleEvent {
  return {
    label: parseLabel(body.label),
    starts_at_minutes: parseStartsAt(body.starts_at_minutes),
    duration_minutes: parseDuration(body.duration_minutes),
    location: parseOptionalString(body.location, SCHEDULE_MAX_LOCATION_LEN, "location"),
    notes: parseOptionalString(body.notes, SCHEDULE_MAX_NOTES_LEN, "notes"),
    responsible: parseOptionalString(body.responsible, SCHEDULE_MAX_RESPONSIBLE_LEN, "responsible"),
    couple_supplier_id: parseOptionalString(
      body.couple_supplier_id,
      SCHEDULE_MAX_SUPPLIER_ID_LEN,
      "couple_supplier_id",
    ),
    category_id: parseCategoryId(body.category_id, null),
    sort_order: parseSortOrder(body.sort_order, 0),
    is_key_moment: parseKeyMoment(body.is_key_moment, false),
  };
}

/** Partial parse for PATCH — every missing field defaults to the existing
 *  row's value so the client can change just one field. */
export function parseUpsertPatch(
  body: Partial<UpsertScheduleEventInput>,
  existing: ScheduleEventRow,
): ParsedScheduleEvent {
  return {
    label: body.label === undefined ? existing.label : parseLabel(body.label),
    starts_at_minutes:
      body.starts_at_minutes === undefined
        ? existing.starts_at_minutes
        : parseStartsAt(body.starts_at_minutes),
    duration_minutes:
      body.duration_minutes === undefined
        ? existing.duration_minutes
        : parseDuration(body.duration_minutes),
    location:
      body.location === undefined
        ? existing.location
        : parseOptionalString(body.location, SCHEDULE_MAX_LOCATION_LEN, "location"),
    notes:
      body.notes === undefined
        ? existing.notes
        : parseOptionalString(body.notes, SCHEDULE_MAX_NOTES_LEN, "notes"),
    responsible:
      body.responsible === undefined
        ? existing.responsible
        : parseOptionalString(body.responsible, SCHEDULE_MAX_RESPONSIBLE_LEN, "responsible"),
    couple_supplier_id:
      body.couple_supplier_id === undefined
        ? existing.couple_supplier_id
        : parseOptionalString(
            body.couple_supplier_id,
            SCHEDULE_MAX_SUPPLIER_ID_LEN,
            "couple_supplier_id",
          ),
    category_id: parseCategoryId(body.category_id, existing.category_id ?? null),
    sort_order: parseSortOrder(body.sort_order, existing.sort_order),
    is_key_moment:
      body.is_key_moment === undefined
        ? existing.is_key_moment === 1
        : parseKeyMoment(body.is_key_moment, false),
  };
}

export function listScheduleEvents(coupleId: number): ScheduleEvent[] {
  const rows = db
    .prepare(
      `SELECT * FROM schedule_events
         WHERE couple_id = ?
         ORDER BY starts_at_minutes ASC, sort_order ASC, id ASC`,
    )
    .all(coupleId) as ScheduleEventRow[];
  return rows.map(toScheduleEvent);
}

export function getScheduleEventScoped(id: number, coupleId: number): ScheduleEventRow | null {
  return (
    (db.prepare("SELECT * FROM schedule_events WHERE id = ? AND couple_id = ?").get(id, coupleId) as
      | ScheduleEventRow
      | undefined) ?? null
  );
}

export function insertScheduleEvent(
  coupleId: number,
  parsed: ParsedScheduleEvent,
): ScheduleEventRow {
  const ts = now();
  const result = db
    .prepare(
      `INSERT INTO schedule_events
         (couple_id, label, starts_at_minutes, duration_minutes, location, notes,
          responsible, couple_supplier_id, category_id, sort_order, is_key_moment,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      coupleId,
      parsed.label,
      parsed.starts_at_minutes,
      parsed.duration_minutes,
      parsed.location,
      parsed.notes,
      parsed.responsible,
      parsed.couple_supplier_id,
      parsed.category_id,
      parsed.sort_order,
      parsed.is_key_moment ? 1 : 0,
      ts,
      ts,
    );
  const id = Number(result.lastInsertRowid);
  return db.prepare("SELECT * FROM schedule_events WHERE id = ?").get(id) as ScheduleEventRow;
}

export function updateScheduleEvent(
  id: number,
  coupleId: number,
  parsed: ParsedScheduleEvent,
): ScheduleEventRow {
  const ts = now();
  db.prepare(
    `UPDATE schedule_events SET
       label = ?, starts_at_minutes = ?, duration_minutes = ?, location = ?,
       notes = ?, responsible = ?, couple_supplier_id = ?, category_id = ?, sort_order = ?,
       is_key_moment = ?, updated_at = ?
     WHERE id = ? AND couple_id = ?`,
  ).run(
    parsed.label,
    parsed.starts_at_minutes,
    parsed.duration_minutes,
    parsed.location,
    parsed.notes,
    parsed.responsible,
    parsed.couple_supplier_id,
    parsed.category_id,
    parsed.sort_order,
    parsed.is_key_moment ? 1 : 0,
    ts,
    id,
    coupleId,
  );
  return db.prepare("SELECT * FROM schedule_events WHERE id = ?").get(id) as ScheduleEventRow;
}

/** How many events the couple has already flagged as key moments, optionally
 *  excluding one id (the row being updated). Used to enforce MAX_KEY_MOMENTS. */
export function countKeyMoments(coupleId: number, exceptId?: number): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM schedule_events
        WHERE couple_id = ? AND is_key_moment = 1 AND id != ?`,
    )
    .get(coupleId, exceptId ?? -1) as { n: number };
  return row.n;
}

export function deleteScheduleEvent(id: number, coupleId: number): boolean {
  let removed = false;
  db.transaction(() => {
    db.prepare(
      "DELETE FROM schedule_event_links WHERE couple_id = ? AND (a_event_id = ? OR b_event_id = ?)",
    ).run(coupleId, id, id);
    const result = db
      .prepare("DELETE FROM schedule_events WHERE id = ? AND couple_id = ?")
      .run(id, coupleId);
    removed = result.changes > 0;
  })();
  return removed;
}

// ── Ties between beats ───────────────────────────────────────────────────────

export interface ScheduleLinkRow {
  id: number;
  couple_id: number;
  a_event_id: number;
  a_point: string;
  b_event_id: number;
  b_point: string;
  created_at: number;
}

export function toScheduleLink(row: ScheduleLinkRow): ScheduleLink {
  return {
    id: row.id,
    couple_id: row.couple_id,
    a_event_id: row.a_event_id,
    a_point: row.a_point === "end" ? "end" : "start",
    b_event_id: row.b_event_id,
    b_point: row.b_point === "end" ? "end" : "start",
    created_at: row.created_at,
  };
}

export function parseLinkPoint(raw: unknown): ScheduleLinkPoint {
  if (raw === "start" || raw === "end") return raw;
  throw new HttpError(400, "point must be start or end", { code: "link_bad_point" });
}

/** Minute the given point of a beat sits at, or null when that point does not
 *  exist (an end on an open-ended beat). */
export function eventPointMinutes(
  row: { starts_at_minutes: number; duration_minutes: number | null },
  point: ScheduleLinkPoint,
): number | null {
  if (point === "start") return row.starts_at_minutes;
  if (row.duration_minutes === null || row.duration_minutes <= 0) return null;
  return row.starts_at_minutes + row.duration_minutes;
}

/** The start a beat must have for `point` to land on `target`. */
export function startForPoint(
  target: number,
  point: ScheduleLinkPoint,
  duration: number | null,
): number | null {
  if (point === "start") return target;
  if (duration === null || duration <= 0) return null;
  return target - duration;
}

export function listScheduleLinks(coupleId: number): ScheduleLink[] {
  return linkRows(coupleId).map(toScheduleLink);
}

function linkRows(coupleId: number): ScheduleLinkRow[] {
  return db
    .prepare("SELECT * FROM schedule_event_links WHERE couple_id = ? ORDER BY id ASC")
    .all(coupleId) as ScheduleLinkRow[];
}

interface TieEdge {
  self: ScheduleLinkPoint;
  other: number;
  otherPoint: ScheduleLinkPoint;
}

function tieAdjacency(coupleId: number): Map<number, TieEdge[]> {
  const adj = new Map<number, TieEdge[]>();
  const push = (id: number, edge: TieEdge) => {
    const list = adj.get(id);
    if (list) list.push(edge);
    else adj.set(id, [edge]);
  };
  for (const row of linkRows(coupleId)) {
    const l = toScheduleLink(row);
    push(l.a_event_id, { self: l.a_point, other: l.b_event_id, otherPoint: l.b_point });
    push(l.b_event_id, { self: l.b_point, other: l.a_event_id, otherPoint: l.a_point });
  }
  return adj;
}

/** True when `a` and `b` already sit in one tied group. A second tie between
 *  them (or any tie that closes a loop) could contradict the first, so the
 *  route refuses it. */
export function eventsAreTied(coupleId: number, a: number, b: number): boolean {
  const adj = tieAdjacency(coupleId);
  const seen = new Set<number>([a]);
  const queue = [a];
  while (queue.length > 0) {
    const cur = queue.shift() as number;
    if (cur === b) return true;
    for (const edge of adj.get(cur) ?? []) {
      if (!seen.has(edge.other)) {
        seen.add(edge.other);
        queue.push(edge.other);
      }
    }
  }
  return false;
}

export function getScheduleLinkScoped(id: number, coupleId: number): ScheduleLinkRow | null {
  return (
    (db
      .prepare("SELECT * FROM schedule_event_links WHERE id = ? AND couple_id = ?")
      .get(id, coupleId) as ScheduleLinkRow | undefined) ?? null
  );
}

export function insertScheduleLink(
  coupleId: number,
  input: {
    a_event_id: number;
    a_point: ScheduleLinkPoint;
    b_event_id: number;
    b_point: ScheduleLinkPoint;
  },
): ScheduleLinkRow {
  const result = db
    .prepare(
      `INSERT INTO schedule_event_links
         (couple_id, a_event_id, a_point, b_event_id, b_point, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(coupleId, input.a_event_id, input.a_point, input.b_event_id, input.b_point, now());
  return db
    .prepare("SELECT * FROM schedule_event_links WHERE id = ?")
    .get(Number(result.lastInsertRowid)) as ScheduleLinkRow;
}

export function deleteScheduleLink(id: number, coupleId: number): boolean {
  const result = db
    .prepare("DELETE FROM schedule_event_links WHERE id = ? AND couple_id = ?")
    .run(id, coupleId);
  return result.changes > 0;
}

export function readEvent(id: number, coupleId: number): ScheduleEventRow | null {
  return (
    (db.prepare("SELECT * FROM schedule_events WHERE id = ? AND couple_id = ?").get(id, coupleId) as
      | ScheduleEventRow
      | undefined) ?? null
  );
}

/** Re-fit every beat tied (directly or through a chain) to `sourceId` so each
 *  tie holds again after the source moved or changed length. `fixed` are beats
 *  that must not move: the anchor of a tie being created, whose place is what
 *  the new beat is fitted to. Returns the rows that changed, with fresh
 *  updated_at, for the client to merge. Must run inside a transaction: a tie
 *  that would fall outside the day throws and the whole write rolls back. */
export function propagateLinkedMoves(
  coupleId: number,
  sourceId: number,
  fixed: number[] = [],
): ScheduleEventRow[] {
  const adj = tieAdjacency(coupleId);
  const visited = new Set<number>([sourceId, ...fixed]);
  const queue = [sourceId];
  const moved: ScheduleEventRow[] = [];
  while (queue.length > 0) {
    const curId = queue.shift() as number;
    const cur = readEvent(curId, coupleId);
    if (!cur) continue;
    for (const edge of adj.get(curId) ?? []) {
      if (visited.has(edge.other)) continue;
      visited.add(edge.other);
      const target = eventPointMinutes(cur, edge.self);
      if (target === null) continue;
      const other = readEvent(edge.other, coupleId);
      if (!other) continue;
      const next = startForPoint(target, edge.otherPoint, other.duration_minutes);
      if (next === null) {
        throw new HttpError(400, "A tied end needs a duration", { code: "link_needs_duration" });
      }
      if (next < 0 || next > SCHEDULE_MAX_MINUTES) {
        throw new HttpError(400, "A tied beat would fall outside the wedding day", {
          code: "link_out_of_range",
        });
      }
      if (next === other.starts_at_minutes) continue;
      db.prepare(
        "UPDATE schedule_events SET starts_at_minutes = ?, updated_at = ? WHERE id = ? AND couple_id = ?",
      ).run(next, now(), edge.other, coupleId);
      const fresh = readEvent(edge.other, coupleId);
      if (fresh) moved.push(fresh);
      queue.push(edge.other);
    }
  }
  return moved;
}

// ── Lanes ────────────────────────────────────────────────────────────────────

function parseCategoryName(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, "name required");
  const trimmed = raw.trim();
  if (!trimmed) throw new HttpError(400, "name required");
  if (trimmed.length > SCHEDULE_MAX_CATEGORY_NAME_LEN) {
    throw new HttpError(400, `name too long (max ${SCHEDULE_MAX_CATEGORY_NAME_LEN} chars)`);
  }
  return trimmed;
}

/** Validated lane input. `couple_supplier_id` is the raw value: ownership is
 *  checked by the route against the couple's own suppliers. */
export interface ParsedScheduleCategory {
  name: string;
  couple_supplier_id: string | null;
  sort_order: number;
}

export function parseCategoryCreate(
  body: Partial<UpsertScheduleCategoryInput>,
  nextSortOrder: number,
): ParsedScheduleCategory {
  return {
    name: parseCategoryName(body.name),
    couple_supplier_id: parseOptionalString(
      body.couple_supplier_id,
      SCHEDULE_MAX_SUPPLIER_ID_LEN,
      "couple_supplier_id",
    ),
    sort_order: parseSortOrder(body.sort_order, nextSortOrder),
  };
}

export function parseCategoryPatch(
  body: Partial<UpsertScheduleCategoryInput>,
  existing: ScheduleCategoryRow,
): ParsedScheduleCategory {
  return {
    name: body.name === undefined ? existing.name : parseCategoryName(body.name),
    couple_supplier_id:
      body.couple_supplier_id === undefined
        ? existing.couple_supplier_id
        : parseOptionalString(
            body.couple_supplier_id,
            SCHEDULE_MAX_SUPPLIER_ID_LEN,
            "couple_supplier_id",
          ),
    sort_order: parseSortOrder(body.sort_order, existing.sort_order),
  };
}

export function listScheduleCategories(coupleId: number): ScheduleCategory[] {
  const rows = db
    .prepare(
      `SELECT * FROM schedule_categories
         WHERE couple_id = ?
         ORDER BY sort_order ASC, id ASC`,
    )
    .all(coupleId) as ScheduleCategoryRow[];
  return rows.map(toScheduleCategory);
}

export function getScheduleCategoryScoped(
  id: number,
  coupleId: number,
): ScheduleCategoryRow | null {
  return (
    (db
      .prepare("SELECT * FROM schedule_categories WHERE id = ? AND couple_id = ?")
      .get(id, coupleId) as ScheduleCategoryRow | undefined) ?? null
  );
}

export function countScheduleCategories(coupleId: number): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM schedule_categories WHERE couple_id = ?")
    .get(coupleId) as { n: number };
  return row.n;
}

/** One past the highest existing sort_order, so a new lane lands last. */
export function nextCategorySortOrder(coupleId: number): number {
  const row = db
    .prepare(
      "SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM schedule_categories WHERE couple_id = ?",
    )
    .get(coupleId) as { n: number };
  return row.n;
}

export function insertScheduleCategory(
  coupleId: number,
  parsed: ParsedScheduleCategory,
): ScheduleCategoryRow {
  const ts = now();
  const result = db
    .prepare(
      `INSERT INTO schedule_categories
         (couple_id, name, couple_supplier_id, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(coupleId, parsed.name, parsed.couple_supplier_id, parsed.sort_order, ts, ts);
  const id = Number(result.lastInsertRowid);
  return db
    .prepare("SELECT * FROM schedule_categories WHERE id = ?")
    .get(id) as ScheduleCategoryRow;
}

export function updateScheduleCategory(
  id: number,
  coupleId: number,
  parsed: ParsedScheduleCategory,
): ScheduleCategoryRow {
  const ts = now();
  db.prepare(
    `UPDATE schedule_categories SET name = ?, couple_supplier_id = ?, sort_order = ?, updated_at = ?
       WHERE id = ? AND couple_id = ?`,
  ).run(parsed.name, parsed.couple_supplier_id, parsed.sort_order, ts, id, coupleId);
  return db
    .prepare("SELECT * FROM schedule_categories WHERE id = ?")
    .get(id) as ScheduleCategoryRow;
}

/** Remove a lane. Its beats fall back to the general timeline: the events are
 *  kept, only their `category_id` is cleared, in the same transaction so a
 *  crash cannot leave a beat pointing at a lane that no longer exists. */
export function deleteScheduleCategory(id: number, coupleId: number): boolean {
  let removed = false;
  db.transaction(() => {
    db.prepare(
      "UPDATE schedule_events SET category_id = NULL WHERE category_id = ? AND couple_id = ?",
    ).run(id, coupleId);
    const result = db
      .prepare("DELETE FROM schedule_categories WHERE id = ? AND couple_id = ?")
      .run(id, coupleId);
    removed = result.changes > 0;
  })();
  return removed;
}

/** Does this supplier belong to the couple? Lanes may only link the couple's
 *  own suppliers, so a foreign id cannot be attached to a lane. */
export function coupleOwnsSupplier(coupleId: number, supplierId: string): boolean {
  const row = db
    .prepare("SELECT 1 AS ok FROM couple_suppliers WHERE id = ? AND couple_id = ?")
    .get(supplierId, coupleId) as { ok: number } | null;
  return row !== null;
}

/** Does this lane belong to the couple? Used before an event is attached to it. */
export function coupleOwnsCategory(coupleId: number, categoryId: number): boolean {
  return getScheduleCategoryScoped(categoryId, coupleId) !== null;
}
