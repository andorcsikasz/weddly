// Wedding Film routes.
//
// Public (no auth):
//   POST /api/photo-albums/:token/devices        — guest registers device (before any upload)
//   GET  /api/photo-albums/:token               — album info for the guest camera page
//   GET  /api/photo-albums/:token/photos        — reveal-locked photo list
//   POST /api/photo-albums/:token/photos        — guest uploads a photo (multipart)
//   GET  /api/photo-albums/:token/qr            — printable QR code (PNG, ?format=svg for vector)
//
// Authenticated (couple only):
//   GET  /api/photo-albums/film-access          — pricing eligibility check
//   POST /api/photo-albums                      — create album (idempotent)
//   GET  /api/photo-albums/current              — get current couple's album + stats
//   PATCH /api/photo-albums/current             — update settings
//   POST /api/photo-albums/current/rotate-link   — revoke token + slug, issue a new token
//   GET  /api/photo-albums/current/photos       — all uploads (host bypasses reveal lock)
//   DELETE /api/photo-albums/current/photos/:photoId — soft-remove one photo
//   GET  /api/photo-albums/current/devices      — participant list
//   GET  /api/photo-albums/:token/preview        — read-only host preview metadata

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type {
  FilmAccessCheck,
  FilmAesthetic,
  FilmDevice,
  FilmStripeTier,
  PhotoAlbum,
  PhotoAlbumPublic,
} from "@shared/types";
import { FILM_AESTHETICS, FILM_TIER_CAPS, FILM_TIER_PRICE_EUR_CENTS } from "@shared/types";
import { GUEST_PHOTO_MARKETING_NOTICE_VERSION } from "@shared/legal";
import { CONFIG } from "../config";
import { storage } from "../lib/storage";
import { addAuditLog } from "../lib/audit";
import { db, now } from "../db";
import { stripe } from "../domain/billing";
import { paymentProductAvailable, requirePaymentLaunch } from "../domain/payment_launch";
import { filmPaidCents } from "../domain/film";
import {
  FILM_PRICE_TIERS,
  type FilmAudience,
  filmTier,
  filmTierPriceCents,
  filmUpgradeChargeCents,
} from "@shared/film_pricing";
import { validateFilmSlug } from "../domain/film_slug";
import { getCoupleForUser } from "../domain/couples";
import { recordConsent } from "../domain/consents";
import { sendKind } from "../domain/emails";
import { HttpError, json, requireAuth, type Ctx, type Router } from "../lib/http";
import { isUploadedHeif, type SniffedImageMime, sniffUploadedImage } from "../lib/image_sniff";
import { generateQrPng, generateQrSvg } from "../lib/qrcode";
import { rateLimit } from "../lib/rate_limit";

// ─── constants ───────────────────────────────────────────────────────────────

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const FIVE_MONTHS_MS = 5 * 30 * 24 * 60 * 60 * 1000;

/** Keyed by `SniffedImageMime` rather than by `string`, so the lookup is TOTAL:
 *  under `noUncheckedIndexedAccess` a `Record<string, …>` reads back as
 *  possibly-undefined, and the old key was built by template literal, which
 *  accepts that silently and would have written a file named `<id>.undefined`.
 *  The sniffer already returns exactly these three, so nothing changes at
 *  runtime; it just stops the type from allowing a case that cannot happen. */
const PHOTO_MIME_EXT: Record<SniffedImageMime, "jpg" | "png" | "webp"> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

// Sized for a guest shooting the way the camera invites them to: a held
// shutter fires three frames a second, and a capped roll is usually 24-36. At
// 20 then one every 15s, a roll shot back to back spent minutes trickling in
// after the guest had pocketed the phone. 30 then one every 3s still stops a
// script, which is all a client-chosen device id could ever key on anyway.
const UPLOAD_BUCKET = { capacity: 30, refillRate: 1 / 3 };

// ─── DB row types ────────────────────────────────────────────────────────────

interface AlbumRow {
  id: number;
  couple_id: number;
  upload_token: string;
  slug: string | null;
  title: string | null;
  shots_per_guest: number | null;
  is_upload_enabled: number;
  allow_guest_viewing: number;
  reveal_at: number | null;
  event_ends_at: number | null;
  film_aesthetic: string;
  cover_image_url: string | null;
  guest_cap: number;
  stripe_payment_id: string | null;
  stripe_tier: string | null;
  paid_at: number | null;
  paid_amount_cents: number | null;
  prompts_enabled: number;
  welcome_message: string | null;
  created_at: number;
  updated_at: number;
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function safeAesthetic(raw: string | null): FilmAesthetic {
  return FILM_AESTHETICS.includes(raw as FilmAesthetic) ? (raw as FilmAesthetic) : "natural";
}

function guestNameKey(value: string | null): string | null {
  return value?.trim() ? value.trim().normalize("NFKC").toLocaleLowerCase("hu") : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LEN = 254;

function emailKey(value: string | null): string | null {
  return value?.trim() ? value.trim().toLowerCase() : null;
}

/** A guest's identity across sessions/devices, in descending precision: email
 *  beats name beats a bare device. Email became mandatory the first time a
 *  device is named (see `handleRegisterDevice`), so this resolves to the
 *  email tier for every guest who joined after that; the name/device tiers
 *  exist only so devices registered before email was required keep grouping
 *  the way they always did, with no backfill. `alias` is the table alias
 *  (including the trailing dot) used in the surrounding query, or "" when the
 *  query has none. */
function identityKeySql(alias: string): string {
  return `CASE
    WHEN ${alias}email_key IS NOT NULL THEN 'email:' || ${alias}email_key
    WHEN ${alias}guest_name_key IS NOT NULL THEN 'name:' || ${alias}guest_name_key
    ELSE 'device:' || ${alias}device_id
  END`;
}

function countPhotos(albumId: number): number {
  // Hidden (purged) uploads (#6) are excluded from every visible count.
  return (
    db
      .prepare("SELECT COUNT(*) AS c FROM photo_uploads WHERE album_id = ? AND hidden_at IS NULL")
      .get(albumId) as {
      c: number;
    }
  ).c;
}

function countParticipants(albumId: number): number {
  // This is a guest count, not a device/session count. Sessions sharing an
  // email or (failing that) a name are merged case-insensitively; anonymous
  // sessions remain separate because we have no stable identity with which to
  // merge them. Couple uploads never consume guest capacity.
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS c
           FROM (
             SELECT 1
               FROM film_devices
              WHERE album_id = ?
                AND removed_at IS NULL
                AND source = 'guest'
              GROUP BY ${identityKeySql("")}
           )`,
      )
      .get(albumId) as {
      c: number;
    }
  ).c;
}

/** Count uploads against the same identity model used by the participant list.
 * A guest's sessions are merged by email first, then by name; an anonymous
 * session can only be identified by its device id. Keeping the quota
 * calculation here prevents a guest from resetting the per-person limit by
 * opening the link in a second browser. Hidden uploads intentionally still
 * consume quota, matching the previous per-device behaviour. */
function countParticipantShots(
  albumId: number,
  deviceId: string,
  guestName: string | null,
  email: string | null,
): number {
  const normalizedEmail = email?.trim() || null;
  if (normalizedEmail) {
    return (
      db
        .prepare(
          `SELECT COUNT(*) AS c
             FROM photo_uploads pu
            WHERE pu.album_id = ? AND pu.source = 'guest'
              AND pu.device_id IN (
                SELECT device_id
                  FROM film_devices
                 WHERE album_id = ? AND removed_at IS NULL AND source = 'guest'
                   AND email_key = ?
              )`,
        )
        .get(albumId, albumId, emailKey(normalizedEmail)) as { c: number }
    ).c;
  }

  const normalizedName = guestName?.trim() || null;
  if (normalizedName) {
    return (
      db
        .prepare(
          `SELECT COUNT(*) AS c
             FROM photo_uploads pu
            WHERE pu.album_id = ? AND pu.source = 'guest'
              AND pu.device_id IN (
                SELECT device_id
                  FROM film_devices
                 WHERE album_id = ? AND removed_at IS NULL AND source = 'guest'
                   AND guest_name_key = ?
              )`,
        )
        .get(albumId, albumId, guestNameKey(normalizedName)) as { c: number }
    ).c;
  }

  return (
    db
      .prepare(
        `SELECT COUNT(*) AS c
           FROM photo_uploads
          WHERE album_id = ? AND device_id = ? AND source = 'guest'`,
      )
      .get(albumId, deviceId) as { c: number }
  ).c;
}

function generateToken(): string {
  return randomBytes(12).toString("hex");
}

/** The object key for one uploaded photo. The trailing random segment is the
 *  point: without it the key was `couples/<coupleId>/photos/<albumId>/<uploadId>`
 *  from three sequential integers, so anyone could walk `/uploads/couples/3/
 *  photos/5/1.jpg`, `2.jpg`, … and read a stranger's wedding album straight off
 *  the static handler.
 *
 *  That mattered more here than the guessable key usually does, because the
 *  album API around it is careful: the guest routes are gated on an unguessable
 *  `upload_token` and the photo list is REVEAL-LOCKED, so a couple can keep the
 *  guests' shots hidden until they choose. Walking the ids skipped both.
 *
 *  These stay public-by-URL rather than moving behind a gated route (the way
 *  the budget documents and the waitlist price list did), because a wedding
 *  album is meant to be opened by guests with no account, on a link, and 128
 *  bits in the path is what makes that link a credential instead of a guess.
 *  Existing rows keep their stored `file_path` and go on resolving; this only
 *  changes what NEW uploads are addressed by. */
function photoObjectKey(coupleId: number, albumId: number, uploadId: number, ext: string): string {
  return `couples/${coupleId}/photos/${albumId}/${uploadId}-${randomBytes(16).toString("hex")}.${ext}`;
}

// ─── mappers ─────────────────────────────────────────────────────────────────

function toAlbum(row: AlbumRow): PhotoAlbum {
  return {
    id: row.id,
    uploadToken: row.upload_token,
    slug: row.slug,
    title: row.title,
    shotsPerGuest: row.shots_per_guest,
    revealAt: row.reveal_at,
    eventEndsAt: row.event_ends_at,
    isUploadEnabled: row.is_upload_enabled === 1,
    allowGuestViewing: row.allow_guest_viewing === 1,
    filmAesthetic: safeAesthetic(row.film_aesthetic),
    coverImageUrl: row.cover_image_url,
    guestCap: row.guest_cap ?? FILM_TIER_CAPS.free,
    stripeTier: (row.stripe_tier as FilmStripeTier | null) ?? null,
    paidAt: row.paid_at,
    photoCount: countPhotos(row.id),
    participantCount: countParticipants(row.id),
    promptsEnabled: row.prompts_enabled === 1,
    welcomeMessage: row.welcome_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The guest-facing subset — shared by device registration, host preview, and
 *  the plain public lookup so the three can never drift on what a guest sees. */
function toPublicAlbum(row: AlbumWithCouple): PhotoAlbumPublic {
  return {
    displayName: row.display_name,
    weddingDate: row.wedding_date,
    slug: row.slug,
    title: row.title,
    shotsPerGuest: row.shots_per_guest,
    isUploadEnabled: row.is_upload_enabled === 1,
    eventEndsAt: row.event_ends_at,
    revealAt: row.reveal_at,
    filmAesthetic: safeAesthetic(row.film_aesthetic),
    coverImageUrl: row.cover_image_url,
    promptsEnabled: row.prompts_enabled === 1,
    welcomeMessage: row.welcome_message,
  };
}

// ─── pricing helpers ──────────────────────────────────────────────────────────

/** 5+ months old workspace with both partners in: the €7.90 unlock is on us. */
function isLoyalCouple(coupleId: number, coupleCreatedAt: number): boolean {
  const memberCount = (
    db.prepare("SELECT COUNT(*) AS c FROM couple_members WHERE couple_id = ?").get(coupleId) as {
      c: number;
    }
  ).c;
  return now() - coupleCreatedAt >= FIVE_MONTHS_MS && memberCount >= 2;
}

/** Which price ladder this user's film is on (shared/film_pricing.ts). */
function filmAudienceForUser(userId: number): FilmAudience {
  const row = db.prepare("SELECT camera_only FROM users WHERE id = ?").get(userId) as
    | { camera_only: number }
    | undefined;
  return row?.camera_only === 1 ? "standalone" : "couple";
}

/** Pricing for the current user's film: every tier above its cap, at full price
 *  and at what it costs now once earlier payments are credited. A loyal
 *  couple's free unlock is credited as if they had paid the €7.90. */
function checkFilmAccess(
  userId: number,
  couple: { id: number; created_at: number },
  album: AlbumRow | undefined,
): FilmAccessCheck {
  const audience = filmAudienceForUser(userId);
  const loyal = audience === "couple" && isLoyalCouple(couple.id, couple.created_at);
  const currentCap = album ? album.guest_cap : null;
  const paidCents =
    (album ? filmPaidCents(album) : 0) + (loyal ? FILM_TIER_PRICE_EUR_CENTS.paid : 0);
  const tiers = FILM_PRICE_TIERS.filter((t) => currentCap === null || t.cap > currentCap).map(
    (t) => ({
      cap: t.cap,
      priceCents: filmTierPriceCents(t, audience),
      chargeCents: filmUpgradeChargeCents(t, audience, paidCents),
    }),
  );
  return {
    free: loyal,
    reason: loyal ? "loyal_couple" : album?.paid_at ? "paid" : null,
    priceEurCents: tiers.find((t) => t.chargeCents > 0)?.chargeCents ?? 0,
    checkoutEnabled: paymentProductAvailable("film_checkout"),
    audience,
    currentCap,
    paidCents,
    tiers,
  };
}

/** The Checkout Session body for a film tier. Pure, so the amount, currency
 *  and metadata the webhook relies on are covered without contacting Stripe. */
export function filmCheckoutParams(input: {
  albumId: number;
  coupleId: number;
  cap: number;
  chargeCents: number;
  audience: FilmAudience;
  frontendBaseUrl: string;
}) {
  return {
    mode: "payment" as const,
    payment_method_types: ["card" as const],
    line_items: [
      {
        price_data: {
          currency: "eur",
          unit_amount: input.chargeCents,
          product_data: {
            name: `Weddly Camera · up to ${input.cap} guests`,
          },
        },
        quantity: 1,
      },
    ],
    metadata: {
      type: "film",
      album_id: String(input.albumId),
      couple_id: String(input.coupleId),
      cap: String(input.cap),
      audience: input.audience,
    },
    success_url: `${input.frontendBaseUrl}/app/media?film=activated`,
    cancel_url: `${input.frontendBaseUrl}/app/media?film=cancelled`,
  };
}

// ─── authenticated handlers ───────────────────────────────────────────────────

/** POST /api/photo-albums/checkout {cap} — Stripe Checkout (EUR) for a film
 *  tier. Charges the tier's price minus what the film has already been paid. */
async function handleFilmCheckout(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  requirePaymentLaunch("film_checkout");
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "Create the film first");

  const body = (await ctx.req.json().catch(() => ({}))) as { cap?: unknown };
  const access = checkFilmAccess(userId, couple, row);
  // An older client sends no cap: it means "the next tier that costs money".
  const requested =
    body.cap === undefined ? access.tiers.find((t) => t.chargeCents > 0)?.cap : body.cap;
  if (typeof requested !== "number" || !Number.isInteger(requested)) {
    throw new HttpError(400, "cap must be one of the film tiers", { code: "invalid_cap" });
  }
  const tier = filmTier(requested);
  if (!tier) throw new HttpError(400, "cap must be one of the film tiers", { code: "invalid_cap" });
  const option = access.tiers.find((t) => t.cap === tier.cap);
  if (!option) {
    throw new HttpError(409, "The film already holds this many guests", {
      code: "cap_already_covered",
    });
  }
  if (option.chargeCents <= 0) {
    throw new HttpError(409, "This tier is already covered, nothing to pay", {
      code: "nothing_to_pay",
    });
  }

  const session = await stripe().checkout.sessions.create(
    filmCheckoutParams({
      albumId: row.id,
      coupleId: couple.id,
      cap: tier.cap,
      chargeCents: option.chargeCents,
      audience: access.audience,
      frontendBaseUrl: CONFIG.frontendBaseUrl,
    }),
    // Scoped to the film, the tier and what is already paid, so a double click
    // reuses one session while a later upgrade gets a fresh one.
    { idempotencyKey: `film-checkout-${row.id}-${tier.cap}-${access.paidCents}` },
  );

  return json({ url: session.url });
}

/** GET /api/photo-albums/film-access — pricing for the current user's film. */
async function handleFilmAccess(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");
  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  return json({ access: checkFilmAccess(userId, couple, row) });
}

/** POST /api/photo-albums — create album (idempotent). */
async function handleCreateAlbum(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const existing = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (existing) {
    return json({ album: toAlbum(existing) });
  }

  const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;

  // Validate aesthetic.
  const aesthetic = body.film_aesthetic ?? "natural";
  if (typeof aesthetic !== "string" || !FILM_AESTHETICS.includes(aesthetic as FilmAesthetic))
    throw new HttpError(400, "Invalid film_aesthetic");

  // Validate event_ends_at.
  const eventEndsAt = body.event_ends_at ?? null;
  if (eventEndsAt !== null && (typeof eventEndsAt !== "number" || !Number.isFinite(eventEndsAt)))
    throw new HttpError(400, "event_ends_at must be a unix ms timestamp");

  // Validate reveal_at.
  const revealAt = body.reveal_at ?? null;
  if (revealAt !== null && (typeof revealAt !== "number" || !Number.isFinite(revealAt)))
    throw new HttpError(400, "reveal_at must be a unix ms timestamp");

  // Validate title.
  const title = body.title ?? null;
  if (title !== null && (typeof title !== "string" || title.length > 200))
    throw new HttpError(400, "title must be a string ≤ 200 chars");

  // Validate shots_per_guest.
  const spg = body.shots_per_guest ?? null;
  if (spg !== null && (!Number.isInteger(spg) || (spg as number) <= 0 || (spg as number) > 500))
    throw new HttpError(400, "shots_per_guest must be 1–500");

  // Validate cover_image_url.
  const coverUrl = body.cover_image_url ?? null;
  if (coverUrl !== null) {
    if (typeof coverUrl !== "string" || coverUrl.length > 2048)
      throw new HttpError(400, "cover_image_url invalid");
    try {
      const u = new URL(coverUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:")
        throw new HttpError(400, "cover_image_url must be http(s)");
    } catch {
      throw new HttpError(400, "cover_image_url must be a valid URL");
    }
  }

  // Loyal couples get the full 200-guest capacity. Everyone else starts on
  // the generous included tier and only sees Checkout when they approach it.
  // A camera-only account starts with nothing included: the film opens to
  // guests once its tier is paid. A loyal couple's €7.90 unlock is on us.
  const audience = filmAudienceForUser(userId);
  const guestCap =
    audience === "standalone"
      ? 0
      : isLoyalCouple(couple.id, couple.created_at)
        ? FILM_TIER_CAPS.paid
        : FILM_TIER_CAPS.free;

  // Derive reveal_at from wedding date if not supplied.
  let finalRevealAt = typeof revealAt === "number" ? revealAt : null;
  if (finalRevealAt === null && couple.wedding_date) {
    finalRevealAt = new Date(couple.wedding_date).getTime() + 24 * 60 * 60 * 1000;
  }

  const ts = now();
  const token = generateToken();
  const row = db
    .prepare(
      `INSERT INTO photo_albums
         (couple_id, upload_token, title, shots_per_guest, is_upload_enabled,
          allow_guest_viewing, reveal_at, event_ends_at, film_aesthetic,
          cover_image_url, guest_cap, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?)
       RETURNING *`,
    )
    .get(
      couple.id,
      token,
      title ?? null,
      (spg as number | null) ?? null,
      finalRevealAt,
      (eventEndsAt as number | null) ?? null,
      aesthetic,
      coverUrl ?? null,
      guestCap,
      ts,
      ts,
    ) as AlbumRow;

  return json({ album: toAlbum(row) }, { status: 201 });
}

/** GET /api/photo-albums/current */
async function handleGetCurrentAlbum(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;

  return json({ album: row ? toAlbum(row) : null });
}

/** PATCH /api/photo-albums/current */
async function handleUpdateAlbum(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "No album found");

  const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
  const updates: string[] = [];
  const params: import("bun:sqlite").SQLQueryBindings[] = [];

  if ("is_upload_enabled" in body) {
    if (typeof body.is_upload_enabled !== "boolean")
      throw new HttpError(400, "is_upload_enabled must be boolean");
    updates.push("is_upload_enabled = ?");
    params.push(body.is_upload_enabled ? 1 : 0);
  }
  if ("prompts_enabled" in body) {
    if (typeof body.prompts_enabled !== "boolean")
      throw new HttpError(400, "prompts_enabled must be boolean");
    updates.push("prompts_enabled = ?");
    params.push(body.prompts_enabled ? 1 : 0);
  }
  if ("welcome_message" in body) {
    const v = body.welcome_message;
    if (v !== null && (typeof v !== "string" || v.length > 1000))
      throw new HttpError(400, "welcome_message must be ≤ 1000 chars or null");
    const trimmed = typeof v === "string" ? v.trim() : "";
    updates.push("welcome_message = ?");
    params.push(trimmed === "" ? null : trimmed);
  }
  if ("shots_per_guest" in body) {
    const v = body.shots_per_guest;
    if (v !== null) {
      if (typeof v !== "number" || !Number.isInteger(v) || v <= 0 || v > 500)
        throw new HttpError(400, "shots_per_guest must be 1–500 or null");
    }
    updates.push("shots_per_guest = ?");
    params.push((v as number | null) ?? null);
  }
  if ("title" in body) {
    if (body.title !== null && (typeof body.title !== "string" || body.title.length > 200))
      throw new HttpError(400, "title must be ≤ 200 chars or null");
    updates.push("title = ?");
    params.push(typeof body.title === "string" ? body.title || null : null);
  }
  if ("film_aesthetic" in body) {
    if (!FILM_AESTHETICS.includes(body.film_aesthetic as FilmAesthetic))
      throw new HttpError(400, "Invalid film_aesthetic");
    updates.push("film_aesthetic = ?");
    params.push(body.film_aesthetic as string);
  }
  if ("reveal_at" in body) {
    const v = body.reveal_at;
    if (v !== null && (typeof v !== "number" || !Number.isFinite(v)))
      throw new HttpError(400, "reveal_at must be unix ms or null");
    updates.push("reveal_at = ?");
    params.push((v as number | null) ?? null);
  }
  if ("event_ends_at" in body) {
    const v = body.event_ends_at;
    if (v !== null && (typeof v !== "number" || !Number.isFinite(v)))
      throw new HttpError(400, "event_ends_at must be unix ms or null");
    updates.push("event_ends_at = ?");
    params.push((v as number | null) ?? null);
  }
  if ("cover_image_url" in body) {
    const v = body.cover_image_url;
    if (v !== null && (typeof v !== "string" || v.length > 2048))
      throw new HttpError(400, "cover_image_url invalid");
    updates.push("cover_image_url = ?");
    params.push((v as string | null) ?? null);
  }
  if ("slug" in body) {
    // Custom guest-link slug (#17). null clears it; never touches upload_token.
    const v = body.slug;
    if (v === null) {
      updates.push("slug = ?");
      params.push(null);
    } else {
      if (typeof v !== "string") throw new HttpError(400, "slug must be a string or null");
      const slug = validateFilmSlug(v);
      const taken = db
        .prepare("SELECT id FROM photo_albums WHERE slug = ? AND id <> ?")
        .get(slug, row.id) as { id: number } | undefined;
      if (taken) throw new HttpError(409, "That link is already taken", { code: "slug_taken" });
      updates.push("slug = ?");
      params.push(slug);
    }
  }

  if (updates.length === 0) throw new HttpError(400, "No fields to update");

  const ts = now();
  updates.push("updated_at = ?");
  params.push(ts, row.id);

  const updated = db
    .prepare(`UPDATE photo_albums SET ${updates.join(", ")} WHERE id = ? RETURNING *`)
    .get(...params) as AlbumRow;

  return json({ album: toAlbum(updated) });
}

/** POST /api/photo-albums/current/rotate-link — revoke every existing guest
 *  link (canonical token and custom slug) and issue a fresh canonical token.
 *  The explicit confirmation phrase makes an accidental/raw API call fail
 *  closed; the dashboard must pair this with a destructive confirmation that
 *  explains that printed QR codes need replacing. */
async function handleRotateGuestLink(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "No album found");

  const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.confirmation !== "ROTATE_GUEST_LINK") {
    throw new HttpError(400, "Explicit guest-link rotation confirmation required", {
      code: "rotation_confirmation_required",
    });
  }

  const updated = db
    .prepare(
      `UPDATE photo_albums
          SET upload_token = ?, slug = NULL, updated_at = ?
        WHERE id = ?
        RETURNING *`,
    )
    .get(generateToken(), now(), row.id) as AlbumRow;

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "film.guest_link.rotate",
    target_kind: "photo_album",
    target_id: row.id,
    // Tokens are credentials: record the revocation event, never either value.
    before: { hadCustomSlug: row.slug !== null },
    after: { customSlugCleared: true, printedQrMustBeReplaced: true },
  });

  return json({ album: toAlbum(updated), previousLinkInvalidated: true });
}

/** POST /api/photo-albums/current/email-guests — mail every contributing
 *  guest with an email on file that their own shots are ready to view.
 *  Idempotent per guest identity: re-running only reaches guests who joined
 *  or uploaded since the last round (`photos_emailed_at` gates it), so a
 *  couple can press it again later without re-mailing anyone twice. */
async function handleEmailGuestsPhotos(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "No album found");

  // Sending a link to a gallery that's still locked would greet the guest
  // with "come back later" instead of their own photos — wait for reveal.
  if (row.reveal_at !== null && now() < row.reveal_at) {
    throw new HttpError(400, "Photos have not been revealed yet", { code: "not_revealed" });
  }

  const photoCount = countPhotos(row.id);
  if (photoCount === 0) {
    return json({ sent: 0, alreadyEmailed: 0 });
  }

  const devicesWithPhotos = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT device_id AS deviceId
             FROM photo_uploads
            WHERE album_id = ? AND source = 'guest' AND hidden_at IS NULL`,
        )
        .all(row.id) as { deviceId: string }[]
    ).map((r) => r.deviceId),
  );

  const groups = db
    .prepare(
      `SELECT MAX(NULLIF(TRIM(guest_name), '')) AS guestName,
              MAX(NULLIF(TRIM(email), '')) AS email,
              MAX(photos_emailed_at) AS photosEmailedAt,
              GROUP_CONCAT(device_id) AS deviceIds
         FROM film_devices
        WHERE album_id = ? AND removed_at IS NULL AND source = 'guest' AND email_key IS NOT NULL
        GROUP BY ${identityKeySql("")}`,
    )
    .all(row.id) as Array<{
    guestName: string | null;
    email: string | null;
    photosEmailedAt: number | null;
    deviceIds: string;
  }>;

  const galleryUrl = `${CONFIG.frontendBaseUrl}/photos/${row.slug ?? row.upload_token}`;
  const ts = now();
  let sent = 0;
  let alreadyEmailed = 0;

  for (const group of groups) {
    if (!group.email) continue;
    if (group.photosEmailedAt !== null) {
      alreadyEmailed++;
      continue;
    }
    const deviceIds = group.deviceIds.split(",");
    if (!deviceIds.some((d) => devicesWithPhotos.has(d))) continue;

    void sendKind(
      "guest_photos_ready",
      {
        coupleDisplayName: couple.display_name,
        guestName: group.guestName ?? "",
        galleryUrl,
        photoCount,
      },
      {
        user: null,
        guest: { email: group.email, full_name: group.guestName ?? "" },
        couple_id: couple.id,
        submitterUserId: userId,
      },
    );
    const placeholders = deviceIds.map(() => "?").join(", ");
    db.prepare(
      `UPDATE film_devices SET photos_emailed_at = ?
        WHERE album_id = ? AND device_id IN (${placeholders})`,
    ).run(ts, row.id, ...deviceIds);
    sent++;
  }

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "film.guests.email_photos",
    target_kind: "photo_album",
    target_id: row.id,
    after: { sent, alreadyEmailed },
  });

  return json({ sent, alreadyEmailed });
}

/** GET /api/photo-albums/current/photos — host view, bypasses reveal lock. */
async function handleListPhotos(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "No album found");

  const uploads = db
    .prepare(
      `SELECT id, guest_name AS guestName, file_path AS fileUrl,
              mime_type AS mimeType, file_size AS fileSize,
              filter_applied AS filterApplied, uploaded_at AS uploadedAt,
              source
         FROM photo_uploads
        WHERE album_id = ? AND hidden_at IS NULL ORDER BY id DESC`,
    )
    .all(row.id);

  return json({ uploads, total: uploads.length });
}

/** DELETE /api/photo-albums/current/photos/:photoId — soft-remove one photo.
 *  Couple-only, same never-hard-delete pattern as `handleRemoveDevice`: sets
 *  `hidden_at` so the row (and the audit trail) survives, it just drops out of
 *  every `hidden_at IS NULL` read (host gallery, guest reveal, shot counts). */
async function handleDeletePhoto(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "No album found");

  const photoId = Number(ctx.params.photoId);
  if (!Number.isInteger(photoId) || photoId <= 0) throw new HttpError(400, "photoId required");

  const result = db
    .prepare(
      `UPDATE photo_uploads SET hidden_at = ?
        WHERE id = ? AND album_id = ? AND hidden_at IS NULL`,
    )
    .run(now(), photoId, row.id);
  if (result.changes === 0) throw new HttpError(404, "Photo not found");

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "film.photo.remove",
    target_kind: "photo_upload",
    target_id: photoId,
  });

  return json({ removed: true });
}

/** GET /api/photo-albums/current/devices — participant list for host dashboard. */
async function handleListDevices(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "No album found");

  const devices = (
    db
      .prepare(
        `SELECT MIN(fd.device_id) AS deviceId,
                MAX(NULLIF(TRIM(fd.guest_name), '')) AS guestName,
                MAX(NULLIF(TRIM(fd.email), '')) AS email,
                MAX(fd.marketing_opt_in) AS marketingOptIn,
                MIN(fd.joined_at) AS joinedAt,
                fd.removed_at AS removedAt,
                COUNT(pu.id) AS shotCount,
                COUNT(DISTINCT fd.device_id) AS sessionCount
           FROM film_devices fd
           LEFT JOIN photo_uploads pu
             ON pu.album_id = fd.album_id AND pu.device_id = fd.device_id
            AND pu.hidden_at IS NULL AND pu.source = 'guest'
          WHERE fd.album_id = ? AND fd.removed_at IS NULL AND fd.source = 'guest'
          GROUP BY ${identityKeySql("fd.")}
          ORDER BY MIN(fd.joined_at) ASC`,
      )
      .all(row.id) as (Omit<FilmDevice, "marketingOptIn"> & { marketingOptIn: 0 | 1 })[]
  ).map((d) => ({ ...d, marketingOptIn: d.marketingOptIn === 1 }));

  return json({ devices, total: devices.length });
}

/** DELETE /api/photo-albums/current/devices/:deviceId — soft-remove a participant.
 *  Never hard-deletes (data-loss ban). `?purgePhotos=true` also hides their shots. */
async function handleRemoveDevice(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "No album found");

  const deviceId = ctx.params.deviceId ?? "";
  if (!deviceId) throw new HttpError(400, "device_id required");

  const device = db
    .prepare(
      `SELECT guest_name AS guestName, email_key AS emailKey, source
         FROM film_devices
        WHERE album_id = ? AND device_id = ? AND removed_at IS NULL`,
    )
    .get(row.id, deviceId) as
    | { guestName: string | null; emailKey: string | null; source: string }
    | undefined;
  if (!device) throw new HttpError(404, "Participant not found");
  if (device.source !== "guest") throw new HttpError(404, "Participant not found");

  // The host list merges sessions sharing an identity into one guest (email
  // first, then name). Apply removal to the same group so a second
  // browser/session cannot remain active invisibly.
  const participantDevices = (
    device.emailKey
      ? db
          .prepare(
            `SELECT device_id AS deviceId
               FROM film_devices
              WHERE album_id = ? AND removed_at IS NULL AND source = 'guest'
                AND email_key = ?`,
          )
          .all(row.id, device.emailKey)
      : device.guestName?.trim()
        ? db
            .prepare(
              `SELECT device_id AS deviceId
                 FROM film_devices
                WHERE album_id = ? AND removed_at IS NULL AND source = 'guest'
                  AND guest_name_key = ?`,
            )
            .all(row.id, guestNameKey(device.guestName))
        : db
            .prepare(
              `SELECT device_id AS deviceId
                 FROM film_devices
                WHERE album_id = ? AND device_id = ? AND removed_at IS NULL AND source = 'guest'`,
            )
            .all(row.id, deviceId)
  ) as { deviceId: string }[];
  const participantDeviceIds = participantDevices.map((entry) => entry.deviceId);

  // purgePhotos accepted via query (?purgePhotos=true) or JSON body.
  let purgePhotos = ctx.url.searchParams.get("purgePhotos") === "true";
  if (!purgePhotos) {
    const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
    purgePhotos = body.purgePhotos === true;
  }

  const ts = now();
  const placeholders = participantDeviceIds.map(() => "?").join(", ");
  db.prepare(
    `UPDATE film_devices SET removed_at = ?
      WHERE album_id = ? AND device_id IN (${placeholders})`,
  ).run(ts, row.id, ...participantDeviceIds);
  let purgedCount = 0;
  if (purgePhotos) {
    purgedCount = db
      .prepare(
        `UPDATE photo_uploads SET hidden_at = ?
          WHERE album_id = ? AND device_id IN (${placeholders}) AND hidden_at IS NULL`,
      )
      .run(ts, row.id, ...participantDeviceIds).changes;
  }

  addAuditLog({
    actor_user_id: userId,
    couple_id: couple.id,
    action: "film.device.remove",
    target_kind: "film_device",
    target_id: row.id,
    after: { deviceId, participantDeviceIds, purgePhotos, purgedCount },
  });

  return json({ removed: true, purgedCount });
}

// ─── public handlers ──────────────────────────────────────────────────────────

interface AlbumWithCouple extends AlbumRow {
  display_name: string;
  wedding_date: string | null;
}

// Resolve a public path param as the upload token first, then fall back to the
// custom slug (#17). Token (hex) and slug namespaces never overlap, so OR is
// unambiguous; the canonical upload_token always keeps working.
function albumWithCoupleQuery(tokenOrSlug: string): AlbumWithCouple | undefined {
  return db
    .prepare(
      `SELECT pa.*, c.display_name, c.wedding_date
         FROM photo_albums pa
         JOIN couples c ON c.id = pa.couple_id
        WHERE pa.upload_token = ? OR pa.slug = ?`,
    )
    .get(tokenOrSlug, tokenOrSlug) as AlbumWithCouple | undefined;
}

/** A request carrying the preview marker must never mutate the live film.
 *  The UI already removes all camera/upload affordances in preview mode, but
 *  this guard makes that a server-side invariant as well: a stale client or an
 *  accidentally re-enabled control still cannot register a participant or
 *  persist a photo. */
function rejectPreviewMutation(ctx: Ctx): void {
  if (ctx.url.searchParams.get("preview") === "1") {
    throw new HttpError(403, "Host preview is read-only", { code: "preview_read_only" });
  }
}

/** POST /api/photo-albums/:token/devices — guest registers device before any upload. */
async function handleRegisterDevice(ctx: Ctx): Promise<Response> {
  rejectPreviewMutation(ctx);
  const token = ctx.params.token ?? "";
  rateLimit(ctx.clientIp ?? "unknown", "photo:register", { capacity: 10, refillRate: 0.1 });

  const row = albumWithCoupleQuery(token);
  if (!row) throw new HttpError(404, "Album not found");
  if (!row.is_upload_enabled) throw new HttpError(403, "Film is closed");

  const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
  const deviceId = body.device_id;
  if (typeof deviceId !== "string" || !deviceId.trim() || deviceId.length > 128)
    throw new HttpError(400, "device_id required (max 128 chars)");

  const guestName =
    typeof body.guest_name === "string" && body.guest_name.trim()
      ? body.guest_name.trim().slice(0, 200)
      : null;
  const normalizedGuestName = guestNameKey(guestName);

  // Email is a separate, optional field on the wire — "email" absent from the
  // body means "leave whatever is already stored alone" (the frontend resends
  // it once known, same idiom as a partial PATCH elsewhere in this codebase),
  // while an explicit null/empty string clears it.
  const emailProvided = "email" in body;
  let providedEmail: string | null = null;
  if (emailProvided && typeof body.email === "string" && body.email.trim()) {
    const raw = body.email.trim();
    if (raw.length > MAX_EMAIL_LEN)
      throw new HttpError(400, "Email is too long", { code: "invalid_email" });
    if (!EMAIL_RE.test(raw))
      throw new HttpError(400, "That doesn't look like an email address", {
        code: "invalid_email",
      });
    providedEmail = raw;
  } else if (emailProvided && body.email !== null && typeof body.email !== "string") {
    throw new HttpError(400, "email must be a string or null");
  }

  const marketingOptInProvided =
    typeof body.marketing_opt_in === "boolean" ? body.marketing_opt_in : null;

  // Enforce guest cap — only count new devices, not re-registrations.
  const existingDevice = db
    .prepare(
      `SELECT removed_at, guest_name AS guestName, email, email_key AS emailKey,
              marketing_opt_in AS marketingOptIn, marketing_opt_in_at AS marketingOptInAt, source
         FROM film_devices
        WHERE album_id = ? AND device_id = ?`,
    )
    .get(row.id, deviceId) as
    | {
        removed_at: number | null;
        guestName: string | null;
        email: string | null;
        emailKey: string | null;
        marketingOptIn: 0 | 1;
        marketingOptInAt: number | null;
        source: string;
      }
    | undefined;

  // A soft-removed device (#6) cannot rejoin the film.
  if (existingDevice && existingDevice.removed_at !== null)
    throw new HttpError(403, "This device was removed from the film", { code: "device_removed" });

  // A public registration must never claim a legacy session reserved for
  // couple uploads. Real clients use a random id, so a collision means the
  // caller should mint a fresh id instead of silently changing its source.
  if (existingDevice && existingDevice.source !== "guest") {
    throw new HttpError(409, "Device id unavailable", { code: "device_id_unavailable" });
  }

  // Email became mandatory the moment a guest is FIRST named — an existing
  // device that already carries a name was registered before this rule
  // existed and is grandfathered in, so returning guests never get relocked
  // out of a film they already joined.
  const isFirstNaming = guestName !== null && !existingDevice?.guestName?.trim();
  const finalEmail = emailProvided ? providedEmail : (existingDevice?.email ?? null);
  if (isFirstNaming && !finalEmail) {
    throw new HttpError(400, "Email required to join this film", { code: "email_required" });
  }
  const normalizedEmailKey = emailKey(finalEmail);

  // A guest's identity is resolved email first, then name, then bare device —
  // see identityKeySql. A device joining (or renaming into) a group that
  // already has other members doesn't grow the guest count; leaving a group
  // that still has others left doesn't shrink it either.
  type Identity = { tier: "email" | "name" | "device"; key: string };
  const newIdentity: Identity = normalizedEmailKey
    ? { tier: "email", key: normalizedEmailKey }
    : normalizedGuestName
      ? { tier: "name", key: normalizedGuestName }
      : { tier: "device", key: deviceId };

  const albumId = row.id;
  // Re-typed rather than read from the closure directly: control-flow
  // narrowing (the typeof guard above) doesn't reach into a nested function
  // declaration, so `deviceId` still reads as `unknown` from inside one.
  const registeringDeviceId: string = deviceId;
  function otherMembersOf(identity: Identity): number {
    if (identity.tier === "device") return 0;
    const column = identity.tier === "email" ? "email_key" : "guest_name_key";
    return (
      db
        .prepare(
          `SELECT COUNT(*) AS c
             FROM film_devices
            WHERE album_id = ? AND removed_at IS NULL AND source = 'guest'
              AND device_id <> ? AND ${column} = ?`,
        )
        .get(albumId, registeringDeviceId, identity.key) as { c: number }
    ).c;
  }

  const targetOtherCount = otherMembersOf(newIdentity);
  let participantDelta = targetOtherCount > 0 ? 0 : 1;
  if (existingDevice) {
    const oldEmailKey = existingDevice.emailKey;
    const oldNameKey = guestNameKey(existingDevice.guestName?.trim() || null);
    const oldIdentity: Identity = oldEmailKey
      ? { tier: "email", key: oldEmailKey }
      : oldNameKey
        ? { tier: "name", key: oldNameKey }
        : { tier: "device", key: deviceId };

    const sameParticipant =
      oldIdentity.tier === newIdentity.tier && oldIdentity.key === newIdentity.key;

    if (sameParticipant) {
      participantDelta = 0;
    } else {
      const oldGroupSize = oldIdentity.tier === "device" ? 1 : otherMembersOf(oldIdentity) + 1;
      participantDelta =
        targetOtherCount > 0 ? (oldGroupSize === 1 ? -1 : 0) : oldGroupSize > 1 ? 1 : 0;
    }
  }

  if (countParticipants(row.id) + participantDelta > row.guest_cap) {
    throw new HttpError(429, "Guest cap reached for this film", { code: "guest_cap_reached" });
  }

  const previousOptIn = existingDevice?.marketingOptIn === 1;
  const finalOptIn = marketingOptInProvided !== null ? marketingOptInProvided : previousOptIn;
  const optInJustGranted = finalOptIn && !previousOptIn;
  const marketingOptInAt = optInJustGranted ? now() : (existingDevice?.marketingOptInAt ?? null);

  // Upsert device row (update name/email/consent if the guest changes them).
  db.prepare(
    `INSERT INTO film_devices
       (album_id, device_id, guest_name, guest_name_key, email, email_key,
        marketing_opt_in, marketing_opt_in_at, joined_at, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'guest')
     ON CONFLICT(album_id, device_id) DO UPDATE SET
       guest_name = excluded.guest_name,
       guest_name_key = excluded.guest_name_key,
       email = excluded.email,
       email_key = excluded.email_key,
       marketing_opt_in = excluded.marketing_opt_in,
       marketing_opt_in_at = excluded.marketing_opt_in_at`,
  ).run(
    row.id,
    deviceId,
    guestName,
    normalizedGuestName,
    finalEmail,
    normalizedEmailKey,
    finalOptIn ? 1 : 0,
    marketingOptInAt,
    now(),
  );

  // Consent is only ever recorded on the moment it is freely given — never on
  // a passive reload that merely resends the same stored value.
  if (optInJustGranted) {
    recordConsent({
      subjectUserId: null,
      subjectKind: "guest",
      subjectRef: `photo_album:${row.id}:device:${deviceId}`,
      document: "guest_photo_marketing",
      version: GUEST_PHOTO_MARKETING_NOTICE_VERSION,
      ip: ctx.clientIp,
      userAgent: ctx.req.headers.get("user-agent"),
    });
  }

  const publicAlbum = toPublicAlbum(row);

  const shotCount = countParticipantShots(row.id, deviceId, guestName, finalEmail);

  return json({ album: publicAlbum, shotCount }, { status: 200 });
}

/** GET /api/photo-albums/:token/preview — owner-only, mutation-free metadata.
 *
 *  This deliberately does not register a device and it remains available when
 *  the live film is closed, so the couple can inspect the open guest journey
 *  without changing participant counts or reopening the real film. */
async function handleGetHostPreview(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const token = ctx.params.token ?? "";
  const row = albumWithCoupleQuery(token);
  // Do not reveal whether another workspace's token exists.
  if (!row || row.couple_id !== couple.id) throw new HttpError(404, "Album not found");

  const album = toPublicAlbum(row);

  return json({ album, shotCount: 0, readOnly: true });
}

/** GET /api/photo-albums/:token — album info (no reveal-locked photo list here). */
async function handleGetPublicAlbum(ctx: Ctx): Promise<Response> {
  rateLimit(ctx.clientIp ?? "unknown", "photo:lookup", { capacity: 30, refillRate: 1 });

  const token = ctx.params.token ?? "";
  const row = albumWithCoupleQuery(token);
  if (!row) throw new HttpError(404, "Album not found");

  const album = toPublicAlbum(row);

  return json({ album });
}

/** GET /api/photo-albums/:token/photos — reveal-locked for guests. */
async function handleGetPublicPhotos(ctx: Ctx): Promise<Response> {
  rateLimit(ctx.clientIp ?? "unknown", "photo:list", { capacity: 30, refillRate: 0.5 });

  const token = ctx.params.token ?? "";
  const row = db
    .prepare("SELECT id, reveal_at FROM photo_albums WHERE upload_token = ? OR slug = ?")
    .get(token, token) as { id: number; reveal_at: number | null } | undefined;

  if (!row) throw new HttpError(404, "Album not found");

  const ts = now();
  if (row.reveal_at !== null && ts < row.reveal_at) {
    const photoCount = countPhotos(row.id);
    return json({ locked: true, revealsAt: row.reveal_at, photoCount });
  }

  // Hidden (purged) uploads (#6) never surface at reveal.
  const uploads = db
    .prepare(
      `SELECT id, guest_name AS guestName, file_path AS fileUrl,
              mime_type AS mimeType, filter_applied AS filterApplied,
              uploaded_at AS uploadedAt, source
         FROM photo_uploads
        WHERE album_id = ? AND hidden_at IS NULL ORDER BY id ASC`,
    )
    .all(row.id);

  return json({ locked: false, uploads, total: uploads.length });
}

/**
 * GET /api/photo-albums/:token/qr — printable QR code.
 *
 * PNG by default: the couple saves this to their phone, drops it in Canva, or
 * hands it to a print shop, and every one of those chokes on an SVG (macOS
 * Preview cannot open one at all). `?format=svg` keeps the vector around for
 * anyone laying out a table card at press resolution.
 */
async function handleGetQr(ctx: Ctx): Promise<Response> {
  const token = ctx.params.token ?? "";
  const row = db
    .prepare("SELECT 1 AS ok FROM photo_albums WHERE upload_token = ? OR slug = ?")
    .get(token, token) as { ok: 1 } | undefined;
  if (!row) throw new HttpError(404, "Album not found");

  const url = `${CONFIG.frontendBaseUrl}/photos/${token}`;
  const wantsSvg = ctx.url.searchParams.get("format") === "svg";

  if (wantsSvg) {
    return new Response(await generateQrSvg(url), {
      headers: {
        "Content-Type": "image/svg+xml",
        "Content-Disposition": 'inline; filename="guest-qr.svg"',
        "Cache-Control": "public, max-age=86400",
      },
    });
  }

  const png = await generateQrPng(url);
  return new Response(new Uint8Array(png), {
    headers: {
      "Content-Type": "image/png",
      "Content-Disposition": 'inline; filename="guest-qr.png"',
      "Cache-Control": "public, max-age=86400",
    },
  });
}

/** A UUID in practice; the bound keeps the column (and the index) small. */
const CLIENT_SHOT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** POST /api/photo-albums/:token/photos — guest uploads a photo (multipart). */
async function handleGuestUpload(ctx: Ctx): Promise<Response> {
  rejectPreviewMutation(ctx);
  const token = ctx.params.token ?? "";

  const row = db
    .prepare(
      `SELECT pa.*, c.id AS couple_id_val
         FROM photo_albums pa
         JOIN couples c ON c.id = pa.couple_id
        WHERE pa.upload_token = ? OR pa.slug = ?`,
    )
    .get(token, token) as (AlbumRow & { couple_id_val: number }) | undefined;

  if (!row) throw new HttpError(404, "Album not found");
  if (!row.is_upload_enabled) throw new HttpError(403, "Film is closed");

  // Past the deadline the film is closed, and that is DERIVED, never stored.
  // This used to write is_upload_enabled = 0 on the first late upload, and
  // nothing ever set it back: a deadline moved later afterwards (the couple
  // editing it, or a postponed wedding shifting it) left the film shut with
  // its deadline still ahead. is_upload_enabled is the couple's own switch.
  if (row.event_ends_at !== null && now() >= row.event_ends_at) {
    throw new HttpError(403, "Shooting window has closed", { code: "film_deadline_passed" });
  }

  const form = await ctx.req.formData().catch(() => {
    throw new HttpError(400, "Multipart form-data required");
  });

  const deviceId = form.get("device_id");
  if (typeof deviceId !== "string" || !deviceId.trim() || deviceId.length > 128)
    throw new HttpError(400, "device_id required");

  rateLimit(`photo:upload:${deviceId}`, "photo:upload", UPLOAD_BUCKET);

  // Guest must have registered (cap is enforced at register time).
  const registered = db
    .prepare(
      `SELECT removed_at, guest_name AS guestName, email
         FROM film_devices
        WHERE album_id = ? AND device_id = ? AND source = 'guest'`,
    )
    .get(row.id, deviceId) as
    | { removed_at: number | null; guestName: string | null; email: string | null }
    | undefined;
  if (!registered) throw new HttpError(403, "Device not registered — call /devices first");
  // A soft-removed device (#6) can no longer upload.
  if (registered.removed_at !== null)
    throw new HttpError(403, "This device was removed from the film", { code: "device_removed" });

  // A resend of a shot this device already sent (the phone's outbox replays
  // anything it never heard back about) answers with the stored photo. It
  // comes BEFORE the shot limit: the frame was spent by the first attempt, and
  // a full roll must not refuse a shot it is already holding.
  const clientShotIdRaw = form.get("client_shot_id");
  let clientShotId: string | null = null;
  if (clientShotIdRaw !== null) {
    if (typeof clientShotIdRaw !== "string" || !CLIENT_SHOT_ID_RE.test(clientShotIdRaw))
      throw new HttpError(400, "client_shot_id must be 1-64 letters, digits, - or _");
    clientShotId = clientShotIdRaw;
  }
  const findPrior = () =>
    clientShotId === null
      ? null
      : ((db
          .prepare(
            `SELECT id, file_path AS filePath FROM photo_uploads
              WHERE album_id = ? AND device_id = ? AND client_shot_id = ?`,
          )
          .get(row.id, deviceId, clientShotId) as { id: number; filePath: string } | null) ?? null);
  const replayed = (prior: { id: number; filePath: string }) =>
    json(
      {
        upload: { id: prior.id, fileUrl: prior.filePath },
        shotCount: countParticipantShots(row.id, deviceId, registered.guestName, registered.email),
      },
      { status: 200 },
    );
  // A row with no file_path is a first attempt that died between the INSERT
  // and the storage write: its frame is counted but its bytes never landed, so
  // this attempt finishes it rather than answering with an empty URL.
  const prior = findPrior();
  if (prior?.filePath) return replayed(prior);

  // Shot limit check.
  if (row.shots_per_guest !== null && !prior) {
    const used = countParticipantShots(row.id, deviceId, registered.guestName, registered.email);
    if (used >= row.shots_per_guest)
      throw new HttpError(429, "Shot limit reached", { code: "shot_limit" });
  }

  const raw = form.get("file");
  if (!(raw instanceof File)) throw new HttpError(400, "`file` field required");
  if (raw.size > MAX_PHOTO_BYTES) throw new HttpError(413, "Image too large (max 8 MB)");

  const sniffed = await sniffUploadedImage(raw);
  if (!sniffed) {
    if (await isUploadedHeif(raw)) {
      throw new HttpError(415, "HEIC and HEIF need conversion before upload", {
        code: "heic_not_supported",
      });
    }
    throw new HttpError(400, "Only JPEG, PNG and WebP images accepted");
  }
  const ext = PHOTO_MIME_EXT[sniffed];

  const filterApplied = form.get("filter_applied");
  const filter =
    typeof filterApplied === "string" && FILM_AESTHETICS.includes(filterApplied as FilmAesthetic)
      ? filterApplied
      : row.film_aesthetic;

  // Attribution comes from the registered device, never from mutable multipart
  // input. Otherwise a caller could label a photo as another guest and split
  // identity between the participant list and the gallery.
  const guestName = registered.guestName?.trim() || null;

  const ts = now();
  // Insert first so the row id names the object (stable, collision-free), then
  // write the bytes once under the final key. The image bytes are already in
  // memory (`raw`), so no temp file is needed — the storage backend (disk or
  // R2) writes the final object directly.
  let uploadRow: { id: number };
  if (prior) {
    uploadRow = { id: prior.id };
  } else {
    try {
      uploadRow = db
        .prepare(
          `INSERT INTO photo_uploads
             (album_id, device_id, guest_name, file_path, mime_type, file_size,
              filter_applied, uploaded_at, source, client_shot_id)
           VALUES (?, ?, ?, '', ?, ?, ?, ?, 'guest', ?)
           RETURNING id`,
        )
        .get(row.id, deviceId, guestName, sniffed, raw.size, filter, ts, clientShotId) as {
        id: number;
      };
    } catch (err) {
      // Two tabs draining one outbox can race the same shot past findPrior.
      // The unique index lets exactly one INSERT win; the loser answers with
      // the winner's photo.
      const raced = findPrior();
      if (!raced) throw err;
      return replayed(raced);
    }
  }

  const key = photoObjectKey(row.couple_id, row.id, uploadRow.id, ext);
  const publicUrl = `/uploads/${key}`;
  await storage.write(key, raw);
  // mime + size too: finishing a half-written row stores THESE bytes.
  db.prepare(
    "UPDATE photo_uploads SET file_path = ?, mime_type = ?, file_size = ? WHERE id = ?",
  ).run(publicUrl, sniffed, raw.size, uploadRow.id);

  const shotCount = countParticipantShots(row.id, deviceId, guestName, registered.email);

  return json({ upload: { id: uploadRow.id, fileUrl: publicUrl }, shotCount }, { status: 201 });
}

/** POST /api/photo-albums/current/photos — couple uploads their own photo (multipart). */
async function handleCoupleUpload(ctx: Ctx): Promise<Response> {
  const userId = requireAuth(ctx);
  const couple = getCoupleForUser(userId);
  if (!couple) throw new HttpError(404, "No couple found");

  const row = db.prepare("SELECT * FROM photo_albums WHERE couple_id = ?").get(couple.id) as
    | AlbumRow
    | undefined;
  if (!row) throw new HttpError(404, "Create the film first");

  rateLimit(ctx.clientIp ?? "unknown", "photo:couple-upload", UPLOAD_BUCKET);

  const form = await ctx.req.formData().catch(() => {
    throw new HttpError(400, "Multipart form-data required");
  });

  const raw = form.get("file");
  if (!(raw instanceof File)) throw new HttpError(400, "`file` field required");
  if (raw.size > MAX_PHOTO_BYTES) throw new HttpError(413, "Image too large (max 8 MB)");

  const sniffed = await sniffUploadedImage(raw);
  if (!sniffed) throw new HttpError(400, "Only JPEG, PNG and WebP images accepted");
  const ext = PHOTO_MIME_EXT[sniffed];

  const filterApplied = form.get("filter_applied");
  const filter =
    typeof filterApplied === "string" && FILM_AESTHETICS.includes(filterApplied as FilmAesthetic)
      ? filterApplied
      : row.film_aesthetic;

  const ts = now();
  // Insert first to name the object by row id, then write the in-memory bytes
  // once under the final key (no temp file needed — see handleGuestUpload).
  const uploadRow = db
    .prepare(
      `INSERT INTO photo_uploads
         (album_id, device_id, guest_name, file_path, mime_type, file_size,
          filter_applied, uploaded_at, source)
       VALUES (?, ?, ?, '', ?, ?, ?, ?, 'couple')
       RETURNING id`,
    )
    .get(row.id, "couple", null, sniffed, raw.size, filter, ts) as { id: number };

  const key = photoObjectKey(row.couple_id, row.id, uploadRow.id, ext);
  const publicUrl = `/uploads/${key}`;
  await storage.write(key, raw);
  db.prepare("UPDATE photo_uploads SET file_path = ? WHERE id = ?").run(publicUrl, uploadRow.id);

  return json({ upload: { id: uploadRow.id, fileUrl: publicUrl } }, { status: 201 });
}

// ─── registration ─────────────────────────────────────────────────────────────

export function registerPhotoRoutes(router: Router): void {
  // Authenticated couple endpoints — order matters: static paths before :param.
  router.get("/api/photo-albums/film-access", handleFilmAccess, true);
  router.post("/api/photo-albums/checkout", handleFilmCheckout, true);
  router.post("/api/photo-albums", handleCreateAlbum, true);
  router.get("/api/photo-albums/current", handleGetCurrentAlbum, true);
  router.patch("/api/photo-albums/current", handleUpdateAlbum, true);
  router.post("/api/photo-albums/current/rotate-link", handleRotateGuestLink, true);
  router.post("/api/photo-albums/current/email-guests", handleEmailGuestsPhotos, true);
  router.post("/api/photo-albums/current/photos", handleCoupleUpload, true);
  router.get("/api/photo-albums/current/photos", handleListPhotos, true);
  router.delete("/api/photo-albums/current/photos/:photoId", handleDeletePhoto, true);
  router.get("/api/photo-albums/current/devices", handleListDevices, true);
  router.delete("/api/photo-albums/current/devices/:deviceId", handleRemoveDevice, true);
  router.get("/api/photo-albums/:token/preview", handleGetHostPreview, true);

  // Public endpoints.
  router.post("/api/photo-albums/:token/devices", handleRegisterDevice);
  router.get("/api/photo-albums/:token", handleGetPublicAlbum);
  router.get("/api/photo-albums/:token/photos", handleGetPublicPhotos);
  router.get("/api/photo-albums/:token/qr", handleGetQr);
  router.post("/api/photo-albums/:token/photos", handleGuestUpload);
}
