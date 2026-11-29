// Day-of run-of-show CRUD. Couple-scoped — every endpoint goes through
// requireAuth and getCoupleForUser. PATCH honours `If-Match: <updated_at>`
// for optimistic concurrency, matching budget / seating.

import {
  MAX_KEY_MOMENTS,
  SCHEDULE_MAX_CATEGORIES,
  type UpsertScheduleCategoryInput,
  type UpsertScheduleEventInput,
} from "@shared/schedule";
import { addAuditLog } from "../lib/audit";
import { getCoupleForUser } from "../domain/couples";
import { markCoupleCalendarDirty } from "../domain/google_calendar";
import {
  countKeyMoments,
  countScheduleCategories,
  coupleOwnsCategory,
  coupleOwnsSupplier,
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
  const row = updateScheduleEvent(id, couple.id, parsed);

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
  return json({ event: toScheduleEvent(row) });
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
  router.post("/api/schedule/categories", handleCategoryCreate, true);
  router.patch("/api/schedule/categories/:id", handleCategoryUpdate, true);
  router.delete("/api/schedule/categories/:id", handleCategoryDelete, true);
}
