// Seating tools for the bring-your-own-agent assistant. The assistant may do
// exactly two things to the plan: put a new long table on the floor, and seat
// guests who have no seat yet into the free seats of a table. Everything else
// (moving or unseating anyone, deleting, re-sizing, conflicts) stays with the
// seating editor.
//
// Every write goes through the same rules the editor follows:
//   - couple scoped: the table and guests are looked up by the user's couple;
//   - billing: the same entitlementBlock() the /api/seating routes use, so a
//     lapsed workspace cannot be edited by asking the assistant instead;
//   - audit: one audit_log row per change, marked `via: "assistant"`;
//   - never moves a guest who already has a seat.

import {
  MAX_TABLE_DIM_MM,
  MAX_TABLE_SEATS,
  MIN_TABLE_DIM_MM,
  maxSeatsForTable,
} from "@shared/seating";
import { AGENT_WRITE_TOOL_NAMES } from "@shared/user_agents";
import { db, now } from "../db";
import { addAuditLog } from "../lib/audit";
import type { AgentToolDef } from "../lib/agent_client";
import { entitlementBlock } from "./billing";

export interface SeatingActor {
  userId: number;
  coupleId: number;
}

/** Seating order for "seat the people": family first, then friends, then the
 *  rest. Within a group guests are seated alphabetically. */
export const SEATING_GROUP_ORDER = [
  "his_family",
  "her_family",
  "his_friends",
  "her_friends",
  "shared_friends",
  "work",
  "other",
] as const;

const FAMILY_GROUPS: ReadonlySet<string> = new Set(["his_family", "her_family"]);
const FRIEND_GROUPS: ReadonlySet<string> = new Set([
  "his_friends",
  "her_friends",
  "shared_friends",
]);

const LONG_TABLE_MIN_M = 0.5;
const LONG_TABLE_MAX_M = MAX_TABLE_DIM_MM / 1000;
const LONG_TABLE_MIN_WIDTH_M = 0.3;
const LONG_TABLE_MAX_WIDTH_M = 5;
const UNSEATED_NAMES_LIMIT = 50;

const WRITE_TOOLS: ReadonlySet<string> = new Set<string>(AGENT_WRITE_TOOL_NAMES);

export function isSeatingTool(name: string): boolean {
  return name === "list_seating_tables" || WRITE_TOOLS.has(name);
}

export function isSeatingWriteTool(name: string): boolean {
  return WRITE_TOOLS.has(name);
}

export const SEATING_TOOL_DEFS: AgentToolDef[] = [
  {
    name: "list_seating_tables",
    description:
      "The tables on the seating plan: id, label, shape, length and width in metres, total seats, seats already taken and free seats. Use it to find a table_id before seating guests.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "create_long_table",
    description:
      "Adds a long rectangular table to the plan, sized by length and width in metres. The seat count is worked out from the size. The table is placed below the existing tables; the couple can drag it. Returns the new table's id.",
    input_schema: {
      type: "object",
      properties: {
        length_m: {
          type: "number",
          description: "The long side in metres, e.g. 4 for a 4 x 1 m table.",
        },
        width_m: {
          type: "number",
          description: "The short side in metres, e.g. 1 for a 4 x 1 m table.",
        },
        label: {
          type: "string",
          description: "Optional name shown on the plan, up to 100 characters.",
        },
      },
      required: ["length_m", "width_m"],
      additionalProperties: false,
    },
  },
  {
    name: "seat_guests_at_table",
    description:
      "Seats guests who do not have a seat yet, filling the free seats of one table in order: his_family and her_family first, then his_friends, her_friends and shared_friends, then work and other. Guests who answered no are skipped, and guests already seated elsewhere are not moved. Reports how many were seated and who did not fit.",
    input_schema: {
      type: "object",
      properties: {
        table_id: { type: "integer", description: "The table to seat guests at." },
      },
      required: ["table_id"],
      additionalProperties: false,
    },
  },
];

type Json = Record<string, unknown>;

function num(input: Json, key: string): number | null {
  const v = input[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function tableBounds(coupleId: number, tableId: number) {
  return db
    .prepare(
      "SELECT id, label, shape, seats, x_mm, y_mm, width_mm, length_mm, disabled_seats_json, baby_seats_json FROM seating_tables WHERE id = ? AND couple_id = ?",
    )
    .get(tableId, coupleId) as TableRecord | null;
}

interface TableRecord {
  id: number;
  label: string;
  shape: string;
  seats: number;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  length_mm: number;
  disabled_seats_json: string;
  baby_seats_json: string;
}

/** Seat indexes a table can take a guest in: not switched off, not a high-chair seat. */
function usableSeatIndexes(table: TableRecord): number[] {
  const blocked = new Set<number>([
    ...parseIndexList(table.disabled_seats_json),
    ...parseIndexList(table.baby_seats_json),
  ]);
  const out: number[] = [];
  for (let i = 0; i < table.seats; i++) if (!blocked.has(i)) out.push(i);
  return out;
}

function parseIndexList(raw: string): number[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 0)
      : [];
  } catch {
    return [];
  }
}

function billingRefusal(userId: number, pathname: string): string | null {
  const reason = entitlementBlock("POST", pathname, userId);
  return reason
    ? "The couple's workspace is read-only right now, so the seating plan cannot be changed. Renewing the subscription turns editing back on."
    : null;
}

function listSeatingTables(actor: SeatingActor): unknown {
  const rows = db
    .prepare(
      `SELECT t.id, t.label, t.shape, t.seats, t.width_mm, t.length_mm,
              t.disabled_seats_json, t.baby_seats_json,
              (SELECT COUNT(*) FROM seat_assignments a WHERE a.table_id = t.id) AS taken
         FROM seating_tables t WHERE t.couple_id = ? ORDER BY t.id LIMIT 200`,
    )
    .all(actor.coupleId) as Array<
    TableRecord & { taken: number; width_mm: number; length_mm: number }
  >;
  return rows.map((r) => {
    const usable = usableSeatIndexes(r).length;
    return {
      id: r.id,
      label: r.label,
      shape: r.shape,
      length_m: r.length_mm / 1000,
      width_m: r.width_mm / 1000,
      seats: usable,
      seats_taken: r.taken,
      seats_free: Math.max(0, usable - r.taken),
    };
  });
}

function createLongTable(actor: SeatingActor, input: Json): unknown {
  const refusal = billingRefusal(actor.userId, "/api/seating/tables");
  if (refusal) throw new SeatingToolError(refusal);

  const a = num(input, "length_m");
  const b = num(input, "width_m");
  if (a === null || b === null)
    throw new SeatingToolError("length_m and width_m are required numbers.");
  // "4 x 1" means 4 m long and 1 m wide whichever order the model wrote them.
  const length = Math.max(a, b);
  const width = Math.min(a, b);
  if (length < LONG_TABLE_MIN_M || length > LONG_TABLE_MAX_M) {
    throw new SeatingToolError(
      `The long side must be between ${LONG_TABLE_MIN_M} and ${LONG_TABLE_MAX_M} m.`,
    );
  }
  if (width < LONG_TABLE_MIN_WIDTH_M || width > LONG_TABLE_MAX_WIDTH_M) {
    throw new SeatingToolError(
      `The short side must be between ${LONG_TABLE_MIN_WIDTH_M} and ${LONG_TABLE_MAX_WIDTH_M} m.`,
    );
  }
  const lengthMm = Math.max(MIN_TABLE_DIM_MM, Math.round(length * 1000));
  const widthMm = Math.max(MIN_TABLE_DIM_MM, Math.round(width * 1000));
  const seats = Math.min(MAX_TABLE_SEATS, maxSeatsForTable("long", widthMm, lengthMm));

  const existing = db
    .prepare("SELECT MAX(y_mm + length_mm / 2) AS bottom FROM seating_tables WHERE couple_id = ?")
    .get(actor.coupleId) as { bottom: number | null };
  const longCount = db
    .prepare("SELECT COUNT(*) AS n FROM seating_tables WHERE couple_id = ? AND shape = 'long'")
    .get(actor.coupleId) as { n: number };
  const rawLabel = typeof input.label === "string" ? input.label.trim() : "";
  const label = rawLabel ? rawLabel.slice(0, 100) : `Long table ${longCount.n + 1}`;
  // Table x/y are the centre of the table. Below the lowest table, centred.
  const x = 3000;
  const y = existing.bottom === null ? 3000 : Math.round(existing.bottom + 1000 + lengthMm / 2);

  const ts = now();
  const result = db
    .prepare(
      `INSERT INTO seating_tables (couple_id, label, shape, seats, x_mm, y_mm, width_mm, length_mm, rotation_deg, disabled_seats_json, baby_seats_json, is_kids_table, created_at, updated_at)
       VALUES (?, ?, 'long', ?, ?, ?, ?, ?, 0, '[]', '[]', 0, ?, ?)`,
    )
    .run(actor.coupleId, label, seats, x, y, widthMm, lengthMm, ts, ts);
  const id = Number(result.lastInsertRowid);
  addAuditLog({
    actor_user_id: actor.userId,
    couple_id: actor.coupleId,
    action: "table.create",
    target_kind: "seating_table",
    target_id: id,
    after: {
      label,
      shape: "long",
      seats,
      length_mm: lengthMm,
      width_mm: widthMm,
      x_mm: x,
      y_mm: y,
      via: "assistant",
    },
  });
  return { id, label, length_m: lengthMm / 1000, width_m: widthMm / 1000, seats };
}

function seatGuestsAtTable(actor: SeatingActor, input: Json): unknown {
  const refusal = billingRefusal(actor.userId, "/api/seating/assign");
  if (refusal) throw new SeatingToolError(refusal);

  const tableId = num(input, "table_id");
  if (tableId === null || !Number.isInteger(tableId))
    throw new SeatingToolError("table_id must be a whole number.");
  const table = tableBounds(actor.coupleId, tableId);
  if (!table) throw new SeatingToolError("No table with that id in this wedding.");

  const taken = new Set(
    (
      db
        .prepare("SELECT seat_index FROM seat_assignments WHERE table_id = ?")
        .all(tableId) as Array<{
        seat_index: number;
      }>
    ).map((r) => r.seat_index),
  );
  const freeSeats = usableSeatIndexes(table).filter((i) => !taken.has(i));

  const guests = db
    .prepare(
      `SELECT id, full_name, group_tag FROM guests
        WHERE couple_id = ?
          AND rsvp_status != 'no'
          AND id NOT IN (SELECT guest_id FROM seat_assignments)
        ORDER BY full_name COLLATE NOCASE`,
    )
    .all(actor.coupleId) as Array<{ id: number; full_name: string; group_tag: string }>;
  const rank = (tag: string) => {
    const i = SEATING_GROUP_ORDER.indexOf(tag as (typeof SEATING_GROUP_ORDER)[number]);
    return i === -1 ? SEATING_GROUP_ORDER.length : i;
  };
  // Array.prototype.sort is stable, so the alphabetical order from SQL survives inside each group.
  guests.sort((x, y) => rank(x.group_tag) - rank(y.group_tag));

  const seated: Array<{ id: number; full_name: string; group_tag: string; seat_index: number }> =
    [];
  const left: string[] = [];
  const insert = db.prepare(
    "INSERT INTO seat_assignments (table_id, seat_index, guest_id) VALUES (?, ?, ?)",
  );
  let cursor = 0;
  db.transaction(() => {
    for (const g of guests) {
      if (cursor >= freeSeats.length) {
        left.push(g.full_name);
        continue;
      }
      const seatIndex = freeSeats[cursor++] as number;
      insert.run(tableId, seatIndex, g.id);
      seated.push({ ...g, seat_index: seatIndex });
    }
  })();

  if (seated.length > 0) {
    addAuditLog({
      actor_user_id: actor.userId,
      couple_id: actor.coupleId,
      action: "seat.assign_bulk",
      target_kind: "seating_table",
      target_id: tableId,
      after: {
        table_label: table.label,
        seated: seated.length,
        families: seated.filter((g) => FAMILY_GROUPS.has(g.group_tag)).length,
        friends: seated.filter((g) => FRIEND_GROUPS.has(g.group_tag)).length,
        via: "assistant",
      },
    });
  }

  return {
    table_id: tableId,
    table_label: table.label,
    seated_count: seated.length,
    families_seated: seated.filter((g) => FAMILY_GROUPS.has(g.group_tag)).length,
    friends_seated: seated.filter((g) => FRIEND_GROUPS.has(g.group_tag)).length,
    seats_free_after: freeSeats.length - seated.length,
    not_seated_count: left.length,
    not_seated: left.slice(0, UNSEATED_NAMES_LIMIT),
  };
}

export class SeatingToolError extends Error {}

/** Runs one seating tool. Returns the JSON-ready result; a SeatingToolError is
 *  reported to the model as a tool error rather than a failed request. */
export function executeSeatingTool(actor: SeatingActor, name: string, input: Json): unknown {
  switch (name) {
    case "list_seating_tables":
      return listSeatingTables(actor);
    case "create_long_table":
      return createLongTable(actor, input);
    case "seat_guests_at_table":
      return seatGuestsAtTable(actor, input);
    default:
      throw new SeatingToolError(`Unknown seating tool ${name}`);
  }
}
