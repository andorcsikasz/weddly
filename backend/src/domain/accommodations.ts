// Lodgings the couple offers their guests. Couple-scoped CRUD; assignment
// happens via guests.accommodation_id (see guests.ts patch path). Schema
// mirrors `shared/types.ts → Accommodation`.

import type {
  Accommodation,
  AccommodationExtra,
  AccommodationExtraKind,
  AccommodationExtraPayer,
  AccommodationPayer,
  AccommodationRoom,
  RsvpAccommodationOption,
  UpsertAccommodationExtraInput,
  UpsertAccommodationInput,
  UpsertAccommodationRoomInput,
} from "@shared/types";
import { db, now } from "../db";
import { HttpError } from "../lib/http";

const MAX_NAME_LEN = 120;
const MAX_ADDRESS_LEN = 500;
const MAX_LINK_LEN = 500;
const MAX_CONTACT_LEN = 200;
const MAX_NOTES_LEN = 2000;
const MAX_CAPACITY = 100;
const MAX_PRICE_HUF = 100_000_000;

export interface AccommodationRow {
  id: number;
  couple_id: number;
  name: string;
  address: string | null;
  capacity: number;
  price_huf: number | null;
  link: string | null;
  contact: string | null;
  notes: string | null;
  /** 0/1 — is this one of the options guests choose between on the public
   *  RSVP? Off by default; see the column comment in db.ts. */
  offer_on_rsvp: number;
  budget_line_id: number | null;
  payer: string | null;
  created_at: number;
  updated_at: number;
}

/** Only the two real payers survive a read: anything else in the column is
 *  treated as undecided rather than trusted as a payer. */
export function asPayer(raw: string | null): AccommodationPayer | null {
  return raw === "couple" || raw === "guests" ? raw : null;
}

/** Write-side guard. Absent and null both mean "not decided", so a PATCH that
 *  clears the payer sends null. */
function parsePayer(raw: unknown): AccommodationPayer | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (raw === "couple" || raw === "guests") return raw;
  throw new HttpError(400, "payer must be 'couple' or 'guests'");
}

export function toAccommodation(row: AccommodationRow): Accommodation {
  return {
    id: row.id,
    couple_id: row.couple_id,
    name: row.name,
    address: row.address,
    capacity: row.capacity,
    price_huf: row.price_huf,
    link: row.link,
    contact: row.contact,
    notes: row.notes,
    offer_on_rsvp: row.offer_on_rsvp === 1,
    budget_line_id: row.budget_line_id,
    payer: asPayer(row.payer),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** The lodgings a guest is allowed to see and pick on the public RSVP. Only
 *  the fields that help someone decide: no `contact`, no `notes`, no
 *  `capacity`. Those are the couple's own working data and a guest choosing a
 *  bed has no use for the innkeeper's phone number.
 *
 *  Ordered like the couple's own list so the RSVP and the logistics board read
 *  in the same sequence. */
export function listRsvpAccommodationOptions(coupleId: number): RsvpAccommodationOption[] {
  const rows = db
    .prepare(
      `SELECT id, name, address, price_huf, link FROM accommodations
        WHERE couple_id = ? AND offer_on_rsvp = 1
        ORDER BY created_at ASC, id ASC`,
    )
    .all(coupleId) as {
    id: number;
    name: string;
    address: string | null;
    price_huf: number | null;
    link: string | null;
  }[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    address: r.address,
    price_huf: r.price_huf,
    link: r.link,
  }));
}

/** True when this id is a lodging THIS couple actually offers on the RSVP.
 *  The public submit is unauthenticated, so the id it sends is checked here
 *  rather than trusted: without the `offer_on_rsvp` half a guest could park
 *  themselves in a place the couple deliberately kept off the form, and
 *  without the `couple_id` half they could point at another wedding's row. */
export function isRsvpOfferedAccommodation(id: number, coupleId: number): boolean {
  const row = db
    .prepare("SELECT 1 FROM accommodations WHERE id = ? AND couple_id = ? AND offer_on_rsvp = 1")
    .get(id, coupleId);
  return row !== undefined && row !== null;
}

function parseName(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, "name required");
  const trimmed = raw.trim();
  if (!trimmed) throw new HttpError(400, "name required");
  if (trimmed.length > MAX_NAME_LEN) {
    throw new HttpError(400, `name too long (max ${MAX_NAME_LEN} chars)`);
  }
  return trimmed;
}

function parseOptionalString(raw: unknown, max: number, field: string): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") throw new HttpError(400, `${field} must be a string`);
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) throw new HttpError(400, `${field} too long (max ${max} chars)`);
  return trimmed;
}

/** Optional URL field: same length/empty rules as parseOptionalString, but
 *  also enforces an http(s) scheme and stores the normalized href. Without
 *  the scheme guard a `javascript:` value would render as a live href in the
 *  workspace (LogisticsPage anchors it directly). */
function parseOptionalUrl(raw: unknown, max: number, field: string): string | null {
  const trimmed = parseOptionalString(raw, max, field);
  if (trimmed === null) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, `${field} must be a valid http(s) URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new HttpError(400, `${field} must be http(s)`);
  }
  return parsed.href;
}

function parseCapacity(raw: unknown, fallback: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_CAPACITY) {
    throw new HttpError(400, `capacity must be 1..${MAX_CAPACITY}`);
  }
  return n;
}

function parsePriceHuf(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE_HUF) {
    throw new HttpError(400, "price_huf out of range");
  }
  return Math.round(n);
}

export interface ParsedAccommodation {
  name: string;
  address: string | null;
  capacity: number;
  price_huf: number | null;
  link: string | null;
  contact: string | null;
  notes: string | null;
  offer_on_rsvp: boolean;
  payer: AccommodationPayer | null;
}

export function parseAccommodationCreate(
  body: Partial<UpsertAccommodationInput>,
): ParsedAccommodation {
  return {
    name: parseName(body.name),
    address: parseOptionalString(body.address, MAX_ADDRESS_LEN, "address"),
    capacity: parseCapacity(body.capacity, 2),
    price_huf: parsePriceHuf(body.price_huf),
    link: parseOptionalUrl(body.link, MAX_LINK_LEN, "link"),
    contact: parseOptionalString(body.contact, MAX_CONTACT_LEN, "contact"),
    notes: parseOptionalString(body.notes, MAX_NOTES_LEN, "notes"),
    // Publishing to guests is always an explicit act, never a side effect of
    // adding a lodging to the couple's own board.
    offer_on_rsvp: body.offer_on_rsvp === true,
    payer: parsePayer(body.payer),
  };
}

export function parseAccommodationPatch(
  body: Partial<UpsertAccommodationInput>,
  existing: AccommodationRow,
): ParsedAccommodation {
  return {
    name: body.name === undefined ? existing.name : parseName(body.name),
    address:
      body.address === undefined
        ? existing.address
        : parseOptionalString(body.address, MAX_ADDRESS_LEN, "address"),
    capacity: parseCapacity(body.capacity, existing.capacity),
    price_huf: body.price_huf === undefined ? existing.price_huf : parsePriceHuf(body.price_huf),
    link:
      body.link === undefined ? existing.link : parseOptionalUrl(body.link, MAX_LINK_LEN, "link"),
    contact:
      body.contact === undefined
        ? existing.contact
        : parseOptionalString(body.contact, MAX_CONTACT_LEN, "contact"),
    notes:
      body.notes === undefined
        ? existing.notes
        : parseOptionalString(body.notes, MAX_NOTES_LEN, "notes"),
    offer_on_rsvp:
      body.offer_on_rsvp === undefined ? existing.offer_on_rsvp === 1 : body.offer_on_rsvp === true,
    payer: body.payer === undefined ? asPayer(existing.payer) : parsePayer(body.payer),
  };
}

export function listAccommodations(coupleId: number): Accommodation[] {
  const rows = db
    .prepare("SELECT * FROM accommodations WHERE couple_id = ? ORDER BY created_at ASC, id ASC")
    .all(coupleId) as AccommodationRow[];
  return rows.map(toAccommodation);
}

export function getAccommodationScoped(id: number, coupleId: number): AccommodationRow | null {
  return (
    (db.prepare("SELECT * FROM accommodations WHERE id = ? AND couple_id = ?").get(id, coupleId) as
      | AccommodationRow
      | undefined) ?? null
  );
}

// ── Budget mirror ─────────────────────────────────────────────────────────
// A lodging's price is a planned cost, so it lands in the budget as one line
// in the "accommodation" category, the same way a DIY supplier's price does.
// The line is planned-only (actual stays 0): the couple marks it paid in the
// budget, which is where payments are recorded. Must run inside the caller's
// transaction, alongside the accommodation write it mirrors.

const ACCOMMODATION_BUDGET_CATEGORY = "accommodation";

/** The price the couple owes, or null when it is not theirs to budget. A
 *  lodging their guests pay for is not a cost of the wedding. Undecided
 *  (null payer) still budgets: that is the common case before anyone has
 *  thought about it, and the couple can flip it to 'guests' later. */
function budgetedPrice(parsed: ParsedAccommodation): number | null {
  return parsed.payer === "guests" ? null : parsed.price_huf;
}

function syncBudgetLine(
  coupleId: number,
  name: string,
  priceHuf: number | null,
  lineId: number | null,
  ts: number,
): number | null {
  if (priceHuf !== null && priceHuf > 0) {
    if (lineId !== null) {
      db.prepare(
        "UPDATE budget_lines SET label = ?, planned_huf = ?, updated_at = ? WHERE id = ? AND couple_id = ?",
      ).run(name, priceHuf, ts, lineId, coupleId);
      return lineId;
    }
    const r = db
      .prepare(
        `INSERT INTO budget_lines
           (couple_id, category, label, planned_huf, actual_huf, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, NULL, ?, ?)`,
      )
      .run(coupleId, ACCOMMODATION_BUDGET_CATEGORY, name, priceHuf, ts, ts);
    return Number(r.lastInsertRowid);
  }
  // Price cleared (or never set): the mirrored line goes with it.
  if (lineId !== null) {
    db.prepare("DELETE FROM budget_lines WHERE id = ? AND couple_id = ?").run(lineId, coupleId);
  }
  return null;
}

export function insertAccommodation(
  coupleId: number,
  parsed: ParsedAccommodation,
): AccommodationRow {
  const ts = now();
  return db.transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO accommodations
           (couple_id, name, address, capacity, price_huf, link, contact, notes,
            offer_on_rsvp, payer, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        coupleId,
        parsed.name,
        parsed.address,
        parsed.capacity,
        parsed.price_huf,
        parsed.link,
        parsed.contact,
        parsed.notes,
        parsed.offer_on_rsvp ? 1 : 0,
        parsed.payer,
        ts,
        ts,
      );
    const id = Number(result.lastInsertRowid);
    const lineId = syncBudgetLine(coupleId, parsed.name, budgetedPrice(parsed), null, ts);
    db.prepare("UPDATE accommodations SET budget_line_id = ? WHERE id = ?").run(lineId, id);
    return db.prepare("SELECT * FROM accommodations WHERE id = ?").get(id) as AccommodationRow;
  })();
}

export function updateAccommodation(
  id: number,
  coupleId: number,
  parsed: ParsedAccommodation,
): AccommodationRow {
  const ts = now();
  return db.transaction(() => {
    const current = db
      .prepare("SELECT budget_line_id FROM accommodations WHERE id = ? AND couple_id = ?")
      .get(id, coupleId) as { budget_line_id: number | null } | null;
    const lineId = syncBudgetLine(
      coupleId,
      parsed.name,
      budgetedPrice(parsed),
      current?.budget_line_id ?? null,
      ts,
    );
    db.prepare(
      `UPDATE accommodations SET
         name = ?, address = ?, capacity = ?, price_huf = ?, link = ?, contact = ?,
         notes = ?, offer_on_rsvp = ?, payer = ?, budget_line_id = ?, updated_at = ?
       WHERE id = ? AND couple_id = ?`,
    ).run(
      parsed.name,
      parsed.address,
      parsed.capacity,
      parsed.price_huf,
      parsed.link,
      parsed.contact,
      parsed.notes,
      parsed.offer_on_rsvp ? 1 : 0,
      parsed.payer,
      lineId,
      ts,
      id,
      coupleId,
    );
    return db.prepare("SELECT * FROM accommodations WHERE id = ?").get(id) as AccommodationRow;
  })();
}

export function deleteAccommodation(id: number, coupleId: number): boolean {
  return db.transaction(() => {
    const current = db
      .prepare("SELECT budget_line_id FROM accommodations WHERE id = ? AND couple_id = ?")
      .get(id, coupleId) as { budget_line_id: number | null } | null;
    // ON DELETE SET NULL on guests.accommodation_id keeps the guest rows intact;
    // the FK on guests.accommodation_room_id does the same as rooms cascade-delete.
    const result = db
      .prepare("DELETE FROM accommodations WHERE id = ? AND couple_id = ?")
      .run(id, coupleId);
    // The budget line is the lodging's cost, so it leaves with the lodging.
    // Nothing else references it, and a planned line the couple typed by hand
    // is never linked here, so this cannot delete their own entry.
    if (result.changes > 0 && current?.budget_line_id != null) {
      db.prepare("DELETE FROM budget_lines WHERE id = ? AND couple_id = ?").run(
        current.budget_line_id,
        coupleId,
      );
    }
    return result.changes > 0;
  })();
}

// ── Rooms ─────────────────────────────────────────────────────────────────
// Optional subdivision of an accommodation. When an accommodation has rooms,
// guests are placed into a specific room and the cap is enforced per room.

export interface AccommodationRoomRow {
  id: number;
  couple_id: number;
  accommodation_id: number;
  name: string;
  capacity: number;
  payer: string | null;
  created_at: number;
  updated_at: number;
}

export function toAccommodationRoom(row: AccommodationRoomRow): AccommodationRoom {
  return {
    id: row.id,
    couple_id: row.couple_id,
    accommodation_id: row.accommodation_id,
    name: row.name,
    capacity: row.capacity,
    payer: asPayer(row.payer),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface ParsedRoom {
  name: string;
  capacity: number;
  payer: AccommodationPayer | null;
}

export function parseRoomCreate(body: Partial<UpsertAccommodationRoomInput>): ParsedRoom {
  return {
    name: parseName(body.name),
    capacity: parseCapacity(body.capacity, 2),
    payer: parsePayer(body.payer),
  };
}

export function parseRoomPatch(
  body: Partial<UpsertAccommodationRoomInput>,
  existing: AccommodationRoomRow,
): ParsedRoom {
  return {
    name: body.name === undefined ? existing.name : parseName(body.name),
    capacity: parseCapacity(body.capacity, existing.capacity),
    payer: body.payer === undefined ? asPayer(existing.payer) : parsePayer(body.payer),
  };
}

/** All rooms across the couple's accommodations — the LogisticsPage fetches
 *  these once and groups them client-side by accommodation_id. */
export function listRoomsForCouple(coupleId: number): AccommodationRoom[] {
  const rows = db
    .prepare(
      "SELECT * FROM accommodation_rooms WHERE couple_id = ? ORDER BY accommodation_id ASC, created_at ASC, id ASC",
    )
    .all(coupleId) as AccommodationRoomRow[];
  return rows.map(toAccommodationRoom);
}

export function getRoomScoped(id: number, coupleId: number): AccommodationRoomRow | null {
  return (
    (db
      .prepare("SELECT * FROM accommodation_rooms WHERE id = ? AND couple_id = ?")
      .get(id, coupleId) as AccommodationRoomRow | undefined) ?? null
  );
}

export function insertRoom(
  coupleId: number,
  accommodationId: number,
  parsed: ParsedRoom,
): AccommodationRoomRow {
  const ts = now();
  const result = db
    .prepare(
      `INSERT INTO accommodation_rooms
         (couple_id, accommodation_id, name, capacity, payer, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(coupleId, accommodationId, parsed.name, parsed.capacity, parsed.payer, ts, ts);
  const id = Number(result.lastInsertRowid);
  return db
    .prepare("SELECT * FROM accommodation_rooms WHERE id = ?")
    .get(id) as AccommodationRoomRow;
}

export function updateRoom(id: number, coupleId: number, parsed: ParsedRoom): AccommodationRoomRow {
  db.prepare(
    "UPDATE accommodation_rooms SET name = ?, capacity = ?, payer = ?, updated_at = ? WHERE id = ? AND couple_id = ?",
  ).run(parsed.name, parsed.capacity, parsed.payer, now(), id, coupleId);
  return db
    .prepare("SELECT * FROM accommodation_rooms WHERE id = ?")
    .get(id) as AccommodationRoomRow;
}

export function deleteRoom(id: number, coupleId: number): boolean {
  // Clear both assignment columns for guests in this room before dropping it.
  // The FK only nulls accommodation_room_id; accommodation_id would otherwise
  // be left dangling on a now-roomless guest.
  db.prepare(
    "UPDATE guests SET accommodation_id = NULL, accommodation_room_id = NULL, updated_at = ? WHERE accommodation_room_id = ? AND couple_id = ?",
  ).run(now(), id, coupleId);
  const result = db
    .prepare("DELETE FROM accommodation_rooms WHERE id = ? AND couple_id = ?")
    .run(id, coupleId);
  return result.changes > 0;
}

// ── Extras ────────────────────────────────────────────────────────────────
// Paid-for add-ons on a stay (early check-in, late check-out, breakfast, or a
// free-text "other"). Each sits on a room when the lodging has rooms, otherwise
// on the flat lodging. Its payer may be 'unit': whoever pays for that room or
// lodging. Extras carry no price, so nothing here touches the budget.

const EXTRA_KINDS: ReadonlySet<string> = new Set<AccommodationExtraKind>([
  "early_checkin",
  "late_checkout",
  "breakfast",
  "other",
]);

export interface AccommodationExtraRow {
  id: number;
  couple_id: number;
  accommodation_id: number;
  room_id: number | null;
  kind: string;
  label: string | null;
  payer: string;
  created_at: number;
  updated_at: number;
}

export function toAccommodationExtra(row: AccommodationExtraRow): AccommodationExtra {
  return {
    id: row.id,
    couple_id: row.couple_id,
    accommodation_id: row.accommodation_id,
    room_id: row.room_id,
    kind: row.kind as AccommodationExtraKind,
    label: row.label,
    payer: row.payer as AccommodationExtraPayer,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseExtraKind(raw: unknown): AccommodationExtraKind {
  if (typeof raw === "string" && EXTRA_KINDS.has(raw)) return raw as AccommodationExtraKind;
  throw new HttpError(400, "kind must be early_checkin, late_checkout, breakfast or other");
}

function parseExtraPayer(raw: unknown): AccommodationExtraPayer {
  if (raw === "couple" || raw === "guests" || raw === "unit") return raw;
  throw new HttpError(400, "payer must be 'couple', 'guests' or 'unit'");
}

/** Only "other" carries its own text: a preset's name is localised on read,
 *  so storing it here would freeze one language into the row. */
function parseExtraLabel(kind: AccommodationExtraKind, raw: unknown): string | null {
  if (kind !== "other") return null;
  return parseName(raw);
}

export function listExtrasForCouple(coupleId: number): AccommodationExtra[] {
  const rows = db
    .prepare(
      "SELECT * FROM accommodation_extras WHERE couple_id = ? ORDER BY created_at ASC, id ASC",
    )
    .all(coupleId) as AccommodationExtraRow[];
  return rows.map(toAccommodationExtra);
}

export function getExtraScoped(id: number, coupleId: number): AccommodationExtraRow | null {
  return (
    (db
      .prepare("SELECT * FROM accommodation_extras WHERE id = ? AND couple_id = ?")
      .get(id, coupleId) as AccommodationExtraRow | undefined) ?? null
  );
}

export interface ParsedExtra {
  accommodation_id: number;
  room_id: number | null;
  kind: AccommodationExtraKind;
  label: string | null;
  payer: AccommodationExtraPayer;
}

/** Create-side validation. The parent lodging, and the room if one is named,
 *  must both belong to this couple, and the room must sit under that lodging:
 *  an extra can never be attached to someone else's room by id alone. */
export function parseExtraCreate(
  body: Partial<UpsertAccommodationExtraInput>,
  coupleId: number,
): ParsedExtra {
  const accommodationId = Number(body.accommodation_id);
  if (!Number.isInteger(accommodationId)) throw new HttpError(400, "accommodation_id required");
  if (!getAccommodationScoped(accommodationId, coupleId)) {
    throw new HttpError(404, "Accommodation not found");
  }
  let roomId: number | null = null;
  if (body.room_id !== undefined && body.room_id !== null) {
    const n = Number(body.room_id);
    if (!Number.isInteger(n)) throw new HttpError(400, "Invalid room_id");
    const room = getRoomScoped(n, coupleId);
    if (!room) throw new HttpError(404, "Room not found");
    if (room.accommodation_id !== accommodationId) {
      throw new HttpError(400, "room does not belong to this accommodation");
    }
    roomId = room.id;
  }
  const kind = parseExtraKind(body.kind);
  return {
    accommodation_id: accommodationId,
    room_id: roomId,
    kind,
    label: parseExtraLabel(kind, body.label),
    payer: parseExtraPayer(body.payer),
  };
}

/** Patch changes what the extra IS and WHO pays. Where it sits is fixed:
 *  moving an extra to another room is a delete and an add, which keeps the
 *  ownership check in one place. */
export function parseExtraPatch(
  body: Partial<UpsertAccommodationExtraInput>,
  existing: AccommodationExtraRow,
): Omit<ParsedExtra, "accommodation_id" | "room_id"> {
  const kind = body.kind === undefined ? parseExtraKind(existing.kind) : parseExtraKind(body.kind);
  const label =
    body.kind === undefined && body.label === undefined
      ? existing.label
      : parseExtraLabel(kind, body.label ?? existing.label);
  return {
    kind,
    label,
    payer: body.payer === undefined ? parseExtraPayer(existing.payer) : parseExtraPayer(body.payer),
  };
}

export function insertExtra(coupleId: number, parsed: ParsedExtra): AccommodationExtraRow {
  const ts = now();
  const result = db
    .prepare(
      `INSERT INTO accommodation_extras
         (couple_id, accommodation_id, room_id, kind, label, payer, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      coupleId,
      parsed.accommodation_id,
      parsed.room_id,
      parsed.kind,
      parsed.label,
      parsed.payer,
      ts,
      ts,
    );
  return db
    .prepare("SELECT * FROM accommodation_extras WHERE id = ?")
    .get(Number(result.lastInsertRowid)) as AccommodationExtraRow;
}

export function updateExtra(
  id: number,
  coupleId: number,
  parsed: Omit<ParsedExtra, "accommodation_id" | "room_id">,
): AccommodationExtraRow {
  db.prepare(
    "UPDATE accommodation_extras SET kind = ?, label = ?, payer = ?, updated_at = ? WHERE id = ? AND couple_id = ?",
  ).run(parsed.kind, parsed.label, parsed.payer, now(), id, coupleId);
  return db
    .prepare("SELECT * FROM accommodation_extras WHERE id = ?")
    .get(id) as AccommodationExtraRow;
}

export function deleteExtra(id: number, coupleId: number): boolean {
  const result = db
    .prepare("DELETE FROM accommodation_extras WHERE id = ? AND couple_id = ?")
    .run(id, coupleId);
  return result.changes > 0;
}
