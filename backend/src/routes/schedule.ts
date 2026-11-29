// Day-of run-of-show CRUD. Couple-scoped — every endpoint goes through
// requireAuth and getCoupleForUser. PATCH honours `If-Match: <updated_at>`
// for optimistic concurrency, matching budget / seating.

import {
  MAX_KEY_MOMENTS,
  SCHEDULE_MAX_CATEGORIES,
  SCHEDULE_MAX_MINUTES,
  type UpsertScheduleCategoryInput,
  type UpsertScheduleEventInput,
  type UpsertScheduleLinkInput,
} from "@shared/schedule";
import { db, now } from "../db";
import type { ScheduleEventRow } from "../domain/schedule";
import { addAuditLog } from "../lib/audit";
import { getCoupleForUser } from "../domain/couples";
import { markCoupleCalendarDirty } from "../domain/google_calendar";
import {
  countKeyMoments,
  countScheduleCategories,
  coupleOwnsCategory,
  coupleOwnsSupplier,
  deleteScheduleLink,
  eventPointMinutes,
  eventsAreTied,
  getScheduleLinkScoped,
  insertScheduleLink,
  listScheduleLinks,
  parseLinkPoint,
  propagateLinkedMoves,
  readEvent as readScheduleEvent,
  startForPoint,
  toScheduleLink,
  deleteScheduleCategory,
  deleteScheduleEvent,
  getScheduleCategoryScoped,
  getScheduleEventScoped,
  insertScheduleCategory,
  insertScheduleEvent,
  listScheduleCategories,
  listScheduleEvents,
  nextCategorySortOrder,
  parseCategoryCreate,
  parseCategoryPatch,
  parseUpsertCreate,
  parseUpsertPatch,
  toScheduleCategory,
  toScheduleEvent,
  updateScheduleCategory,
  updateScheduleEvent,
} from "../domain/schedule";
import { type Ctx, HttpError, json, readJson, requireAuth, type Router } from "../lib/http";

function handleList(ctx: Ctx): Response {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  return json({
    events: listScheduleEvents(couple.id),
    categories: listScheduleCategories(couple.id),
    links: listScheduleLinks(couple.id),
  });
}

/** A beat may only sit in one of the couple's own lanes. A lane id from
 *  another workspace (or a deleted one) is refused, not silently dropped, so
 *  the client never believes a beat landed somewhere it did not. */
function assertLaneOwned(coupleId: number, categoryId: number | null) {
  if (categoryId === null) return;
  if (!coupleOwnsCategory(coupleId, categoryId)) {
    throw new HttpError(400, "Lane not found", { code: "category_not_found" });
  }
}

async function handleCreate(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");

  const body = await readJson<Partial<UpsertScheduleEventInput>>(ctx.req);
  const parsed = parseUpsertCreate(body);
  assertLaneOwned(couple.id, parsed.category_id);
  if (parsed.is_key_moment && countKeyMoments(couple.id) >= MAX_KEY_MOMENTS) {
    throw new HttpError(400, `At most ${MAX_KEY_MOMENTS} key moments`, { code: "key_moment_max" });
  }
  const row = insertScheduleEvent(couple.id, parsed);

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.event_create",
    target_kind: "schedule_event",
    target_id: row.id,
    after: {
      label: parsed.label,
      starts_at_minutes: parsed.starts_at_minutes,
      duration_minutes: parsed.duration_minutes,
    },
  });

  markCoupleCalendarDirty(couple.id);
  return json({ event: toScheduleEvent(row) }, { status: 201 });
}

async function handleUpdate(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  const id = Number(ctx.params.id);
  if (!Number.isFinite(id)) throw new HttpError(400, "Invalid id");

  const existing = getScheduleEventScoped(id, couple.id);
  if (!existing) throw new HttpError(404, "Event not found");

  // Optional optimistic-concurrency guard: clients send the last-seen
  // `updated_at` as If-Match; a mid-air collision returns 409. Same shape
  // as budget / seating.
  const ifMatchRaw = ctx.req.headers.get("if-match");
  if (ifMatchRaw) {
    const cleaned = ifMatchRaw.trim().replace(/^"(.*)"$/, "$1");
    if (cleaned && cleaned !== String(existing.updated_at)) {
      throw new HttpError(409, "Stale schedule event — reload before saving", {
        code: "stale",
        current_updated_at: existing.updated_at,
      });
    }
  }

  const body = await readJson<Partial<UpsertScheduleEventInput>>(ctx.req);
  const parsed = parseUpsertPatch(body, existing);
  assertLaneOwned(couple.id, parsed.category_id);
  // Only block when this PATCH is the one flipping the flag on — re-saving an
  // already-key event (or any other field) must not trip the cap.
  if (
    parsed.is_key_moment &&
    existing.is_key_moment !== 1 &&
    countKeyMoments(couple.id, id) >= MAX_KEY_MOMENTS
  ) {
    throw new HttpError(400, `At most ${MAX_KEY_MOMENTS} key moments`, { code: "key_moment_max" });
  }
  // A change of start or length re-fits every beat tied to this one, in the
  // same transaction: a tie that cannot hold rolls the whole save back.
  const { row, moved } = db.transaction(() => {
    const updated = updateScheduleEvent(id, couple.id, parsed);
    const timeChanged =
      parsed.starts_at_minutes !== existing.starts_at_minutes ||
      parsed.duration_minutes !== existing.duration_minutes;
    return {
      row: updated,
      moved: timeChanged ? propagateLinkedMoves(couple.id, id) : [],
    };
  })();

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.event_update",
    target_kind: "schedule_event",
    target_id: id,
    before: {
      label: existing.label,
      starts_at_minutes: existing.starts_at_minutes,
    },
    after: {
      label: parsed.label,
      starts_at_minutes: parsed.starts_at_minutes,
    },
  });

  markCoupleCalendarDirty(couple.id);
  return json({ event: toScheduleEvent(row), moved: moved.map(toScheduleEvent) });
}

/** Tie a point of one beat to a point of another. The second beat is moved to
 *  meet the first, which stays where it is; moves then carry through its own
 *  ties. A tie that would close a loop, or a beat that is tied to itself, is
 *  refused before anything is written. */
async function handleLinkCreate(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  const body = await readJson<Partial<UpsertScheduleLinkInput>>(ctx.req);
  const aId = Number(body.a_event_id);
  const bId = Number(body.b_event_id);
  if (!Number.isInteger(aId) || !Number.isInteger(bId)) {
    throw new HttpError(400, "a_event_id and b_event_id are required");
  }
  const aPoint = parseLinkPoint(body.a_point);
  const bPoint = parseLinkPoint(body.b_point);
  if (aId === bId) {
    throw new HttpError(400, "A beat cannot be tied to itself", { code: "link_self" });
  }
  const a = getScheduleEventScoped(aId, couple.id);
  const b = getScheduleEventScoped(bId, couple.id);
  if (!a || !b) throw new HttpError(400, "Event not found", { code: "link_event_not_found" });
  if (eventsAreTied(couple.id, aId, bId)) {
    throw new HttpError(400, "These events are already tied together", { code: "link_cycle" });
  }

  const result = db.transaction(() => {
    const target = eventPointMinutes(a, aPoint);
    if (target === null) {
      throw new HttpError(400, "A tied end needs a duration", { code: "link_needs_duration" });
    }
    const next = startForPoint(target, bPoint, b.duration_minutes);
    if (next === null) {
      throw new HttpError(400, "A tied end needs a duration", { code: "link_needs_duration" });
    }
    if (next < 0 || next > SCHEDULE_MAX_MINUTES) {
      throw new HttpError(400, "A tied beat would fall outside the wedding day", {
        code: "link_out_of_range",
      });
    }
    const link = insertScheduleLink(couple.id, {
      a_event_id: aId,
      a_point: aPoint,
      b_event_id: bId,
      b_point: bPoint,
    });
    const moved: ScheduleEventRow[] = [];
    if (next !== b.starts_at_minutes) {
      db.prepare(
        "UPDATE schedule_events SET starts_at_minutes = ?, updated_at = ? WHERE id = ? AND couple_id = ?",
      ).run(next, now(), bId, couple.id);
      const fresh = readScheduleEvent(bId, couple.id);
      if (fresh) moved.push(fresh);
      moved.push(...propagateLinkedMoves(couple.id, bId, [aId]));
    }
    return { link, moved };
  })();

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.link_create",
    target_kind: "schedule_link",
    target_id: result.link.id,
    after: { a_event_id: aId, a_point: aPoint, b_event_id: bId, b_point: bPoint },
  });

  markCoupleCalendarDirty(couple.id);
  return json(
    { link: toScheduleLink(result.link), moved: result.moved.map(toScheduleEvent) },
    { status: 201 },
  );
}

/** Remove a tie. Nothing moves: the beats stay where they are now. */
function handleLinkDelete(ctx: Ctx): Response {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  const id = Number(ctx.params.id);
  if (!Number.isFinite(id)) throw new HttpError(400, "Invalid id");
  const existing = getScheduleLinkScoped(id, couple.id);
  if (!existing) throw new HttpError(404, "Link not found");
  deleteScheduleLink(id, couple.id);

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.link_delete",
    target_kind: "schedule_link",
    target_id: id,
    before: { a_event_id: existing.a_event_id, b_event_id: existing.b_event_id },
  });

  markCoupleCalendarDirty(couple.id);
  return json({ ok: true });
}

/** Clone an existing event with a " (copy)" label suffix, leaving every
 *  other field (time, location, duration, notes) intact. Frontend can PATCH
 *  the new row to a different time afterwards — but the common "almost the
 *  same as the welcome drink, just an hour later" flow no longer needs the
 *  user to retype location + duration. */
function handleDuplicate(ctx: Ctx): Response {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  const id = Number(ctx.params.id);
  if (!Number.isFinite(id)) throw new HttpError(400, "Invalid id");

  const existing = getScheduleEventScoped(id, couple.id);
  if (!existing) throw new HttpError(404, "Event not found");

  const COPY_SUFFIX = " (copy)";
  const baseLabel = existing.label.endsWith(COPY_SUFFIX)
    ? existing.label
    : existing.label + COPY_SUFFIX;
  const row = insertScheduleEvent(couple.id, {
    label: baseLabel,
    starts_at_minutes: existing.starts_at_minutes,
    duration_minutes: existing.duration_minutes,
    location: existing.location,
    notes: existing.notes,
    responsible: existing.responsible,
    couple_supplier_id: existing.couple_supplier_id,
    category_id: existing.category_id ?? null,
    sort_order: existing.sort_order,
    // A clone never inherits the key-moment flag — it would silently eat one of
    // the four slots and could push the couple over the cap.
    is_key_moment: false,
  });

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.event_duplicate",
    target_kind: "schedule_event",
    target_id: row.id,
    after: { source_id: id, label: baseLabel },
  });

  markCoupleCalendarDirty(couple.id);
  return json({ event: toScheduleEvent(row) }, { status: 201 });
}

async function handleCategoryCreate(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");

  if (countScheduleCategories(couple.id) >= SCHEDULE_MAX_CATEGORIES) {
    throw new HttpError(400, `At most ${SCHEDULE_MAX_CATEGORIES} lanes`, {
      code: "category_max",
    });
  }
  const body = await readJson<Partial<UpsertScheduleCategoryInput>>(ctx.req);
  const parsed = parseCategoryCreate(body, nextCategorySortOrder(couple.id));
  if (
    parsed.couple_supplier_id !== null &&
    !coupleOwnsSupplier(couple.id, parsed.couple_supplier_id)
  ) {
    throw new HttpError(400, "Supplier not found", { code: "supplier_not_found" });
  }
  const row = insertScheduleCategory(couple.id, parsed);

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.category_create",
    target_kind: "schedule_category",
    target_id: row.id,
    after: { name: parsed.name, couple_supplier_id: parsed.couple_supplier_id },
  });

  return json({ category: toScheduleCategory(row) }, { status: 201 });
}

async function handleCategoryUpdate(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  const id = Number(ctx.params.id);
  if (!Number.isFinite(id)) throw new HttpError(400, "Invalid id");

  const existing = getScheduleCategoryScoped(id, couple.id);
  if (!existing) throw new HttpError(404, "Lane not found");

  const body = await readJson<Partial<UpsertScheduleCategoryInput>>(ctx.req);
  const parsed = parseCategoryPatch(body, existing);
  if (
    parsed.couple_supplier_id !== null &&
    parsed.couple_supplier_id !== existing.couple_supplier_id &&
    !coupleOwnsSupplier(couple.id, parsed.couple_supplier_id)
  ) {
    throw new HttpError(400, "Supplier not found", { code: "supplier_not_found" });
  }
  const row = updateScheduleCategory(id, couple.id, parsed);

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.category_update",
    target_kind: "schedule_category",
    target_id: id,
    before: { name: existing.name, couple_supplier_id: existing.couple_supplier_id },
    after: { name: parsed.name, couple_supplier_id: parsed.couple_supplier_id },
  });

  return json({ category: toScheduleCategory(row) });
}

function handleCategoryDelete(ctx: Ctx): Response {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  const id = Number(ctx.params.id);
  if (!Number.isFinite(id)) throw new HttpError(400, "Invalid id");

  const existing = getScheduleCategoryScoped(id, couple.id);
  if (!existing) throw new HttpError(404, "Lane not found");

  deleteScheduleCategory(id, couple.id);

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.category_delete",
    target_kind: "schedule_category",
    target_id: id,
    before: { name: existing.name },
  });

  return json({ ok: true });
}

function handleDelete(ctx: Ctx): Response {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(400, "No couple workspace yet");
  const id = Number(ctx.params.id);
  if (!Number.isFinite(id)) throw new HttpError(400, "Invalid id");

  const existing = getScheduleEventScoped(id, couple.id);
  if (!existing) throw new HttpError(404, "Event not found");

  deleteScheduleEvent(id, couple.id);

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "schedule.event_delete",
    target_kind: "schedule_event",
    target_id: id,
    before: { label: existing.label },
  });

  markCoupleCalendarDirty(couple.id);
  return json({ ok: true });
}

export function registerScheduleRoutes(router: Router) {
  router.get("/api/schedule", handleList, true);
  router.post("/api/schedule", handleCreate, true);
  router.post("/api/schedule/:id/duplicate", handleDuplicate, true);
  router.patch("/api/schedule/:id", handleUpdate, true);
  router.delete("/api/schedule/:id", handleDelete, true);
  router.post("/api/schedule/links", handleLinkCreate, true);
  router.delete("/api/schedule/links/:id", handleLinkDelete, true);
  router.post("/api/schedule/categories", handleCategoryCreate, true);
  router.patch("/api/schedule/categories/:id", handleCategoryUpdate, true);
  router.delete("/api/schedule/categories/:id", handleCategoryDelete, true);
}
