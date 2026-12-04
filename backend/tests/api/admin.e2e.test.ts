import "../setup";

import { describe, expect, test } from "bun:test";
import type {
  AdminActivityAnalytics,
  AdminGuestAnalytics,
  AdminHoneymoonAnalytics,
  AdminWeddingAnalytics,
} from "@shared/admin_analytics";
import type { AdminSidebarBadges } from "@shared/types";
import {
  req,
  wipeAll,
  registerAndVerify,
  bootstrapCouple,
  plaintextForStoredToken,
} from "../helpers";
import { db, now } from "../../src/db";
import { createVerificationToken } from "../../src/domain/community_suppliers";
import { autoInviteDueAt, runEmailSweep } from "../../src/domain/emails/worker";
import { purgeOneUser, runPurgeSweep } from "../../src/domain/purge";
import { adminSessionIssue } from "../../src/domain/users";
import { CONFIG } from "../../src/config";
import { totpCode } from "../../src/auth/totp";

const HOUR = 1000 * 60 * 60;

// ────────────────────────────────────────────────────────────────────────────
// Helpers — admin bootstrap + a few light shapes used across tests.
// ────────────────────────────────────────────────────────────────────────────

/** Register the ADMIN_EMAILS allowlist email, verify it, return the bearer.
 *  setup.ts sets ADMIN_EMAILS=admin@test.test, so this address is the one and
 *  only test admin. Wipes the DB up front so every caller starts clean. */
async function bootstrapAdmin(): Promise<string> {
  wipeAll();
  const reg = await registerAndVerify({
    email: "admin@test.test",
    password: "supersafe123",
    full_name: "Ádám Nagy",
  });
  return reg.data.token;
}

/** Variant that doesn't wipe — for tests that already wiped + bootstrapped
 *  a regular user and now need an admin alongside without resetting state. */
async function addAdmin(): Promise<string> {
  const reg = await registerAndVerify({
    email: "admin@test.test",
    password: "supersafe123",
    full_name: "Ádám Nagy",
  });
  return reg.data.token;
}

/** Insert a real but UNVERIFIED users row and return its id.
 *
 *  Register can't produce one anymore: it parks the signup in `pending_signups`
 *  and the users row is only minted, already verified, when the link is clicked.
 *  The unverified-account state still exists for legacy rows (vendor register,
 *  a resend that was never followed), which is what the admin resend-verify
 *  surface acts on, so build it directly. */
function insertUnverifiedUser(email: string, fullName: string): number {
  const ts = now();
  const row = db
    .prepare(
      `INSERT INTO users (email, password_hash, full_name, status, role, verified_email, password_set, created_at, updated_at)
       VALUES (?, ?, ?, 'active', 'owner', 0, 1, ?, ?) RETURNING id`,
    )
    .get(email, "argon2-placeholder", fullName, ts, ts) as { id: number };
  return row.id;
}

interface SubmitVendorTipResult {
  supplier: { id: string };
}

/** Insert one community-supplier row in `awaiting_review` and return its
 *  numeric id (the public DTO uses `c${id}` strings). Used by every admin
 *  supplier moderation test below. */
async function insertSupplierAwaitingReview(token: string): Promise<number> {
  const r = await req<SubmitVendorTipResult>(
    "POST",
    "/api/suppliers/community",
    {
      category: "venue",
      submitter_type: "user",
      name: "Crystal Hall",
      city: "Budapest",
      address: "Andrássy út 1.",
      website: "https://crystal-hall.test",
      contact_email: "hello@crystal-hall.test",
      blurb: "Stunning historic ballroom in the heart of the city.",
      price_band: 3,
    },
    { token },
  );
  expect(r.status).toBe(201);
  const numericId = Number(r.data.supplier.id.slice(1));
  createVerificationToken(numericId);
  const tokenRow = db
    .prepare(
      "SELECT token FROM community_supplier_verifications WHERE supplier_id = ? ORDER BY id DESC LIMIT 1",
    )
    .get(numericId) as { token: string };
  const verify = await req("POST", `/api/suppliers/community/verify/${tokenRow.token}`);
  expect(verify.status).toBe(200);
  return numericId;
}

// ────────────────────────────────────────────────────────────────────────────
// Category 1 — Admin gates (403 for non-admin, 401 for anon) on every route.
// ────────────────────────────────────────────────────────────────────────────

describe("admin gate — 403 for verified non-admin token on every /api/admin/* route", () => {
  // Inventory of every admin route exposed by the six modules under test.
  // Bundled into one test so the gate suite costs one wipe + one bootstrap
  // (instead of ~30) — keeps the SQLite WAL volume low on macOS test runs
  // where rapid wipes trigger SQLITE_IOERR_VNODE under load.
  const routes: Array<{
    method: string;
    path: string;
    body?: unknown;
  }> = [
    // admin_users.ts
    { method: "GET", path: "/api/admin/users" },
    { method: "GET", path: "/api/admin/couples" },
    { method: "GET", path: "/api/admin/sidebar-badges" },
    { method: "POST", path: "/api/admin/sidebar-badges/seen", body: { section: "users" } },
    { method: "POST", path: "/api/admin/users/1/resend-verify", body: {} },
    { method: "POST", path: "/api/admin/users/1/send-password-reset", body: {} },
    {
      method: "POST",
      path: "/api/admin/resend-verify-by-email",
      body: { email: "someone@weddly.test" },
    },
    { method: "DELETE", path: "/api/admin/users/1" },
    {
      method: "POST",
      path: "/api/admin/users/1/flag",
      body: { reason: "spam tipper" },
    },
    { method: "POST", path: "/api/admin/users/1/unflag", body: {} },
    { method: "POST", path: "/api/admin/users/1/beta", body: { beta: true } },
    { method: "POST", path: "/api/admin/couples/1/remind-invite-partner", body: {} },
    // admin_suppliers.ts
    { method: "GET", path: "/api/admin/suppliers" },
    { method: "GET", path: "/api/admin/suppliers/directory" },
    { method: "GET", path: "/api/admin/suppliers/1/reports" },
    { method: "POST", path: "/api/admin/suppliers/1/approve", body: {} },
    { method: "POST", path: "/api/admin/suppliers/1/enrich", body: {} },
    { method: "POST", path: "/api/admin/suppliers/1/hide", body: {} },
    { method: "POST", path: "/api/admin/suppliers/1/unhide", body: {} },
    { method: "POST", path: "/api/admin/suppliers/1/reports/dismiss", body: {} },
    { method: "PATCH", path: "/api/admin/suppliers/1/notes", body: { notes: "" } },
    { method: "DELETE", path: "/api/admin/suppliers/1" },
    // admin_analytics.ts
    { method: "GET", path: "/api/admin/analytics/money" },
    { method: "GET", path: "/api/admin/analytics/activity" },
    { method: "GET", path: "/api/admin/analytics/picks" },
    { method: "GET", path: "/api/admin/analytics/growth-funnel" },
    { method: "GET", path: "/api/admin/analytics/weddings" },
    { method: "GET", path: "/api/admin/analytics/honeymoon" },
    { method: "GET", path: "/api/admin/analytics/map-locate" },
    { method: "GET", path: "/api/admin/analytics/guests" },
    // vendor_waitlist.ts (admin half)
    { method: "GET", path: "/api/admin/vendor-waitlist" },
    {
      method: "POST",
      path: "/api/admin/vendor-waitlist/1/decide",
      body: { outcome: "accepted", subject: "x", body: "y", notes: "" },
    },
    { method: "POST", path: "/api/admin/vendor-waitlist/1/reopen", body: {} },
    // feedback.ts (admin half)
    { method: "GET", path: "/api/admin/feedback" },
    {
      method: "PATCH",
      path: "/api/admin/feedback/1/status",
      body: { status: "read" },
    },
    { method: "DELETE", path: "/api/admin/feedback/1" },
    // supplier_taxonomy.ts (admin half)
    {
      method: "POST",
      path: "/api/admin/supplier-groups",
      body: { slug: "x_test", label_hu: "X", label_en: "X" },
    },
    {
      method: "PATCH",
      path: "/api/admin/supplier-groups/1",
      body: { label_hu: "X" },
    },
    { method: "DELETE", path: "/api/admin/supplier-groups/1" },
    {
      method: "POST",
      path: "/api/admin/supplier-categories",
      body: { group_id: 1, slug: "y_test", label_hu: "Y", label_en: "Y" },
    },
    {
      method: "PATCH",
      path: "/api/admin/supplier-categories/1",
      body: { label_hu: "Y" },
    },
    { method: "DELETE", path: "/api/admin/supplier-categories/1" },
  ];

  test("every listed admin route returns 403 with a non-admin verified token", async () => {
    wipeAll();
    const { token } = await bootstrapCouple("notadmin@weddly.test");
    for (const r of routes) {
      const res = await req(r.method, r.path, r.body, { token });
      // Annotate the failure with the exact route so a regression points
      // at the handler that lost its requireAdmin() call.
      if (res.status !== 403) {
        throw new Error(
          `${r.method} ${r.path} expected 403, got ${res.status} (body=${JSON.stringify(
            res.data,
          )})`,
        );
      }
      expect(res.status).toBe(403);
    }
  });
});

describe("admin gate — 401 with no token on every /api/admin/* route", () => {
  const routes: Array<{ method: string; path: string; body?: unknown }> = [
    { method: "GET", path: "/api/admin/users" },
    { method: "GET", path: "/api/admin/couples" },
    { method: "GET", path: "/api/admin/sidebar-badges" },
    { method: "GET", path: "/api/admin/suppliers" },
    { method: "GET", path: "/api/admin/analytics/money" },
    { method: "GET", path: "/api/admin/analytics/activity" },
    { method: "GET", path: "/api/admin/analytics/picks" },
    { method: "GET", path: "/api/admin/analytics/growth-funnel" },
    { method: "GET", path: "/api/admin/analytics/weddings" },
    { method: "GET", path: "/api/admin/analytics/honeymoon" },
    { method: "GET", path: "/api/admin/analytics/map-locate" },
    { method: "GET", path: "/api/admin/analytics/guests" },
    { method: "GET", path: "/api/admin/vendor-waitlist" },
    { method: "GET", path: "/api/admin/feedback" },
    {
      method: "POST",
      path: "/api/admin/supplier-groups",
      body: { slug: "z_test", label_hu: "Z", label_en: "Z" },
    },
  ];
  test("every listed admin route returns 401 with no Authorization header", async () => {
    wipeAll();
    for (const r of routes) {
      const res = await req(r.method, r.path, r.body);
      if (res.status !== 401) {
        throw new Error(
          `${r.method} ${r.path} expected 401, got ${res.status} (body=${JSON.stringify(
            res.data,
          )})`,
        );
      }
      expect(res.status).toBe(401);
    }
  });
});

describe("admin gate — recent primary authentication", () => {
  const TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

  test("an aged admin session is refused until that exact session completes TOTP", async () => {
    const token = await bootstrapAdmin();
    const sessionId = token.slice(0, token.indexOf("."));
    db.prepare("UPDATE sessions SET authenticated_at = ? WHERE id = ?").run(
      now() - CONFIG.adminReauthTtlMs - 1,
      sessionId,
    );

    const stale = await req<{
      detail: { code: string; reason: string; max_age_seconds: number };
    }>("GET", "/api/admin/users", undefined, { token });
    expect(stale.status).toBe(403);
    expect(stale.data.detail).toEqual({
      code: "admin_reauth_required",
      reason: "stale",
      max_age_seconds: Math.floor(CONFIG.adminReauthTtlMs / 1000),
    });

    const stepUp = await req<{ ok: boolean; valid_until: number }>(
      "POST",
      "/api/auth/admin-step-up",
      { code: totpCode(TOTP_SECRET) },
      { token },
    );
    expect(stepUp.status).toBe(200);
    expect(stepUp.data.ok).toBe(true);
    const fresh = await req("GET", "/api/admin/users", undefined, { token });
    expect(fresh.status).toBe(200);
  });

  test("the code is asked only by the admin console, never on an ordinary app page", async () => {
    const token = await bootstrapAdmin();
    const sessionId = token.slice(0, token.indexOf("."));
    db.prepare("UPDATE sessions SET authenticated_at = ? WHERE id = ?").run(
      now() - CONFIG.adminReauthTtlMs - 1,
      sessionId,
    );
    const listing = db.prepare("SELECT id FROM listings LIMIT 1").get() as { id: string } | null;
    expect(listing).not.toBeNull();

    // A vendor page in the couple app answers normally (the couple's view).
    const detail = await req(
      "GET",
      `/api/suppliers/${encodeURIComponent(listing?.id ?? "")}`,
      undefined,
      { token },
    );
    expect(detail.status).toBe(200);

    // The console itself still wants the code.
    const adminPage = await req("GET", "/api/admin/users", undefined, { token });
    expect(adminPage.status).toBe(403);
  });

  test("production policy requires recent application MFA and rejects legacy/future proofs", () => {
    const at = now();
    expect(
      adminSessionIssue({ userId: 7, authenticatedAt: at, method: "password" }, 7, at, true),
    ).toBe("mfa_required");
    expect(
      adminSessionIssue({ userId: 7, authenticatedAt: at, method: "totp" }, 7, at, true),
    ).toBeNull();
    expect(adminSessionIssue({ userId: 7, authenticatedAt: null, method: null }, 7, at, true)).toBe(
      "stale",
    );
    expect(
      adminSessionIssue({ userId: 7, authenticatedAt: at + 61_000, method: "totp" }, 7, at, true),
    ).toBe("future_timestamp");
  });

  test("a TOTP code is one-use across all sessions and elevates no other device", async () => {
    const tokenA = await bootstrapAdmin();
    const loginB = await req<{ token: string }>("POST", "/api/auth/login", {
      email: "admin@test.test",
      password: "supersafe123",
    });
    const tokenB = loginB.data.token;
    const staleAt = now() - CONFIG.adminReauthTtlMs - 1;
    db.prepare(
      "UPDATE sessions SET authenticated_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)",
    ).run(staleAt, "admin@test.test");
    const code = totpCode(TOTP_SECRET);
    expect((await req("POST", "/api/auth/admin-step-up", { code }, { token: tokenA })).status).toBe(
      200,
    );
    expect((await req("GET", "/api/admin/users", undefined, { token: tokenA })).status).toBe(200);
    expect((await req("GET", "/api/admin/users", undefined, { token: tokenB })).status).toBe(403);
    const replay = await req<{ detail: { code: string } }>(
      "POST",
      "/api/auth/admin-step-up",
      { code },
      { token: tokenB },
    );
    expect(replay.status).toBe(403);
    expect(replay.data.detail.code).toBe("admin_mfa_invalid");
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Category 2 — Admin users module (list, badges, resend-verify, flag/unflag,
//                                    delete, auto-finalised deleting tombstones).
// ────────────────────────────────────────────────────────────────────────────

interface AdminUserRow {
  id: number;
  email: string;
  is_admin: boolean;
  verified_email: boolean;
  couple_id: number | null;
  account_type: "couple" | "vendor" | "planner";
  is_demo: boolean;
  last_seen_at: number | null;
  active_flag: { id: number; reason: string } | null;
  activity: {
    supplier_tip_count: number;
    supplier_tip_last_at: number | null;
    feedback_count: number;
    feedback_last_at: number | null;
    prior_flag_count: number;
  };
}

interface UsersListResp {
  users: AdminUserRow[];
}

describe("admin users — list, engagement, badges", () => {
  test("list returns engagement metrics + correctly flags admin row", async () => {
    const adminToken = await bootstrapAdmin();
    // Add a regular user so the list has more than one row.
    await bootstrapCouple("partner@weddly.test");
    const list = await req<UsersListResp>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    expect(list.status).toBe(200);
    expect(list.data.users.length).toBe(2);
    const adminRow = list.data.users.find((u) => u.email === "admin@test.test");
    expect(adminRow).toBeDefined();
    expect(adminRow?.is_admin).toBe(true);
    expect(adminRow?.verified_email).toBe(true);
    // Engagement shape present even when zero.
    expect(adminRow?.activity.supplier_tip_count).toBe(0);
    expect(adminRow?.activity.feedback_count).toBe(0);
    expect(adminRow?.activity.prior_flag_count).toBe(0);
    expect(adminRow?.active_flag).toBeNull();
    // Both rows should have last_seen_at stamped (admin from verify, partner
    // from the post-onboard token verify) — but the partner-side throttle may
    // skip; tolerate either by asserting the column is at least numeric-or-null.
    for (const u of list.data.users) {
      if (u.last_seen_at !== null) expect(typeof u.last_seen_at).toBe("number");
    }
  });

  test("list ordering: newest user first by created_at DESC", async () => {
    const adminToken = await bootstrapAdmin();
    // Add two more users so we have three; the most recently registered
    // should land at index 0.
    await bootstrapCouple("first@weddly.test");
    await bootstrapCouple("second@weddly.test");
    const list = await req<UsersListResp>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    expect(list.data.users[0]?.email).toBe("second@weddly.test");
  });

  test("real vendors + planners are excluded from the couples user list (they have their own FIÓKOK pages)", async () => {
    const adminToken = await bootstrapAdmin();
    // Three plain accounts, then flip two of them at the DB layer to mirror how
    // a real vendor signup (role='vendor') and planner provisioning
    // (user_type='planner') leave the row — both legitimately have no `couples`
    // workspace. A real vendor lives on FIÓKOK → Szolgáltatók, a real planner on
    // FIÓKOK → Szervezők, so NEITHER may also surface in this couples-oriented
    // Felhasználók list (that's the "why is this szolgáltató in Felhasználók?" bug).
    const couple = await bootstrapCouple("stuck-couple@weddly.test");
    const vendor = await bootstrapCouple("shop@weddly.test");
    const planner = await bootstrapCouple("wedplanner@weddly.test");
    // Null out couple_id so all three would otherwise land in the "no workspace"
    // bucket, then stamp the class-defining columns.
    db.prepare("UPDATE users SET couple_id = NULL WHERE email = ?").run("stuck-couple@weddly.test");
    db.prepare("UPDATE users SET couple_id = NULL, role = 'vendor' WHERE email = ?").run(
      "shop@weddly.test",
    );
    db.prepare("UPDATE users SET couple_id = NULL, user_type = 'planner' WHERE email = ?").run(
      "wedplanner@weddly.test",
    );
    void couple;
    void vendor;
    void planner;

    const list = await req<UsersListResp>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    const byEmail = (e: string) => list.data.users.find((u) => u.email === e);

    // The abandoned-onboarding couple stays — it's a real couple-track user with
    // no dedicated page of its own.
    const stuck = byEmail("stuck-couple@weddly.test");
    expect(stuck?.couple_id).toBeNull();
    expect(stuck?.account_type).toBe("couple");

    // The real vendor + real planner are gone from this list.
    expect(byEmail("shop@weddly.test")).toBeUndefined();
    expect(byEmail("wedplanner@weddly.test")).toBeUndefined();

    // Sanity: a default account (no vendor role / planner type) is a couple and stays.
    const adminRow = byEmail("admin@test.test");
    expect(adminRow?.account_type).toBe("couple");
  });

  test("supplier_tip_count rolls into the activity record", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("tipper@weddly.test");
    await insertSupplierAwaitingReview(token);
    const list = await req<UsersListResp>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    const tipper = list.data.users.find((u) => u.email === "tipper@weddly.test");
    expect(tipper?.activity.supplier_tip_count).toBe(1);
    expect(typeof tipper?.activity.supplier_tip_last_at).toBe("number");
  });

  test("sidebar badges reflect awaiting_review + new flags + new feedback", async () => {
    const adminToken = await bootstrapAdmin();
    // Watermark all sections to NOW so the existing admin row doesn't count.
    for (const section of ["suppliers", "users", "vendor_waitlist", "feedback"]) {
      await req("POST", "/api/admin/sidebar-badges/seen", { section }, { token: adminToken });
    }
    // Now create new rows in every category.
    const { token } = await bootstrapCouple("badger@weddly.test");
    await insertSupplierAwaitingReview(token);
    await req("POST", "/api/feedback", { message: "Nice product." });
    await req("POST", "/api/vendors/waitlist", {
      business_name: "Cake Co",
      email: "cake@example.com",
      category: "cake_dessert",
    });
    const badges = await req<{
      suppliers: number;
      users: number;
      vendor_waitlist: number;
      feedback: number;
    }>("GET", "/api/admin/sidebar-badges", undefined, { token: adminToken });
    expect(badges.status).toBe(200);
    expect(badges.data.suppliers).toBe(1);
    expect(badges.data.vendor_waitlist).toBe(1);
    expect(badges.data.feedback).toBe(1);
    // users badge includes the new signup itself.
    expect(badges.data.users).toBeGreaterThanOrEqual(1);
  });

  test("planners and vendors get their OWN index, and it isn't the users one", async () => {
    // Real planners and vendors are filtered out of the Felhasználók list, so
    // the `users` badge deliberately skips them — a badge that points at a page
    // where the new account never appears is worse than no badge. They light
    // their own rows instead.
    const adminToken = await bootstrapAdmin();
    for (const section of ["users", "planners", "vendors"]) {
      await req("POST", "/api/admin/sidebar-badges/seen", { section }, { token: adminToken });
    }
    // A millisecond past the watermark: the badge predicate is `created_at >
    // seen_at`, and the seen stamp above can land in the same millisecond as a
    // fixture inserted right after it.
    const ts = now() + 1_000;
    db.prepare(
      `INSERT INTO users (email, password_hash, full_name, status, role, user_type, verified_email, created_at, updated_at)
       VALUES ('fresh.planner@weddly.test', 'x', 'Fresh Planner', 'active', 'owner', 'planner', 1, ?, ?)`,
    ).run(ts, ts);
    const vendorUser = db
      .prepare(
        `INSERT INTO users (email, password_hash, full_name, status, role, verified_email, created_at, updated_at)
         VALUES ('fresh.vendor@weddly.test', 'x', 'Fresh Vendor', 'active', 'vendor', 1, ?, ?)`,
      )
      .run(ts, ts);
    db.prepare(
      `INSERT INTO vendor_accounts (owner_user_id, display_name, created_at, updated_at)
       VALUES (?, 'Fresh Vendor Co', ?, ?)`,
    ).run(Number(vendorUser.lastInsertRowid), ts, ts);

    const badges = await req<AdminSidebarBadges>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    expect(badges.status).toBe(200);
    expect(badges.data.planners).toBe(1);
    expect(badges.data.vendors).toBe(1);
    // Neither shows up on the couples-oriented Users badge.
    expect(badges.data.users).toBe(0);
  });

  test("opening Szervezők / Szolgáltatók clears only that index", async () => {
    const adminToken = await bootstrapAdmin();
    const ts = now();
    db.prepare(
      `INSERT INTO users (email, password_hash, full_name, status, role, user_type, verified_email, created_at, updated_at)
       VALUES ('seen.planner@weddly.test', 'x', 'P', 'active', 'owner', 'planner', 1, ?, ?)`,
    ).run(ts, ts);
    const vu = db
      .prepare(
        `INSERT INTO users (email, password_hash, full_name, status, role, verified_email, created_at, updated_at)
         VALUES ('seen.vendor@weddly.test', 'x', 'V', 'active', 'vendor', 1, ?, ?)`,
      )
      .run(ts, ts);
    db.prepare(
      `INSERT INTO vendor_accounts (owner_user_id, display_name, created_at, updated_at)
       VALUES (?, 'Seen Vendor Co', ?, ?)`,
    ).run(Number(vu.lastInsertRowid), ts, ts);

    const read = () =>
      req<AdminSidebarBadges>("GET", "/api/admin/sidebar-badges", undefined, {
        token: adminToken,
      });
    expect((await read()).data.planners).toBe(1);
    expect((await read()).data.vendors).toBe(1);

    await req(
      "POST",
      "/api/admin/sidebar-badges/seen",
      { section: "planners" },
      {
        token: adminToken,
      },
    );
    const after = await read();
    expect(after.data.planners).toBe(0);
    // The vendor index is untouched — the two rails are independent.
    expect(after.data.vendors).toBe(1);
  });

  test("a demo planner or vendor never lights an index", async () => {
    const adminToken = await bootstrapAdmin();
    for (const section of ["planners", "vendors"]) {
      await req("POST", "/api/admin/sidebar-badges/seen", { section }, { token: adminToken });
    }
    const ts = now() + 1_000;
    db.prepare(
      `INSERT INTO users (email, password_hash, full_name, status, role, user_type, verified_email, created_at, updated_at)
       VALUES ('demo-x@demo.weddly.local', 'x', 'D', 'active', 'owner', 'planner', 1, ?, ?)`,
    ).run(ts, ts);
    const dv = db
      .prepare(
        `INSERT INTO users (email, password_hash, full_name, status, role, verified_email, created_at, updated_at)
         VALUES ('demo-y@demo.weddly.local', 'x', 'D', 'active', 'vendor', 1, ?, ?)`,
      )
      .run(ts, ts);
    db.prepare(
      `INSERT INTO vendor_accounts (owner_user_id, display_name, created_at, updated_at)
       VALUES (?, 'Demo Vendor Co', ?, ?)`,
    ).run(Number(dv.lastInsertRowid), ts, ts);

    const badges = await req<AdminSidebarBadges>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    expect(badges.data.planners).toBe(0);
    expect(badges.data.vendors).toBe(0);
  });

  test("sidebar users badge ignores freshly generated demo accounts", async () => {
    const adminToken = await bootstrapAdmin();
    // Watermark the users section so existing rows don't count.
    await req(
      "POST",
      "/api/admin/sidebar-badges/seen",
      { section: "users" },
      { token: adminToken },
    );
    const before = await req<{ users: number }>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    // Spin up a demo workspace — this creates a throwaway user attached to an
    // is_demo couple, which must NOT light up the users badge.
    const demo = await req("POST", "/api/demo/start", {});
    expect(demo.status).toBe(201);
    const after = await req<{ users: number }>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    expect(after.data.users).toBe(before.data.users);
  });

  test("sidebar users badge ignores freshly generated demo vendor + planner accounts", async () => {
    const adminToken = await bootstrapAdmin();
    await req(
      "POST",
      "/api/admin/sidebar-badges/seen",
      { section: "users" },
      { token: adminToken },
    );
    const before = await req<{ users: number }>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    // Demo vendor + demo planner are workspace-less throwaway accounts
    // (demo-…@demo.weddly.local). Neither may light up the users badge — the
    // couple-join is_demo test misses them, so the email-suffix guard must.
    expect((await req("POST", "/api/demo/vendor/start", {})).status).toBe(201);
    expect((await req("POST", "/api/demo/planner/start", {})).status).toBe(201);
    const after = await req<{ users: number }>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    expect(after.data.users).toBe(before.data.users);
  });

  test("admin users list flags demo accounts via is_demo (vendor, planner, couple)", async () => {
    const adminToken = await bootstrapAdmin();
    await bootstrapCouple("real-signup@weddly.test");
    await req("POST", "/api/demo/vendor/start", {});
    await req("POST", "/api/demo/planner/start", {});
    await req("POST", "/api/demo/start", {});

    const list = await req<UsersListResp>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    const demoUsers = list.data.users.filter((u) => u.email.endsWith("@demo.weddly.local"));
    // Three demo kinds → at least three demo users, every one flagged is_demo.
    expect(demoUsers.length).toBeGreaterThanOrEqual(3);
    for (const u of demoUsers) expect(u.is_demo).toBe(true);
    // The demo vendor + demo planner are workspace-less, so account_type tells
    // the two apart in the list.
    expect(demoUsers.some((u) => u.account_type === "vendor" && u.couple_id === null)).toBe(true);
    expect(demoUsers.some((u) => u.account_type === "planner" && u.couple_id === null)).toBe(true);

    // Real signups (and the admin) are never flagged demo.
    const real = list.data.users.find((u) => u.email === "real-signup@weddly.test");
    expect(real?.is_demo).toBe(false);
    expect(list.data.users.find((u) => u.email === "admin@test.test")?.is_demo).toBe(false);
  });

  test("sidebar mark-seen clears the section it touches", async () => {
    const adminToken = await bootstrapAdmin();
    await req("POST", "/api/feedback", { message: "Hello world." });
    const before = await req<{ feedback: number }>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    expect(before.data.feedback).toBeGreaterThanOrEqual(1);
    const mark = await req<{ section: string; seen_at: number }>(
      "POST",
      "/api/admin/sidebar-badges/seen",
      { section: "feedback" },
      { token: adminToken },
    );
    expect(mark.status).toBe(200);
    expect(mark.data.section).toBe("feedback");
    expect(typeof mark.data.seen_at).toBe("number");
    const after = await req<{ feedback: number }>("GET", "/api/admin/sidebar-badges", undefined, {
      token: adminToken,
    });
    expect(after.data.feedback).toBe(0);
  });

  test("sidebar mark-seen rejects unknown section", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/sidebar-badges/seen",
      { section: "nope" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });
});

describe("admin users — resend-verify, delete, flag/unflag", () => {
  test("resend-verify on unverified user writes an email_log row + audit log", async () => {
    const adminToken = await bootstrapAdmin();
    // Register no longer mints a users row (it parks a pending signup until the
    // link is clicked), so the only unverified account left is the legacy kind:
    // a real row whose verify flag was never flipped. Insert one directly.
    const targetId = insertUnverifiedUser("unverif@weddly.test", "Unverified");

    const r = await req<{ ok: boolean; already_verified?: boolean }>(
      "POST",
      `/api/admin/users/${targetId}/resend-verify`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.ok).toBe(true);
    expect(r.data.already_verified).toBeUndefined();

    // An email_log row landed (status is "skipped_no_provider" because
    // RESEND_API_KEY is empty in the test harness — what matters is the
    // attempt was recorded).
    const log = db
      .prepare(
        "SELECT kind, to_email, status FROM email_log WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(targetId) as { kind: string; to_email: string; status: string } | undefined;
    expect(log).toBeDefined();
    expect(log?.kind).toBe("verify_resend");
    expect(log?.to_email).toBe("unverif@weddly.test");

    // Audit log entry recorded.
    const audit = db
      .prepare(
        "SELECT action, target_id FROM audit_log WHERE action = 'admin.user_resend_verify' AND target_id = ?",
      )
      .get(targetId) as { action: string; target_id: number } | undefined;
    expect(audit).toBeDefined();
  });

  test("resend-verify on already-verified user returns already_verified=true", async () => {
    const adminToken = await bootstrapAdmin();
    const { token: _t } = await bootstrapCouple("verified@weddly.test");
    void _t;
    const target = db
      .prepare("SELECT id FROM users WHERE email = ?")
      .get("verified@weddly.test") as { id: number };
    const r = await req<{ ok: boolean; already_verified?: boolean }>(
      "POST",
      `/api/admin/users/${target.id}/resend-verify`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.already_verified).toBe(true);
  });

  test("resend-verify on unknown user id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("POST", "/api/admin/users/99999/resend-verify", {}, { token: adminToken });
    expect(r.status).toBe(404);
  });

  test("resend-verify with bad id → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/users/notanumber/resend-verify",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("delete user — admin cannot delete themselves", async () => {
    const adminToken = await bootstrapAdmin();
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, {
      token: adminToken,
    });
    const r = await req("DELETE", `/api/admin/users/${me.data.user.id}`, undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(400);
  });

  test("delete user — orphan user is removed from the list", async () => {
    const adminToken = await bootstrapAdmin();
    const orphan = await registerAndVerify({
      email: "orphan@weddly.test",
      password: "supersafe123",
      full_name: "Orphan",
    });
    const r = await req("DELETE", `/api/admin/users/${orphan.data.user.id}`, undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(200);
    const list = await req<UsersListResp>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    expect(list.data.users.find((u) => u.email === "orphan@weddly.test")).toBeUndefined();
  });

  test("send-password-reset: mails a working one-time link, refuses repeats and Google-only", async () => {
    wipeAll();
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "pwreset-target@weddly.test",
      password: "supersafe123",
      full_name: "Anna Kovacs",
    });
    const targetId = reg.data.user.id;

    const sent = await req(
      "POST",
      `/api/admin/users/${targetId}/send-password-reset`,
      {},
      { token: adminToken },
    );
    expect(sent.status).toBe(200);
    const mail = db
      .prepare("SELECT from_email FROM email_log WHERE kind = 'password_reset' AND to_email = ?")
      .all("pwreset-target@weddly.test") as { from_email: string }[];
    expect(mail.length).toBe(1);
    // Admin-pressed, so it leaves from the support mailbox, not noreply.
    expect(mail[0]?.from_email).toBe(CONFIG.emailFromAdmin);

    // The emailed link works: the admin path mints the same kind of token the
    // public forgot route does.
    const row = db
      .prepare(
        "SELECT token FROM password_reset_tokens WHERE user_id = ? AND consumed_at IS NULL ORDER BY id DESC LIMIT 1",
      )
      .get(targetId) as { token: string };
    const redeem = await req("POST", "/api/auth/reset", {
      token: plaintextForStoredToken(row.token),
      password: "reset-by-admin-1",
    });
    expect(redeem.status).toBe(200);

    // A second press inside 5 minutes is the admin dedupe, not a second mail.
    const again = await req(
      "POST",
      `/api/admin/users/${targetId}/send-password-reset`,
      {},
      { token: adminToken },
    );
    expect(again.status).toBe(409);

    // Google-only: no password exists to reset, so nothing is reset — but
    // the account holder is mailed directly instead of hearing nothing.
    const other = await registerAndVerify({
      email: "pwreset-google@weddly.test",
      password: "supersafe123",
      full_name: "Bela Nagy",
    });
    db.prepare("UPDATE users SET password_set = 0 WHERE id = ?").run(other.data.user.id);
    const google = await req(
      "POST",
      `/api/admin/users/${other.data.user.id}/send-password-reset`,
      {},
      { token: adminToken },
    );
    expect(google.status).toBe(200);
    expect((google.data as { outcome: string }).outcome).toBe("google_only_notified");
    const googleMail = db
      .prepare(
        "SELECT from_email FROM email_log WHERE kind = 'google_only_notice' AND to_email = ?",
      )
      .all("pwreset-google@weddly.test") as { from_email: string }[];
    expect(googleMail.length).toBe(1);
    expect(googleMail[0]?.from_email).toBe(CONFIG.emailFromAdmin);
    // No reset token was minted — there's genuinely nothing to reset.
    const tokenRows = db
      .prepare("SELECT COUNT(*) AS n FROM password_reset_tokens WHERE user_id = ?")
      .get(other.data.user.id) as { n: number };
    expect(tokenRows.n).toBe(0);

    // A second press inside 5 minutes hits the same admin dedupe.
    const googleAgain = await req(
      "POST",
      `/api/admin/users/${other.data.user.id}/send-password-reset`,
      {},
      { token: adminToken },
    );
    expect(googleAgain.status).toBe(409);
  });

  test("resend-verify-by-email: pending signup branch, resends and dedupes", async () => {
    wipeAll();
    const adminToken = await bootstrapAdmin();

    // A registration that never clicked its verify link has no users row at
    // all (see domain/pending_signups.ts) — exactly the cohort the id-keyed
    // /resend-verify can't reach, because it needs a row to key on.
    const reg = await req("POST", "/api/auth/register", {
      email: "resend-pending@weddly.test",
      password: "supersafe123",
      full_name: "Pending Person",
    });
    expect(reg.status).toBe(202);
    expect(
      db.prepare("SELECT id FROM users WHERE email = ?").get("resend-pending@weddly.test"),
    ).toBeNull();

    const r1 = await req(
      "POST",
      "/api/admin/resend-verify-by-email",
      { email: "resend-pending@weddly.test" },
      { token: adminToken },
    );
    expect(r1.status).toBe(200);
    expect((r1.data as { outcome: string }).outcome).toBe("pending_resent");

    // Admin mail leaves from the support mailbox, like every other
    // admin-pressed send.
    const mail = db
      .prepare("SELECT from_email FROM email_log WHERE kind = 'verify_resend' AND to_email = ?")
      .all("resend-pending@weddly.test") as { from_email: string }[];
    expect(mail.length).toBe(1);
    expect(mail[0]?.from_email).toBe(CONFIG.emailFromAdmin);

    // A second press inside 5 minutes hits the admin dedupe, not a resend.
    const r1b = await req(
      "POST",
      "/api/admin/resend-verify-by-email",
      { email: "resend-pending@weddly.test" },
      { token: adminToken },
    );
    expect(r1b.status).toBe(409);
  });

  test("resend-verify-by-email: existing unverified user branch", async () => {
    wipeAll();
    const adminToken = await bootstrapAdmin();

    // A real users row that's unverified (vendor register, pre-split legacy
    // rows) — register itself can no longer produce one, so insert directly.
    const ts = now();
    const userId = Number(
      db
        .prepare(
          `INSERT INTO users (email, password_hash, full_name, status, role, verified_email, password_set, created_at, updated_at)
           VALUES (?, 'x', 'Unverified Row', 'active', 'owner', 0, 1, ?, ?)`,
        )
        .run("resend-unverified-row@weddly.test", ts, ts).lastInsertRowid,
    );

    const r = await req(
      "POST",
      "/api/admin/resend-verify-by-email",
      { email: "resend-unverified-row@weddly.test" },
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect((r.data as { outcome: string }).outcome).toBe("sent");

    const audit = db
      .prepare(
        "SELECT action FROM audit_log WHERE target_kind = 'user' AND target_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(userId) as { action: string } | undefined;
    expect(audit?.action).toBe("admin.user_resend_verify");
  });

  test("resend-verify-by-email: already-verified user and a miss", async () => {
    wipeAll();
    const adminToken = await bootstrapAdmin();

    await registerAndVerify({
      email: "resend-already-verified@weddly.test",
      password: "supersafe123",
      full_name: "Already Verified",
    });
    const r1 = await req(
      "POST",
      "/api/admin/resend-verify-by-email",
      { email: "resend-already-verified@weddly.test" },
      { token: adminToken },
    );
    expect(r1.status).toBe(200);
    expect((r1.data as { outcome: string }).outcome).toBe("already_verified");

    // No account, no pending signup at all.
    const r2 = await req(
      "POST",
      "/api/admin/resend-verify-by-email",
      { email: "resend-nobody@weddly.test" },
      { token: adminToken },
    );
    expect(r2.status).toBe(200);
    expect((r2.data as { outcome: string }).outcome).toBe("not_found");
  });

  test("resend-verify-by-email: non-admin gets 403, malformed email gets 400", async () => {
    wipeAll();
    const { token: coupleToken } = await bootstrapCouple("resend-nonadmin@weddly.test");
    const adminToken = await addAdmin();
    const forbidden = await req(
      "POST",
      "/api/admin/resend-verify-by-email",
      { email: "someone@weddly.test" },
      { token: coupleToken },
    );
    expect(forbidden.status).toBe(403);

    const bad = await req(
      "POST",
      "/api/admin/resend-verify-by-email",
      { email: "not-an-email" },
      { token: adminToken },
    );
    expect(bad.status).toBe(400);
  });

  test("delete user — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("DELETE", "/api/admin/users/99999", undefined, { token: adminToken });
    expect(r.status).toBe(404);
  });

  test("flag user — writes a user_flags row + emits an audit entry", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "naughty@weddly.test",
      password: "supersafe123",
      full_name: "Naughty",
    });
    const r = await req<{
      user: AdminUserRow | null;
      flag: { id: number; user_id: number; reason: string };
    }>(
      "POST",
      `/api/admin/users/${reg.data.user.id}/flag`,
      { reason: "Submitting spam suppliers." },
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.flag.user_id).toBe(reg.data.user.id);
    expect(r.data.user?.active_flag?.id).toBe(r.data.flag.id);
    const row = db
      .prepare("SELECT id, reason FROM user_flags WHERE user_id = ?")
      .get(reg.data.user.id) as { id: number; reason: string } | undefined;
    expect(row?.reason).toBe("Submitting spam suppliers.");
  });

  test("flag user — reason validation: missing", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "n2@weddly.test",
      password: "supersafe123",
      full_name: "Nóra Kiss",
    });
    const r = await req(
      "POST",
      `/api/admin/users/${reg.data.user.id}/flag`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("flag user — reason validation: too short", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "n3@weddly.test",
      password: "supersafe123",
      full_name: "Norbert Kiss",
    });
    const r = await req(
      "POST",
      `/api/admin/users/${reg.data.user.id}/flag`,
      { reason: "ab" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("flag user — can't flag self", async () => {
    const adminToken = await bootstrapAdmin();
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, {
      token: adminToken,
    });
    const r = await req(
      "POST",
      `/api/admin/users/${me.data.user.id}/flag`,
      { reason: "self flag" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("flag user — stacking refused with 409", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "stacky@weddly.test",
      password: "supersafe123",
      full_name: "Stacky",
    });
    const first = await req(
      "POST",
      `/api/admin/users/${reg.data.user.id}/flag`,
      { reason: "first flag" },
      { token: adminToken },
    );
    expect(first.status).toBe(200);
    const second = await req(
      "POST",
      `/api/admin/users/${reg.data.user.id}/flag`,
      { reason: "another reason" },
      { token: adminToken },
    );
    expect(second.status).toBe(409);
  });

  test("flag user — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/users/99999/flag",
      { reason: "ghost" },
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("unflag user — clears the active flag and returns cleared=true", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "clearme@weddly.test",
      password: "supersafe123",
      full_name: "Clear",
    });
    await req(
      "POST",
      `/api/admin/users/${reg.data.user.id}/flag`,
      { reason: "first flag" },
      { token: adminToken },
    );
    const r = await req<{ cleared: boolean; user: AdminUserRow | null }>(
      "POST",
      `/api/admin/users/${reg.data.user.id}/unflag`,
      { note: "user explained themselves" },
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.cleared).toBe(true);
    expect(r.data.user?.active_flag).toBeNull();
    // Re-flag is allowed now that the active flag was cleared.
    const refl = await req(
      "POST",
      `/api/admin/users/${reg.data.user.id}/flag`,
      { reason: "they did it again" },
      { token: adminToken },
    );
    expect(refl.status).toBe(200);
    // prior_flag_count picks up the resolved flag.
    const list = await req<UsersListResp>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    const row = list.data.users.find((u) => u.email === "clearme@weddly.test");
    expect(row?.activity.prior_flag_count).toBe(1);
  });

  test("unflag user — idempotent: returns cleared=false when nothing to clear", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "noflag@weddly.test",
      password: "supersafe123",
      full_name: "NoFlag",
    });
    const r = await req<{ cleared: boolean }>(
      "POST",
      `/api/admin/users/${reg.data.user.id}/unflag`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.cleared).toBe(false);
  });

  test("deleting tombstones are finalised automatically by the purge sweep, not a button", async () => {
    const adminToken = await bootstrapAdmin();
    const { coupleId } = await bootstrapCouple("victim@weddly.test");
    const owner = db.prepare("SELECT id FROM users WHERE email = 'victim@weddly.test'").get() as {
      id: number;
    };
    // Admin deletes the owner → couple flips to status='deleting' and the
    // current purge stamps purged_at, so it's already fully finalised.
    await req("DELETE", `/api/admin/users/${owner.id}`, undefined, { token: adminToken });
    const before = db
      .prepare("SELECT status, purged_at FROM couples WHERE id = ?")
      .get(coupleId) as { status: string; purged_at: number | null };
    expect(before.status).toBe("deleting");
    expect(before.purged_at).not.toBeNull();

    // Simulate a LEGACY tombstone: a row scrubbed by an older purge pass that
    // predates the purged_at column. The hourly sweep must finalise it once.
    db.prepare("UPDATE couples SET purged_at = NULL WHERE id = ?").run(coupleId);
    const first = runPurgeSweep();
    expect(first.residue_finalised).toBe(1);

    // It's now stamped, so a second sweep is a no-op — bounded, never re-hammered.
    const stamped = db.prepare("SELECT purged_at FROM couples WHERE id = ?").get(coupleId) as {
      purged_at: number | null;
    };
    expect(stamped.purged_at).not.toBeNull();
    expect(runPurgeSweep().residue_finalised).toBe(0);
  });
});

describe("admin users — beta-tester marker", () => {
  interface BetaResp {
    user: (AdminUserRow & { is_beta_tester: boolean }) | null;
  }
  interface CouplesListResp {
    couples: { id: number; is_demo: boolean; is_beta_tester: boolean }[];
  }

  test("mark + unmark flips the user flag and is audit-logged", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("tester@weddly.test");
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, { token });
    const userId = me.data.user.id;

    const set = await req<BetaResp>(
      "POST",
      `/api/admin/users/${userId}/beta`,
      { beta: true },
      { token: adminToken },
    );
    expect(set.status).toBe(200);
    expect(set.data.user?.is_beta_tester).toBe(true);
    expect(
      (
        db.prepare("SELECT is_beta_tester FROM users WHERE id = ?").get(userId) as {
          is_beta_tester: number;
        }
      ).is_beta_tester,
    ).toBe(1);
    const audit = db
      .prepare(
        "SELECT action FROM audit_log WHERE action = 'admin.user_beta_set' AND target_id = ?",
      )
      .get(userId) as { action: string } | undefined;
    expect(audit?.action).toBe("admin.user_beta_set");

    const unset = await req<BetaResp>(
      "POST",
      `/api/admin/users/${userId}/beta`,
      { beta: false },
      { token: adminToken },
    );
    expect(unset.status).toBe(200);
    expect(unset.data.user?.is_beta_tester).toBe(false);
  });

  test("marking beta grants the founding gift; unmarking revokes it", async () => {
    const adminToken = await bootstrapAdmin();
    const { token, coupleId } = await bootstrapCouple("betagift@weddly.test");
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, { token });
    const userId = me.data.user.id;

    const readBilling = () =>
      db
        .prepare("SELECT subscription_status, is_founding_member FROM couples WHERE id = ?")
        .get(coupleId) as { subscription_status: string; is_founding_member: number };

    // Mark as beta → workspace receives the free-access founding gift.
    const set = await req(
      "POST",
      `/api/admin/users/${userId}/beta`,
      { beta: true },
      { token: adminToken },
    );
    expect(set.status).toBe(200);
    const granted = readBilling();
    expect(granted.subscription_status).toBe("founding");
    expect(Boolean(granted.is_founding_member)).toBe(false);

    // Audit log records the billing effect.
    const grantAudit = db
      .prepare(
        "SELECT after_json FROM audit_log WHERE action = 'admin.user_beta_set' AND target_id = ? ORDER BY id DESC",
      )
      .get(userId) as { after_json: string } | undefined;
    expect(grantAudit?.after_json).toContain('"billing_gift":"granted"');

    // Unmark → comped gift is revoked, plan back to none.
    const unset = await req(
      "POST",
      `/api/admin/users/${userId}/beta`,
      { beta: false },
      { token: adminToken },
    );
    expect(unset.status).toBe(200);
    const revoked = readBilling();
    expect(revoked.subscription_status).toBe("none");
  });

  test("marking beta does NOT downgrade an active paying couple", async () => {
    const adminToken = await bootstrapAdmin();
    const { token, coupleId } = await bootstrapCouple("betaactive@weddly.test");
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, { token });
    const userId = me.data.user.id;

    db.prepare("UPDATE couples SET subscription_status = 'active' WHERE id = ?").run(coupleId);

    const set = await req(
      "POST",
      `/api/admin/users/${userId}/beta`,
      { beta: true },
      { token: adminToken },
    );
    expect(set.status).toBe(200);
    const row = db
      .prepare("SELECT subscription_status FROM couples WHERE id = ?")
      .get(coupleId) as { subscription_status: string };
    expect(row.subscription_status).toBe("active");
  });

  test("workspace inherits beta status from a tagged member", async () => {
    const adminToken = await bootstrapAdmin();
    const { token, coupleId } = await bootstrapCouple("betacouple@weddly.test");
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, { token });

    await req(
      "POST",
      `/api/admin/users/${me.data.user.id}/beta`,
      { beta: true },
      {
        token: adminToken,
      },
    );

    const couples = await req<CouplesListResp>("GET", "/api/admin/couples", undefined, {
      token: adminToken,
    });
    const row = couples.data.couples.find((c) => c.id === coupleId);
    expect(row?.is_beta_tester).toBe(true);
  });

  test("non-boolean `beta` body → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("t2@weddly.test");
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, { token });
    const r = await req(
      "POST",
      `/api/admin/users/${me.data.user.id}/beta`,
      { beta: "yes" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("unknown user id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/users/99999/beta",
      { beta: true },
      {
        token: adminToken,
      },
    );
    expect(r.status).toBe(404);
  });
});

// Regression: a multi-workspace owner used to make their OTHER couples render
// memberless / email-less in the admin list, because membership was read from
// `users.couple_id` (the active-workspace pointer) instead of `couple_members`.
describe("admin couples — multi-workspace member resolution", () => {
  interface CouplesWithPartners {
    couples: {
      id: number;
      partners: { id: number; full_name: string; email: string }[];
      last_seen_at: number | null;
    }[];
  }

  test("the owner's non-active workspace still shows their email", async () => {
    const adminToken = await bootstrapAdmin();
    // Couple A is the owner's first (active) workspace.
    const { token, coupleId: coupleA } = await bootstrapCouple("multiws-owner@weddly.test");

    // Creating a second workspace auto-switches users.couple_id to couple B,
    // leaving A with no user whose active pointer references it.
    const second = await req<{ couple: { id: number } }>(
      "POST",
      "/api/couples",
      { event_name: "Polgári szertartás" },
      { token },
    );
    expect(second.status).toBe(201);
    const coupleB = second.data.couple.id;
    expect(coupleB).not.toBe(coupleA);

    const list = await req<CouplesWithPartners>("GET", "/api/admin/couples", undefined, {
      token: adminToken,
    });
    const rowA = list.data.couples.find((c) => c.id === coupleA);
    const rowB = list.data.couples.find((c) => c.id === coupleB);

    // BOTH workspaces resolve the owner through couple_members — neither is
    // memberless, and both surface the real email.
    expect(rowA?.partners.map((p) => p.email)).toContain("multiws-owner@weddly.test");
    expect(rowB?.partners.map((p) => p.email)).toContain("multiws-owner@weddly.test");
  });

  test("couple partners retain their email when the users endpoint filters their account type", async () => {
    const adminToken = await bootstrapAdmin();
    const { token, coupleId } = await bootstrapCouple("converted-owner@weddly.test");
    const me = await req<{ user: { id: number } }>("GET", "/api/auth/me", undefined, { token });

    // Real vendor/planner accounts intentionally live on dedicated admin
    // pages and are therefore omitted from /api/admin/users. Their historical
    // couple workspace must still get identity from /api/admin/couples.
    db.prepare("UPDATE users SET role = 'vendor' WHERE id = ?").run(me.data.user.id);

    const users = await req<{ users: { id: number }[] }>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    expect(users.data.users.some((u) => u.id === me.data.user.id)).toBe(false);

    const couples = await req<CouplesWithPartners>("GET", "/api/admin/couples", undefined, {
      token: adminToken,
    });
    const row = couples.data.couples.find((c) => c.id === coupleId);
    expect(row?.partners).toContainEqual(
      expect.objectContaining({ id: me.data.user.id, email: "converted-owner@weddly.test" }),
    );
  });
});

// A paused workspace is on a 30-day delete countdown, and the exit dialog asks
// the couple why. That answer is the only churn signal we ever collect, so it
// has to reach the admin list — "Paused" on its own says nothing actionable.
describe("admin couples — pause reason", () => {
  interface CouplesWithPause {
    couples: {
      id: number;
      status: string;
      pause: {
        reason: string | null;
        requested_by_name: string | null;
        requested_at: number;
        scheduled_delete_at: number;
      } | null;
    }[];
  }

  async function pauseRowFor(adminToken: string, coupleId: number) {
    const list = await req<CouplesWithPause>("GET", "/api/admin/couples", undefined, {
      token: adminToken,
    });
    expect(list.status).toBe(200);
    return list.data.couples.find((c) => c.id === coupleId);
  }

  test("the reason, who paused, and the delete deadline all reach the admin list", async () => {
    const adminToken = await bootstrapAdmin();
    const { token, coupleId } = await bootstrapCouple("paused-reason@weddly.test");

    const paused = await req(
      "POST",
      "/api/couples/pause",
      { reason: "Wedding postponed or called off (moved to 2027)" },
      { token },
    );
    expect(paused.status).toBe(201);

    const row = await pauseRowFor(adminToken, coupleId);
    expect(row?.status).toBe("paused");
    expect(row?.pause?.reason).toBe("Wedding postponed or called off (moved to 2027)");
    expect(row?.pause?.requested_by_name).toBe("Owner");
    // 30-day window, same constant the pause route stamps.
    const days = (row!.pause!.scheduled_delete_at - row!.pause!.requested_at) / (24 * 3600 * 1000);
    expect(Math.round(days)).toBe(30);
  });

  test("a pause with no reason still reports the countdown, with a null reason", async () => {
    const adminToken = await bootstrapAdmin();
    const { token, coupleId } = await bootstrapCouple("paused-noreason@weddly.test");
    await req("POST", "/api/couples/pause", { reason: "   " }, { token });

    const row = await pauseRowFor(adminToken, coupleId);
    // Not null: the workspace IS on the countdown, the admin just gets no
    // answer to render. Null here would hide the deadline too.
    expect(row?.pause).not.toBeNull();
    expect(row?.pause?.reason).toBeNull();
    expect(row?.pause?.scheduled_delete_at).toBeGreaterThan(Date.now());
  });

  test("cancelling the pause clears it — an active workspace carries no reason", async () => {
    const adminToken = await bootstrapAdmin();
    const { token, coupleId } = await bootstrapCouple("paused-cancel@weddly.test");
    await req("POST", "/api/couples/pause", { reason: "Just taking a break" }, { token });
    const cancel = await req("POST", "/api/couples/pause/cancel", {}, { token });
    expect(cancel.status).toBe(200);

    const row = await pauseRowFor(adminToken, coupleId);
    expect(row?.status).toBe("active");
    expect(row?.pause).toBeNull();
  });
});

describe("admin couples — remind-invite-partner nudge", () => {
  test("solo couple → email_log row + audit log + 200", async () => {
    const adminToken = await bootstrapAdmin();
    const { coupleId } = await bootstrapCouple("solo@weddly.test");
    const target = db.prepare("SELECT id FROM users WHERE email = ?").get("solo@weddly.test") as {
      id: number;
    };

    const r = await req<{ ok: boolean }>(
      "POST",
      `/api/admin/couples/${coupleId}/remind-invite-partner`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.ok).toBe(true);

    const log = db
      .prepare("SELECT kind, to_email FROM email_log WHERE user_id = ? ORDER BY id DESC LIMIT 1")
      .get(target.id) as { kind: string; to_email: string } | undefined;
    expect(log).toBeDefined();
    expect(log?.kind).toBe("partner_invite_reminder");
    expect(log?.to_email).toBe("solo@weddly.test");

    const audit = db
      .prepare(
        "SELECT action, target_id FROM audit_log WHERE action = 'admin.remind_invite_partner' AND target_id = ?",
      )
      .get(target.id) as { action: string; target_id: number } | undefined;
    expect(audit).toBeDefined();
  });

  test("unknown couple id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/couples/99999/remind-invite-partner",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("second send for the same couple → 409 already_reminded", async () => {
    const adminToken = await bootstrapAdmin();
    const { coupleId } = await bootstrapCouple("once@weddly.test");
    const first = await req(
      "POST",
      `/api/admin/couples/${coupleId}/remind-invite-partner`,
      {},
      { token: adminToken },
    );
    expect(first.status).toBe(200);
    const second = await req<{ detail?: { code?: string } }>(
      "POST",
      `/api/admin/couples/${coupleId}/remind-invite-partner`,
      {},
      { token: adminToken },
    );
    expect(second.status).toBe(409);
    expect(second.data.detail?.code).toBe("already_reminded");

    const row = db
      .prepare("SELECT invite_partner_reminded_at AS t FROM couples WHERE id = ?")
      .get(coupleId) as { t: number | null };
    expect(typeof row.t).toBe("number");
  });

  test("couple with two partners → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const { coupleId } = await bootstrapCouple("owner@weddly.test");
    // Forge a partner_b by attaching a second registered user to the row.
    const partnerB = await registerAndVerify({
      email: "partner@weddly.test",
      password: "supersafe123",
      full_name: "Petra Nagy",
    });
    db.prepare("UPDATE couples SET partner_b_id = ? WHERE id = ?").run(
      partnerB.data.user.id,
      coupleId,
    );
    db.prepare("UPDATE users SET couple_id = ? WHERE id = ?").run(coupleId, partnerB.data.user.id);
    const r = await req(
      "POST",
      `/api/admin/couples/${coupleId}/remind-invite-partner`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("bad id → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/couples/notanumber/remind-invite-partner",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });
});

/** A verified solo couple (one member, partner_b_id NULL). Returns the
 *  workspace + owner ids the auto-nudge sweep keys on. */
async function bootstrapSoloCouple(
  email: string,
): Promise<{ coupleId: number; userId: number; token: string }> {
  const { token, coupleId } = await bootstrapCouple(email);
  const owner = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: number };
  return { coupleId, userId: owner.id, token };
}

describe("auto invite-partner nudge (worker sweep)", () => {
  test("next-10:00-UTC rule: rounds the 48h mark up to 10:00 UTC", () => {
    // Mark falls before 10:00 → due same day at 10:00.
    const beforeTen = Date.UTC(2026, 0, 3, 9, 0) - 48 * HOUR;
    expect(autoInviteDueAt(beforeTen)).toBe(Date.UTC(2026, 0, 3, 10, 0));
    // Mark falls exactly at 10:00 → due that instant.
    const atTen = Date.UTC(2026, 0, 3, 10, 0) - 48 * HOUR;
    expect(autoInviteDueAt(atTen)).toBe(Date.UTC(2026, 0, 3, 10, 0));
    // Mark falls after 10:00 → due next day at 10:00.
    const afterTen = Date.UTC(2026, 0, 3, 11, 0) - 48 * HOUR;
    expect(autoInviteDueAt(afterTen)).toBe(Date.UTC(2026, 0, 4, 10, 0));
  });

  test("solo workspace past the 48h + 10:00 boundary → auto-sent + stamp set", async () => {
    wipeAll();
    const reg = await bootstrapSoloCouple("auto-solo@weddly.test");
    // Created 96h ago: the next-10:00 boundary is comfortably in the past.
    db.prepare("UPDATE couples SET created_at = ? WHERE id = ?").run(
      now() - 96 * HOUR,
      reg.coupleId,
    );

    const sweep = runEmailSweep();
    expect(sweep.invitePartnerAuto).toBe(1);

    const log = db
      .prepare(
        "SELECT kind FROM email_log WHERE user_id = ? AND kind = 'partner_invite_reminder' ORDER BY id DESC LIMIT 1",
      )
      .get(reg.userId) as { kind: string } | undefined;
    expect(log?.kind).toBe("partner_invite_reminder");

    const stamp = db
      .prepare("SELECT invite_partner_reminded_at AS t FROM couples WHERE id = ?")
      .get(reg.coupleId) as { t: number | null };
    expect(typeof stamp.t).toBe("number");
  });

  test("fires once per workspace (idempotent across sweeps)", async () => {
    wipeAll();
    const reg = await bootstrapSoloCouple("auto-once@weddly.test");
    db.prepare("UPDATE couples SET created_at = ? WHERE id = ?").run(
      now() - 96 * HOUR,
      reg.coupleId,
    );

    expect(runEmailSweep().invitePartnerAuto).toBe(1);
    expect(runEmailSweep().invitePartnerAuto).toBe(0);

    const logs = db
      .prepare("SELECT id FROM email_log WHERE user_id = ? AND kind = 'partner_invite_reminder'")
      .all(reg.userId) as { id: number }[];
    expect(logs.length).toBe(1);
  });

  test("younger than 48h → not sent, stamp stays null", async () => {
    wipeAll();
    const reg = await bootstrapSoloCouple("auto-young@weddly.test");
    // 47h old: the 48h mark is still 1h in the future, so it is never due.
    db.prepare("UPDATE couples SET created_at = ? WHERE id = ?").run(
      now() - 47 * HOUR,
      reg.coupleId,
    );

    expect(runEmailSweep().invitePartnerAuto).toBe(0);
    const stamp = db
      .prepare("SELECT invite_partner_reminded_at AS t FROM couples WHERE id = ?")
      .get(reg.coupleId) as { t: number | null };
    expect(stamp.t).toBeNull();
  });

  test("workspace with two partners → skipped", async () => {
    wipeAll();
    const reg = await bootstrapSoloCouple("auto-pair@weddly.test");
    const partnerB = await registerAndVerify({
      email: "auto-pair-b@weddly.test",
      password: "supersafe123",
      full_name: "Bea Nagy",
    });
    db.prepare("UPDATE couples SET partner_b_id = ?, created_at = ? WHERE id = ?").run(
      partnerB.data.user.id,
      now() - 96 * HOUR,
      reg.coupleId,
    );
    db.prepare("UPDATE users SET couple_id = ? WHERE id = ?").run(
      reg.coupleId,
      partnerB.data.user.id,
    );

    expect(runEmailSweep().invitePartnerAuto).toBe(0);
  });

  test("already nudged by admin → auto-sweep skips it", async () => {
    wipeAll();
    const reg = await bootstrapSoloCouple("auto-already@weddly.test");
    db.prepare(
      "UPDATE couples SET created_at = ?, invite_partner_reminded_at = ? WHERE id = ?",
    ).run(now() - 96 * HOUR, now() - 10 * HOUR, reg.coupleId);

    expect(runEmailSweep().invitePartnerAuto).toBe(0);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Category 3 — Admin suppliers module (list, approve, hide/unhide, enrich,
//                                       reports list/dismiss, notes, delete).
// ────────────────────────────────────────────────────────────────────────────

interface AdminSupplierRow {
  id: number;
  status: string;
  hide_reason: string | null;
  admin_notes: string | null;
  open_report_count: number;
}

interface AdminSuppliersResp {
  suppliers: AdminSupplierRow[];
}

describe("admin suppliers — list, approve, hide/unhide", () => {
  test("list returns the row in awaiting_review immediately after verify", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("submitter@weddly.test");
    const id = await insertSupplierAwaitingReview(token);
    const list = await req<AdminSuppliersResp>("GET", "/api/admin/suppliers", undefined, {
      token: adminToken,
    });
    expect(list.status).toBe(200);
    const row = list.data.suppliers.find((s) => s.id === id);
    expect(row).toBeDefined();
    expect(row?.status).toBe("awaiting_review");
    expect(row?.open_report_count).toBe(0);
  });

  test("approve — flips status to active and writes an audit row", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("submitter@weddly.test");
    const id = await insertSupplierAwaitingReview(token);
    const r = await req<{ supplier: AdminSupplierRow }>(
      "POST",
      `/api/admin/suppliers/${id}/approve`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.supplier.status).toBe("active");
    const audit = db
      .prepare(
        "SELECT action FROM audit_log WHERE action = 'supplier.community.approve' AND target_id = ?",
      )
      .get(id) as { action: string } | undefined;
    expect(audit).toBeDefined();
  });

  test("approve — a pending row WITH a contact email publishes directly and emails the vendor", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("direct-approve@weddly.test");
    const submit = await req<SubmitVendorTipResult>(
      "POST",
      "/api/suppliers/community",
      {
        category: "venue",
        submitter_type: "user",
        name: "Direct Approve Hall",
        city: "Budapest",
        website: "https://direct-approve-hall.test",
        contact_email: "owner@direct-approve-hall.test",
        blurb: "x",
        price_band: 2,
      },
      { token },
    );
    expect(submit.status).toBe(201);
    const id = Number(submit.data.supplier.id.slice(1));

    // No verify token was ever minted for this row — the admin's own review
    // is the only gate, so approving a still-`pending` row with a contact
    // email must succeed directly rather than 409 asking for "Send verify"
    // first.
    const approve = await req<{ supplier: AdminSupplierRow }>(
      "POST",
      `/api/admin/suppliers/${id}/approve`,
      {},
      { token: adminToken },
    );
    expect(approve.status).toBe(200);
    expect(approve.data.supplier.status).toBe("active");

    const publicList = await req<{ suppliers: { id: string }[] }>("GET", "/api/suppliers");
    expect(publicList.data.suppliers.some((s) => s.id === submit.data.supplier.id)).toBe(true);

    // Approval itself is what tells the vendor — this is the FIRST mail they
    // ever get about the listing, so the copy has to say a couple put them
    // forward rather than assume they already know.
    const mail = db
      .prepare(
        "SELECT to_email, subject FROM email_log WHERE kind = 'community_supplier_published' ORDER BY id DESC LIMIT 1",
      )
      .get() as { to_email: string; subject: string } | undefined;
    expect(mail?.to_email).toBe("owner@direct-approve-hall.test");
    expect(mail?.subject.toLowerCase()).toContain("live");
  });

  test("approve — refuses already-active rows with 409", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("submitter@weddly.test");
    const id = await insertSupplierAwaitingReview(token);
    await req("POST", `/api/admin/suppliers/${id}/approve`, {}, { token: adminToken });
    // Already active — second approve must 409.
    const second = await req(
      "POST",
      `/api/admin/suppliers/${id}/approve`,
      {},
      { token: adminToken },
    );
    expect(second.status).toBe(409);
  });

  test("approve — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("POST", "/api/admin/suppliers/99999/approve", {}, { token: adminToken });
    expect(r.status).toBe(404);
  });

  test("approve — bad id → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/suppliers/notanumber/approve",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("send-verify — mints token + fires verify mail on pending submission with email", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("send-verify@weddly.test");
    // Bare submit — no token minted, no mail fired.
    const r = await req<SubmitVendorTipResult>(
      "POST",
      "/api/suppliers/community",
      {
        category: "venue",
        submitter_type: "user",
        name: "Verify Hall",
        city: "Budapest",
        address: "X",
        website: "https://verify-hall.test",
        contact_email: "hello@verify-hall.test",
        blurb: "x",
        price_band: 2,
      },
      { token },
    );
    expect(r.status).toBe(201);
    const id = Number(r.data.supplier.id.slice(1));
    const beforeCount = (
      db
        .prepare("SELECT COUNT(*) AS n FROM community_supplier_verifications WHERE supplier_id = ?")
        .get(id) as { n: number }
    ).n;
    expect(beforeCount).toBe(0);

    // Admin releases the verify mail.
    const send = await req(
      "POST",
      `/api/admin/suppliers/${id}/send-verify`,
      {},
      { token: adminToken },
    );
    expect(send.status).toBe(200);

    // Token now exists + a community_supplier_verify mail landed in email_log.
    const tokenCount = (
      db
        .prepare("SELECT COUNT(*) AS n FROM community_supplier_verifications WHERE supplier_id = ?")
        .get(id) as { n: number }
    ).n;
    expect(tokenCount).toBe(1);
    const mail = db
      .prepare(
        "SELECT to_email FROM email_log WHERE kind = 'community_supplier_verify' ORDER BY id DESC LIMIT 1",
      )
      .get() as { to_email: string } | undefined;
    expect(mail?.to_email).toBe("hello@verify-hall.test");
  });

  test("send-verify — refuses when no contact_email", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("no-email-submit@weddly.test");
    const r = await req<SubmitVendorTipResult>(
      "POST",
      "/api/suppliers/community",
      {
        category: "venue",
        submitter_type: "user",
        name: "No Email Hall",
        city: "Budapest",
        address: "X",
        website: "https://no-email-hall.test",
        contact_email: null,
        blurb: "x",
        price_band: 2,
      },
      { token },
    );
    expect(r.status).toBe(201);
    const id = Number(r.data.supplier.id.slice(1));
    const send = await req(
      "POST",
      `/api/admin/suppliers/${id}/send-verify`,
      {},
      { token: adminToken },
    );
    expect(send.status).toBe(409);
  });

  test("hide → unhide → hide cycle", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("submitter@weddly.test");
    const id = await insertSupplierAwaitingReview(token);
    await req("POST", `/api/admin/suppliers/${id}/approve`, {}, { token: adminToken });

    const hidden = await req<{ supplier: AdminSupplierRow }>(
      "POST",
      `/api/admin/suppliers/${id}/hide`,
      { reason: "Phishing site" },
      { token: adminToken },
    );
    expect(hidden.data.supplier.status).toBe("hidden");
    expect(hidden.data.supplier.hide_reason).toBe("Phishing site");

    const unhidden = await req<{ supplier: AdminSupplierRow }>(
      "POST",
      `/api/admin/suppliers/${id}/unhide`,
      {},
      { token: adminToken },
    );
    expect(unhidden.data.supplier.status).toBe("active");
    expect(unhidden.data.supplier.hide_reason).toBeNull();

    const rehidden = await req<{ supplier: AdminSupplierRow }>(
      "POST",
      `/api/admin/suppliers/${id}/hide`,
      {},
      { token: adminToken },
    );
    expect(rehidden.data.supplier.status).toBe("hidden");
    expect(rehidden.data.supplier.hide_reason).toBeNull();
  });

  test("hide — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("POST", "/api/admin/suppliers/99999/hide", {}, { token: adminToken });
    expect(r.status).toBe(404);
  });

  test("unhide — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("POST", "/api/admin/suppliers/99999/unhide", {}, { token: adminToken });
    expect(r.status).toBe(404);
  });

  test("delete — removes the row entirely", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("submitter@weddly.test");
    const id = await insertSupplierAwaitingReview(token);
    const del = await req("DELETE", `/api/admin/suppliers/${id}`, undefined, {
      token: adminToken,
    });
    expect(del.status).toBe(200);
    const after = await req<AdminSuppliersResp>("GET", "/api/admin/suppliers", undefined, {
      token: adminToken,
    });
    expect(after.data.suppliers.find((s) => s.id === id)).toBeUndefined();
  });

  test("delete — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("DELETE", "/api/admin/suppliers/99999", undefined, { token: adminToken });
    expect(r.status).toBe(404);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Catalog moderation: curated hide/unhide/delete (override table) + purge of
// the entire submitter account behind a community supplier.
// ────────────────────────────────────────────────────────────────────────────

interface DirectoryRow {
  id: string;
  source: "curated" | "community";
  status: string;
  community_id: number | null;
  submitter_type: "self" | "user" | null;
  submitter_last_seen_at: number | null;
}
interface DirectoryResp {
  suppliers: DirectoryRow[];
}

async function firstCuratedSlug(adminToken: string): Promise<string> {
  const dir = await req<DirectoryResp>(
    "GET",
    "/api/admin/suppliers/directory?source=curated",
    undefined,
    { token: adminToken },
  );
  expect(dir.status).toBe(200);
  const slug = dir.data.suppliers[0]?.id;
  expect(slug).toBeTruthy();
  return slug as string;
}

async function publicHasSupplier(id: string): Promise<boolean> {
  const list = await req<{ suppliers: { id: string }[] }>("GET", "/api/suppliers");
  return list.data.suppliers.some((s) => s.id === id);
}

describe("admin suppliers — curated moderation", () => {
  test("hide → curated drops off public list, shows hidden in admin, unhide restores", async () => {
    const adminToken = await bootstrapAdmin();
    const slug = await firstCuratedSlug(adminToken);
    expect(await publicHasSupplier(slug)).toBe(true);

    const hide = await req(
      "POST",
      `/api/admin/suppliers/curated/${slug}/hide`,
      { reason: "outdated" },
      { token: adminToken },
    );
    expect(hide.status).toBe(200);
    expect(await publicHasSupplier(slug)).toBe(false);

    // Still present in the admin catalog, now flagged hidden.
    const dir = await req<DirectoryResp>("GET", "/api/admin/suppliers/directory", undefined, {
      token: adminToken,
    });
    expect(dir.data.suppliers.find((s) => s.id === slug)?.status).toBe("hidden");

    const unhide = await req(
      "POST",
      `/api/admin/suppliers/curated/${slug}/unhide`,
      {},
      { token: adminToken },
    );
    expect(unhide.status).toBe(200);
    expect(await publicHasSupplier(slug)).toBe(true);
  });

  test("delete → curated gone from both public list and admin catalog", async () => {
    const adminToken = await bootstrapAdmin();
    const slug = await firstCuratedSlug(adminToken);

    const del = await req("DELETE", `/api/admin/suppliers/curated/${slug}`, undefined, {
      token: adminToken,
    });
    expect(del.status).toBe(200);
    expect(await publicHasSupplier(slug)).toBe(false);

    const dir = await req<DirectoryResp>("GET", "/api/admin/suppliers/directory", undefined, {
      token: adminToken,
    });
    expect(dir.data.suppliers.find((s) => s.id === slug)).toBeUndefined();
  });

  test("hide — unknown curated slug → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/suppliers/curated/not-a-real-slug/hide",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });
});

describe("admin suppliers — purge submitter", () => {
  test("purge-submitter deletes the submitter account and cascades the supplier", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("purge-victim@weddly.test");
    const id = await insertSupplierAwaitingReview(token);

    const submitterId = (
      db.prepare("SELECT submitter_user_id AS u FROM community_suppliers WHERE id = ?").get(id) as {
        u: number;
      }
    ).u;

    const r = await req(
      "POST",
      `/api/admin/suppliers/${id}/purge-submitter`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(200);

    // Supplier row cascaded away with the user.
    const supplier = db.prepare("SELECT id FROM community_suppliers WHERE id = ?").get(id);
    expect(supplier).toBeNull();
    // Audit trail records the purge against the submitter user.
    const audit = db
      .prepare(
        "SELECT action FROM audit_log WHERE action = 'supplier.community.purge_submitter' AND target_id = ?",
      )
      .get(submitterId) as { action: string } | undefined;
    expect(audit).toBeDefined();
  });

  test("purge-submitter — refuses to purge the admin's own account → 409", async () => {
    const adminToken = await bootstrapAdmin();
    // Admin self-submits a community supplier, then tries to purge via it.
    const sub = await req<SubmitVendorTipResult>(
      "POST",
      "/api/suppliers/community",
      {
        category: "venue",
        submitter_type: "self",
        name: "Self Hall",
        city: "Budapest",
        address: "X",
        website: "https://self-hall.test",
        contact_email: null,
        blurb: "x",
        price_band: 2,
      },
      { token: adminToken },
    );
    expect(sub.status).toBe(201);
    const id = Number(sub.data.supplier.id.slice(1));
    const r = await req(
      "POST",
      `/api/admin/suppliers/${id}/purge-submitter`,
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(409);
  });

  test("purge-submitter — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/suppliers/99999/purge-submitter",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });
});

describe("admin suppliers — reports, notes, enrich", () => {
  test("reports list — empty by default, then surfaces a fresh report", async () => {
    const adminToken = await bootstrapAdmin();
    const { token: ownerToken } = await bootstrapCouple("owner@weddly.test");
    const id = await insertSupplierAwaitingReview(ownerToken);
    await req("POST", `/api/admin/suppliers/${id}/approve`, {}, { token: adminToken });

    const empty = await req<{ reports: unknown[] }>(
      "GET",
      `/api/admin/suppliers/${id}/reports`,
      undefined,
      { token: adminToken },
    );
    expect(empty.status).toBe(200);
    expect(empty.data.reports.length).toBe(0);

    // Someone else reports the listing.
    const { token: reporterToken } = await bootstrapCouple("reporter@weddly.test");
    const rep = await req(
      "POST",
      `/api/suppliers/community/${id}/report`,
      { reason: "spam", note: "All caps clickbait" },
      { token: reporterToken },
    );
    expect(rep.status).toBe(200);

    const full = await req<{
      reports: Array<{ supplier_id: number; reason: string; note: string | null }>;
    }>("GET", `/api/admin/suppliers/${id}/reports`, undefined, { token: adminToken });
    expect(full.data.reports.length).toBe(1);
    expect(full.data.reports[0]?.reason).toBe("spam");
    expect(full.data.reports[0]?.note).toBe("All caps clickbait");
  });

  test("reports list — never names the couple who complained", async () => {
    // The moderator judges the LISTING, and the only action is dismiss-all, so
    // the reporter's identity buys no decision and would turn a report into an
    // accusation with a person attached. UNIQUE(supplier_id, reporter_user_id)
    // still does the anti-brigading work server-side.
    const adminToken = await bootstrapAdmin();
    const { token: ownerToken } = await bootstrapCouple("owner@weddly.test");
    const id = await insertSupplierAwaitingReview(ownerToken);
    await req("POST", `/api/admin/suppliers/${id}/approve`, {}, { token: adminToken });
    const { token: reporterToken } = await bootstrapCouple("reporter@weddly.test");
    await req(
      "POST",
      `/api/suppliers/community/${id}/report`,
      { reason: "fake" },
      { token: reporterToken },
    );

    const r = await req<{ reports: Record<string, unknown>[] }>(
      "GET",
      `/api/admin/suppliers/${id}/reports`,
      undefined,
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.reports.length).toBe(1);
    const report = r.data.reports[0] as Record<string, unknown>;
    expect(report.reporter_user_id).toBeUndefined();
    expect(report.reviewed_by_user_id).toBeUndefined();
    // What a moderator does need is all still there.
    expect(report.reason).toBe("fake");
    expect(typeof report.created_at).toBe("number");
  });

  test("reports list — unknown supplier → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("GET", "/api/admin/suppliers/99999/reports", undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(404);
  });

  test("dismiss reports — clears them and returns the count", async () => {
    const adminToken = await bootstrapAdmin();
    const { token: ownerToken } = await bootstrapCouple("owner@weddly.test");
    const id = await insertSupplierAwaitingReview(ownerToken);
    await req("POST", `/api/admin/suppliers/${id}/approve`, {}, { token: adminToken });
    const { token: reporterToken } = await bootstrapCouple("reporter@weddly.test");
    await req(
      "POST",
      `/api/suppliers/community/${id}/report`,
      { reason: "spam" },
      { token: reporterToken },
    );

    const dis = await req<{ ok: boolean; dismissed: number }>(
      "POST",
      `/api/admin/suppliers/${id}/reports/dismiss`,
      {},
      { token: adminToken },
    );
    expect(dis.status).toBe(200);
    expect(dis.data.dismissed).toBe(1);

    const after = await req<{ reports: unknown[] }>(
      "GET",
      `/api/admin/suppliers/${id}/reports`,
      undefined,
      { token: adminToken },
    );
    expect(after.data.reports.length).toBe(0);
  });

  test("dismiss reports — unknown supplier → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/suppliers/99999/reports/dismiss",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("notes — PATCH updates admin_notes and roundtrips on the list", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("submitter@weddly.test");
    const id = await insertSupplierAwaitingReview(token);
    const patched = await req<{ supplier: AdminSupplierRow }>(
      "PATCH",
      `/api/admin/suppliers/${id}/notes`,
      { notes: "Owner confirmed they want to be listed." },
      { token: adminToken },
    );
    expect(patched.status).toBe(200);
    expect(patched.data.supplier.admin_notes).toBe("Owner confirmed they want to be listed.");
    const list = await req<AdminSuppliersResp>("GET", "/api/admin/suppliers", undefined, {
      token: adminToken,
    });
    expect(list.data.suppliers.find((s) => s.id === id)?.admin_notes).toBe(
      "Owner confirmed they want to be listed.",
    );
  });

  test("notes — missing `notes` field → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("submitter@weddly.test");
    const id = await insertSupplierAwaitingReview(token);
    const r = await req("PATCH", `/api/admin/suppliers/${id}/notes`, {}, { token: adminToken });
    expect(r.status).toBe(400);
  });

  test("notes — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "PATCH",
      "/api/admin/suppliers/99999/notes",
      { notes: "" },
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("enrich — runs against an unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("POST", "/api/admin/suppliers/99999/enrich", {}, { token: adminToken });
    expect(r.status).toBe(404);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Category 4 — Admin analytics (money, activity, picks).
// ────────────────────────────────────────────────────────────────────────────

describe("admin analytics", () => {
  test("money — empty state returns zeroed totals + the histogram scaffold", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<{
      couples_with_budget: number;
      couples_with_actuals: number;
      budget_ceiling_huf: { count: number; sum: number };
      planned_huf: { count: number; sum: number };
      actual_huf: { count: number; sum: number };
      planned_per_head: { count: number; avg: number };
      actual_per_head: { count: number; avg: number };
      per_category: Array<{
        category: string;
        avg_planned: number;
        avg_planned_per_head: number;
        couples_with_data: number;
      }>;
      budget_histogram: Array<{ bucket_max_huf: number; count: number }>;
      cost_histogram: Array<{ bucket_max_huf: number; count: number }>;
    }>("GET", "/api/admin/analytics/money", undefined, { token: adminToken });
    expect(r.status).toBe(200);
    expect(r.data.couples_with_budget).toBe(0);
    expect(r.data.couples_with_actuals).toBe(0);
    expect(r.data.budget_ceiling_huf.count).toBe(0);
    expect(r.data.planned_huf.count).toBe(0);
    expect(r.data.actual_huf.count).toBe(0);
    // Per-head reads start zeroed like every other window.
    expect(r.data.planned_per_head.count).toBe(0);
    expect(r.data.planned_per_head.avg).toBe(0);
    expect(r.data.actual_per_head.count).toBe(0);
    expect(r.data.actual_per_head.avg).toBe(0);
    // Per-category scaffold always returns the full 16-row table even when empty
    // (one row per BudgetCategory, accommodation included).
    expect(r.data.per_category.length).toBe(16);
    for (const c of r.data.per_category) {
      expect(c.couples_with_data).toBe(0);
      expect(c.avg_planned).toBe(0);
      expect(c.avg_planned_per_head).toBe(0);
    }
    // Both histograms return the 0-bucket + the 6 size buckets, all zeroed.
    expect(r.data.budget_histogram.length).toBe(7);
    expect(r.data.cost_histogram.length).toBe(7);
    for (const b of r.data.cost_histogram) expect(b.count).toBe(0);
  });

  test("money — populated couple shows up in couples_with_budget + histogram", async () => {
    const adminToken = await bootstrapAdmin();
    await bootstrapCouple("withbudget@weddly.test");
    const r = await req<{
      couples_with_budget: number;
      budget_ceiling_huf: { count: number; sum: number };
      budget_histogram: Array<{ bucket_max_huf: number; count: number }>;
    }>("GET", "/api/admin/analytics/money", undefined, { token: adminToken });
    expect(r.data.couples_with_budget).toBe(1);
    expect(r.data.budget_ceiling_huf.count).toBe(1);
    expect(r.data.budget_ceiling_huf.sum).toBe(5_000_000);
    // 5M ceiling lands in the bucket_max_huf=5_000_000 bucket.
    const five = r.data.budget_histogram.find((b) => b.bucket_max_huf === 5_000_000);
    expect(five?.count).toBe(1);
  });

  test("money — cost_histogram bins couples by total planned cost", async () => {
    const adminToken = await bootstrapAdmin();
    const { coupleId } = await bootstrapCouple("withcost@weddly.test");
    // New workspaces start with an empty budget (feat 15f5f77e — no per-category
    // prefill), so build the couple's planned cost explicitly: two lines summing
    // to the 5M ceiling. cost_histogram bins that SUM, landing it in the 5M
    // bucket, same as its budget_ceiling_huf does for budget_histogram.
    const ts = now();
    for (const [category, planned] of [
      ["venue", 3_000_000],
      ["catering", 2_000_000],
    ] as const) {
      db.prepare(
        `INSERT INTO budget_lines (couple_id, category, label, planned_huf, actual_huf, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`,
      ).run(coupleId, category, category, planned, ts, ts);
    }
    const r = await req<{
      budget_histogram: Array<{ bucket_max_huf: number; count: number }>;
      cost_histogram: Array<{ bucket_max_huf: number; count: number }>;
    }>("GET", "/api/admin/analytics/money", undefined, { token: adminToken });
    expect(r.data.cost_histogram.length).toBe(7);
    const five = r.data.cost_histogram.find((b) => b.bucket_max_huf === 5_000_000);
    expect(five?.count).toBe(1);
    // Both histograms cover the same couple universe, so their bars sum equally.
    const total = (h: Array<{ count: number }>) => h.reduce((s, b) => s + b.count, 0);
    expect(total(r.data.cost_histogram)).toBe(total(r.data.budget_histogram));
  });

  test("money — per-head stats divide each couple's money by its OWN guest count", async () => {
    const adminToken = await bootstrapAdmin();
    // bootstrapCouple seeds target_guest_count=80 + a 5M ceiling. Give it real
    // lines (venue planned+actual, catering planned only) to pin the division.
    const { coupleId: aCouple } = await bootstrapCouple("perhead-a@weddly.test");
    // A second couple with a DIFFERENT guest count so the cross-couple mean is
    // not degenerate.
    const { coupleId: bCouple } = await bootstrapCouple("perhead-b@weddly.test");
    db.prepare("UPDATE couples SET target_guest_count = 40 WHERE id = ?").run(bCouple);
    const ts = now();
    for (const [coupleId, category, planned, actual] of [
      [aCouple, "venue", 3_000_000, 1_600_000],
      [aCouple, "catering", 2_000_000, 0],
      [bCouple, "venue", 1_000_000, 0],
    ] as const) {
      db.prepare(
        `INSERT INTO budget_lines (couple_id, category, label, planned_huf, actual_huf, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(coupleId, category, category, planned, actual, ts, ts);
    }

    const r = await req<{
      planned_per_head: { count: number; avg: number };
      actual_per_head: { count: number; avg: number };
      per_category: Array<{
        category: string;
        avg_planned_per_head: number;
        avg_actual_per_head: number;
      }>;
    }>("GET", "/api/admin/analytics/money", undefined, { token: adminToken });
    expect(r.status).toBe(200);
    // Couple A: 5M / 80, 1.6M / 80. Couple B: 1M / 40. Mean of the per-couple
    // ratios — couples count equally, exactly like every other per-couple mean.
    expect(r.data.planned_per_head.count).toBe(2);
    expect(r.data.planned_per_head.avg).toBe(43_750);
    expect(r.data.actual_per_head.count).toBe(2);
    expect(r.data.actual_per_head.avg).toBe(10_000);
    // Per-category halves of the same arithmetic.
    const venue = r.data.per_category.find((c) => c.category === "venue");
    const catering = r.data.per_category.find((c) => c.category === "catering");
    expect(venue?.avg_planned_per_head).toBe(31_250);
    expect(venue?.avg_actual_per_head).toBe(10_000);
    expect(catering?.avg_planned_per_head).toBe(25_000);
    expect(catering?.avg_actual_per_head).toBe(0);

    // A couple whose headcount is unknown drops out of BOTH sides: its money is
    // real, but it cannot be normalised per head.
    db.prepare("UPDATE couples SET target_guest_count = NULL WHERE id = ?").run(bCouple);
    const r2 = await req<{
      planned_per_head: { count: number; avg: number };
      per_category: Array<{ category: string; avg_planned_per_head: number }>;
    }>("GET", "/api/admin/analytics/money", undefined, { token: adminToken });
    expect(r2.data.planned_per_head.count).toBe(1);
    expect(r2.data.planned_per_head.avg).toBe(62_500);
    expect(r2.data.per_category.find((c) => c.category === "venue")?.avg_planned_per_head).toBe(
      37_500,
    );
  });

  test("activity — empty: registered=0, signups.total=0", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<{
      signups: { total: number };
      onboarding_funnel: { registered: number; verified: number; onboarded: number };
      couples_by_status: Record<string, number>;
      top_actions: Array<{ action: string; count: number }>;
      signups_daily: Array<{ date: string; count: number }>;
    }>("GET", "/api/admin/analytics/activity", undefined, { token: adminToken });
    expect(r.status).toBe(200);
    // Default audience is "real users only" — the admin@test.test account is
    // on the ADMIN_EMAILS allowlist, so it's excluded from every headline.
    expect(r.data.signups.total).toBe(0);
    expect(r.data.onboarding_funnel.registered).toBe(0);
    expect(r.data.onboarding_funnel.verified).toBe(0);
    expect(r.data.onboarding_funnel.onboarded).toBe(0);
    expect(r.data.couples_by_status.active).toBe(0);
    expect(Array.isArray(r.data.top_actions)).toBe(true);
    // 14 daily points always present.
    expect(r.data.signups_daily.length).toBe(14);
  });

  test("activity — include_admins=1 brings the admin account back into the headline", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<{ signups: { total: number } }>(
      "GET",
      "/api/admin/analytics/activity?include_admins=1",
      undefined,
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.signups.total).toBe(1);
  });

  test("weddings — demo couples excluded by default, in with include_demos=1", async () => {
    const adminToken = await bootstrapAdmin();
    // A real demo workspace (is_demo=1 couple) via the public CTA.
    const demo = await req("POST", "/api/demo/start");
    expect(demo.status).toBe(201);

    const def = await req<{ total_couples: number }>(
      "GET",
      "/api/admin/analytics/weddings",
      undefined,
      { token: adminToken },
    );
    expect(def.data.total_couples).toBe(0);

    const incl = await req<{ total_couples: number }>(
      "GET",
      "/api/admin/analytics/weddings?include_demos=1",
      undefined,
      { token: adminToken },
    );
    expect(incl.data.total_couples).toBe(1);
  });

  test("activity — onboarded couple flips couples_by_status.active to 1", async () => {
    const adminToken = await bootstrapAdmin();
    await bootstrapCouple("workspace@weddly.test");
    const r = await req<{
      onboarding_funnel: { registered: number; onboarded: number };
      couples_by_status: Record<string, number>;
    }>("GET", "/api/admin/analytics/activity", undefined, { token: adminToken });
    // Admin excluded by default → only the real onboarded couple is counted.
    expect(r.data.onboarding_funnel.registered).toBe(1);
    expect(r.data.onboarding_funnel.onboarded).toBe(1);
    expect(r.data.couples_by_status.active).toBe(1);
  });

  test("activity — demo workspace is excluded from the real headline, counted in `demo`", async () => {
    const adminToken = await bootstrapAdmin();
    // Spin up a real demo workspace through the public CTA endpoint. It
    // creates a verified, onboarded demo user + an is_demo=1 active couple.
    const demo = await req("POST", "/api/demo/start");
    expect(demo.status).toBe(201);

    const r = await req<AdminActivityAnalytics>("GET", "/api/admin/analytics/activity", undefined, {
      token: adminToken,
    });

    // Real headline: the admin is excluded by default (ADMIN_EMAILS) and the
    // demo user/couple must NOT leak in either, so the real headline is empty.
    expect(r.data.signups.total).toBe(0);
    expect(r.data.signups.last_24h).toBe(0);
    expect(r.data.onboarding_funnel.registered).toBe(0);
    expect(r.data.onboarding_funnel.verified).toBe(0);
    expect(r.data.onboarding_funnel.onboarded).toBe(0);
    expect(r.data.couples_by_status.active).toBe(0);
    // Daily series excludes both the admin and the demo signup.
    expect(r.data.signups_daily.reduce((s, d) => s + d.count, 0)).toBe(0);

    // Demo block: the one demo workspace shows up here instead.
    expect(r.data.demo.signups.total).toBe(1);
    expect(r.data.demo.signups.last_24h).toBe(1);
    expect(r.data.demo.onboarding_funnel.registered).toBe(1);
    expect(r.data.demo.onboarding_funnel.verified).toBe(1);
    expect(r.data.demo.onboarding_funnel.onboarded).toBe(1);
    expect(r.data.demo.couples_total).toBe(1);
  });

  test("picks — empty returns zeroed totals + the category scaffold", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<{
      total_picks: number;
      picks_per_couple: { count: number };
      top_picks: unknown[];
      category_coverage: Array<{ category: string; picked: number; missing: number }>;
      source_breakdown: { curated: number; community: number; diy: number };
    }>("GET", "/api/admin/analytics/picks", undefined, { token: adminToken });
    expect(r.status).toBe(200);
    expect(r.data.total_picks).toBe(0);
    expect(r.data.picks_per_couple.count).toBe(0);
    expect(r.data.top_picks.length).toBe(0);
    // 30: the celebrant split (76338e14) gave szertartásvezető its own
    // category and táncoktatás joined the entertainment group (31), then
    // 'stationery' merged into 'invitation_graphics' (30). The scaffold
    // lists every category, picked or not.
    expect(r.data.category_coverage.length).toBe(30);
    expect(r.data.source_breakdown.curated).toBe(0);
    expect(r.data.source_breakdown.community).toBe(0);
    expect(r.data.source_breakdown.diy).toBe(0);
  });

  // ── Weddings / honeymoon / guests rollups ──────────────────────────────

  /** Insert a guest row straight into SQLite — bypasses the create API's
   *  plus-one auto-guest + household side-effects so the analytics counts
   *  stay exactly what the test sets. */
  function insertGuest(
    coupleId: number,
    code: string,
    fields: {
      rsvp_status?: string;
      kind?: string;
      plus_one_name?: string | null;
      accommodation_needed?: number;
      song_request?: string | null;
      dietary?: string | null;
    } = {},
  ): void {
    const ts = now();
    db.prepare(
      `INSERT INTO guests
         (couple_id, full_name, invite_code, rsvp_status, kind, plus_one_name,
          accommodation_needed, song_request, dietary, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      coupleId,
      `Guest ${code}`,
      code,
      fields.rsvp_status ?? "pending",
      fields.kind ?? "adult",
      fields.plus_one_name ?? null,
      fields.accommodation_needed ?? 0,
      fields.song_request ?? null,
      fields.dietary ?? null,
      ts,
      ts,
    );
  }

  test("weddings — empty: zeroed totals + full month/weekday/season scaffold", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<AdminWeddingAnalytics>("GET", "/api/admin/analytics/weddings", undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(200);
    // The admin has no couple workspace, so the real-couple universe is empty.
    expect(r.data.total_couples).toBe(0);
    expect(r.data.couples_with_date).toBe(0);
    expect(r.data.wedding_month.length).toBe(12);
    expect(r.data.wedding_weekday.length).toBe(7);
    expect(r.data.wedding_season.length).toBe(4);
    expect(r.data.guest_count_target.count).toBe(0);
  });

  test("weddings — a bootstrapped couple lands in the month + season + guest target", async () => {
    const adminToken = await bootstrapAdmin();
    // bootstrapCouple onboards with wedding_date 2026-09-12 (September → autumn)
    // and target_guest_count 80.
    await bootstrapCouple("wed@weddly.test");
    const r = await req<AdminWeddingAnalytics>("GET", "/api/admin/analytics/weddings", undefined, {
      token: adminToken,
    });
    expect(r.data.total_couples).toBe(1);
    expect(r.data.couples_with_date).toBe(1);
    expect(r.data.wedding_month.find((m) => m.month === 9)?.count).toBe(1);
    expect(r.data.wedding_season.find((s) => s.season === "autumn")?.count).toBe(1);
    expect(r.data.guest_count_target.count).toBe(1);
    expect(r.data.guest_count_target.median).toBe(80);
    expect(r.data.by_currency.find((c) => c.currency === "HUF")?.count).toBe(1);
    expect(r.data.by_country.find((c) => c.country === "HU")?.count).toBe(1);
  });

  test("honeymoon — empty: zero destinations, adoption 0", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<AdminHoneymoonAnalytics>(
      "GET",
      "/api/admin/analytics/honeymoon",
      undefined,
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.couples_with_destination).toBe(0);
    expect(r.data.adoption_pct).toBe(0);
    expect(r.data.top_destinations.length).toBe(0);
    expect(r.data.start_month.length).toBe(12);
  });

  test("honeymoon — destination + dates roll up into the leaderboard + trip nights", async () => {
    const adminToken = await bootstrapAdmin();
    const { coupleId } = await bootstrapCouple("honey@weddly.test");
    db.prepare(
      `UPDATE couples SET honeymoon_destination = ?, honeymoon_start_date = ?,
         honeymoon_end_date = ?, honeymoon_origin_iata = ? WHERE id = ?`,
    ).run("Bali", "2026-10-01", "2026-10-10", "bud", coupleId);

    const r = await req<AdminHoneymoonAnalytics>(
      "GET",
      "/api/admin/analytics/honeymoon",
      undefined,
      { token: adminToken },
    );
    expect(r.data.total_couples).toBe(1);
    expect(r.data.couples_with_destination).toBe(1);
    expect(r.data.adoption_pct).toBe(1);
    expect(r.data.top_destinations[0]?.destination).toBe("Bali");
    expect(r.data.top_destinations[0]?.count).toBe(1);
    // IATA is normalised to upper-case.
    expect(r.data.top_origins[0]?.iata).toBe("BUD");
    expect(r.data.couples_with_dates).toBe(1);
    expect(r.data.trip_nights.median).toBe(9);
    // October departure.
    expect(r.data.start_month.find((m) => m.month === 10)?.count).toBe(1);
  });

  test("honeymoon — case-insensitive grouping keeps the most common spelling", async () => {
    const adminToken = await bootstrapAdmin();
    const a = await bootstrapCouple("h1@weddly.test");
    const b = await bootstrapCouple("h2@weddly.test");
    const c = await bootstrapCouple("h3@weddly.test");
    db.prepare("UPDATE couples SET honeymoon_destination = ? WHERE id = ?").run("Bali", a.coupleId);
    db.prepare("UPDATE couples SET honeymoon_destination = ? WHERE id = ?").run("bali", b.coupleId);
    db.prepare("UPDATE couples SET honeymoon_destination = ? WHERE id = ?").run(
      "Paris",
      c.coupleId,
    );

    const r = await req<AdminHoneymoonAnalytics>(
      "GET",
      "/api/admin/analytics/honeymoon",
      undefined,
      { token: adminToken },
    );
    // "Bali"/"bali" collapse to one group of 2; display picks the spelling that
    // is alphabetically first on a frequency tie → "Bali".
    expect(r.data.top_destinations[0]?.destination).toBe("Bali");
    expect(r.data.top_destinations[0]?.count).toBe(2);
    expect(r.data.top_destinations.find((d) => d.destination === "Paris")?.count).toBe(1);
  });

  test("guests — empty returns zeroed funnel + rates", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<AdminGuestAnalytics>("GET", "/api/admin/analytics/guests", undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(200);
    expect(r.data.total_guests).toBe(0);
    expect(r.data.couples_with_guests).toBe(0);
    expect(r.data.response_rate).toBe(0);
    expect(r.data.acceptance_rate).toBe(0);
    expect(r.data).not.toHaveProperty("guests_with_dietary");
    expect(r.data).not.toHaveProperty("dietary");
  });

  test("guests — RSVP funnel, kinds, plus-one, dietary keyword buckets", async () => {
    const adminToken = await bootstrapAdmin();
    const { coupleId } = await bootstrapCouple("guesthost@weddly.test");
    insertGuest(coupleId, "G1", {
      rsvp_status: "yes",
      plus_one_name: "Partner A",
      accommodation_needed: 1,
      song_request: "ABBA",
      dietary: "gluténmentes",
    });
    insertGuest(coupleId, "G2", { rsvp_status: "no", dietary: "vegan, no dairy" });
    insertGuest(coupleId, "G3", { rsvp_status: "maybe", kind: "child" });
    insertGuest(coupleId, "G4", { rsvp_status: "pending", kind: "baby" });

    const r = await req<AdminGuestAnalytics>("GET", "/api/admin/analytics/guests", undefined, {
      token: adminToken,
    });
    expect(r.data.total_guests).toBe(4);
    expect(r.data.couples_with_guests).toBe(1);
    expect(r.data.rsvp_breakdown).toEqual({ pending: 1, yes: 1, no: 1, maybe: 1 });
    // (yes+no+maybe)/total = 3/4
    expect(r.data.response_rate).toBeCloseTo(0.75, 5);
    // yes/(yes+no) = 1/2
    expect(r.data.acceptance_rate).toBeCloseTo(0.5, 5);
    expect(r.data.kind_breakdown).toEqual({ adult: 2, child: 1, baby: 1 });
    expect(r.data.plus_one_count).toBe(1);
    expect(r.data.accommodation_needed_count).toBe(1);
    expect(r.data.song_request_count).toBe(1);
    // "gluténmentes" → gluten bucket; "vegan, no dairy" → vegan + lactose.
    expect(r.data).not.toHaveProperty("dietary");
  });

  test("weddings/honeymoon/guests — demo workspaces are excluded", async () => {
    const adminToken = await bootstrapAdmin();
    // A real demo workspace (is_demo=1) seeded through the public CTA.
    const demo = await req("POST", "/api/demo/start");
    expect(demo.status).toBe(201);

    const w = await req<AdminWeddingAnalytics>("GET", "/api/admin/analytics/weddings", undefined, {
      token: adminToken,
    });
    const g = await req<AdminGuestAnalytics>("GET", "/api/admin/analytics/guests", undefined, {
      token: adminToken,
    });
    // The demo couple + its seeded guests must not leak into the real universe.
    expect(w.data.total_couples).toBe(0);
    expect(g.data.total_guests).toBe(0);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Category 5 — Vendor waitlist (public POST + admin list/decide/reopen).
// ────────────────────────────────────────────────────────────────────────────

interface VendorEntry {
  id: number;
  business_name: string;
  email: string;
  category: string;
  status: string;
  notes?: string | null;
  sent_subject?: string | null;
}

describe("vendor waitlist — public submit", () => {
  test("public POST creates a row, no auth required", async () => {
    wipeAll();
    const r = await req<{ entry: VendorEntry }>("POST", "/api/vendors/waitlist", {
      business_name: "Floral Studio",
      email: "florist@example.com",
      category: "wedding_decor",
      location: "Pest, HU",
      website: "https://floral.test",
      message: "We do garden weddings.",
    });
    expect(r.status).toBe(201);
    expect(r.data.entry.business_name).toBe("Floral Studio");
    expect(r.data.entry.email).toBe("florist@example.com");
    expect(r.data.entry.status).toBe("new");
  });

  test("public POST — missing business_name → 400", async () => {
    wipeAll();
    const r = await req("POST", "/api/vendors/waitlist", {
      email: "x@x.com",
      category: "venue",
    });
    expect(r.status).toBe(400);
  });

  test("public POST — invalid category → 400", async () => {
    wipeAll();
    const r = await req("POST", "/api/vendors/waitlist", {
      business_name: "X",
      email: "x@x.com",
      category: "not_a_real_category",
    });
    expect(r.status).toBe(400);
  });

  test("public POST — malformed email → 400", async () => {
    wipeAll();
    const r = await req("POST", "/api/vendors/waitlist", {
      business_name: "X",
      email: "not-an-email",
      category: "venue",
    });
    expect(r.status).toBe(400);
  });

  test("public POST — missing email → 400", async () => {
    wipeAll();
    const r = await req("POST", "/api/vendors/waitlist", {
      business_name: "X",
      category: "venue",
    });
    expect(r.status).toBe(400);
  });

  test("public POST — instagram handle normalisation strips leading @", async () => {
    wipeAll();
    const r = await req<{ entry: VendorEntry & { instagram_handle: string | null } }>(
      "POST",
      "/api/vendors/waitlist",
      {
        business_name: "Handle Test",
        email: "h@h.com",
        category: "venue",
        instagram_handle: "@happy.handle",
      },
    );
    expect(r.status).toBe(201);
    expect(r.data.entry.instagram_handle).toBe("happy.handle");
  });
});

describe("vendor waitlist — admin list/decide/reopen", () => {
  test("admin list returns the new entry", async () => {
    const adminToken = await bootstrapAdmin();
    await req("POST", "/api/vendors/waitlist", {
      business_name: "ListMe",
      email: "list@me.com",
      category: "dj",
    });
    const r = await req<{ entries: VendorEntry[] }>(
      "GET",
      "/api/admin/vendor-waitlist",
      undefined,
      { token: adminToken },
    );
    expect(r.status).toBe(200);
    expect(r.data.entries.length).toBe(1);
    expect(r.data.entries[0]?.business_name).toBe("ListMe");
    expect(r.data.entries[0]?.status).toBe("new");
  });

  test("decide accepted → status=accepted, then reopen → status=new", async () => {
    const adminToken = await bootstrapAdmin();
    const sub = await req<{ entry: VendorEntry }>("POST", "/api/vendors/waitlist", {
      business_name: "Acme",
      email: "acme@example.com",
      category: "venue",
    });
    const id = sub.data.entry.id;
    const dec = await req<{ entry: VendorEntry }>(
      "POST",
      `/api/admin/vendor-waitlist/${id}/decide`,
      {
        outcome: "accepted",
        subject: "Welcome aboard",
        body: "We'd love to onboard you.",
        notes: "Strong portfolio",
      },
      { token: adminToken },
    );
    expect(dec.status).toBe(200);
    expect(dec.data.entry.status).toBe("accepted");
    expect(dec.data.entry.notes).toBe("Strong portfolio");
    expect(dec.data.entry.sent_subject).toBe("Welcome aboard");

    const re = await req<{ entry: VendorEntry }>(
      "POST",
      `/api/admin/vendor-waitlist/${id}/reopen`,
      {},
      { token: adminToken },
    );
    expect(re.status).toBe(200);
    expect(re.data.entry.status).toBe("new");
  });

  test("decide rejected → status=rejected", async () => {
    const adminToken = await bootstrapAdmin();
    const sub = await req<{ entry: VendorEntry }>("POST", "/api/vendors/waitlist", {
      business_name: "NoFit",
      email: "no@fit.com",
      category: "venue",
    });
    const dec = await req<{ entry: VendorEntry }>(
      "POST",
      `/api/admin/vendor-waitlist/${sub.data.entry.id}/decide`,
      { outcome: "rejected", subject: "Thanks", body: "Not a match.", notes: "" },
      { token: adminToken },
    );
    expect(dec.status).toBe(200);
    expect(dec.data.entry.status).toBe("rejected");
  });

  test("decide under_review → status=under_review", async () => {
    const adminToken = await bootstrapAdmin();
    const sub = await req<{ entry: VendorEntry }>("POST", "/api/vendors/waitlist", {
      business_name: "Pending",
      email: "p@p.com",
      category: "venue",
    });
    const dec = await req<{ entry: VendorEntry }>(
      "POST",
      `/api/admin/vendor-waitlist/${sub.data.entry.id}/decide`,
      {
        outcome: "under_review",
        subject: "Looking deeper",
        body: "We'll be in touch.",
        notes: "",
      },
      { token: adminToken },
    );
    expect(dec.status).toBe(200);
    expect(dec.data.entry.status).toBe("under_review");
  });

  test("decide — invalid outcome → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const sub = await req<{ entry: VendorEntry }>("POST", "/api/vendors/waitlist", {
      business_name: "Bad",
      email: "bad@x.com",
      category: "venue",
    });
    const r = await req(
      "POST",
      `/api/admin/vendor-waitlist/${sub.data.entry.id}/decide`,
      { outcome: "made_up", subject: "x", body: "y", notes: "" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("decide — missing subject → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const sub = await req<{ entry: VendorEntry }>("POST", "/api/vendors/waitlist", {
      business_name: "NoSub",
      email: "n@x.com",
      category: "venue",
    });
    const r = await req(
      "POST",
      `/api/admin/vendor-waitlist/${sub.data.entry.id}/decide`,
      { outcome: "accepted", body: "x", notes: "" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("decide — missing body → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const sub = await req<{ entry: VendorEntry }>("POST", "/api/vendors/waitlist", {
      business_name: "NoBody",
      email: "n2@x.com",
      category: "venue",
    });
    const r = await req(
      "POST",
      `/api/admin/vendor-waitlist/${sub.data.entry.id}/decide`,
      { outcome: "accepted", subject: "x", notes: "" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("decide — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/vendor-waitlist/99999/decide",
      { outcome: "accepted", subject: "x", body: "y", notes: "" },
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("decide — bad id → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/vendor-waitlist/abc/decide",
      { outcome: "accepted", subject: "x", body: "y", notes: "" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("reopen — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/vendor-waitlist/99999/reopen",
      {},
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Category 6 — Feedback (public submit + admin list/status/delete).
// ────────────────────────────────────────────────────────────────────────────

interface FeedbackRow {
  id: number;
  message: string | null;
  status: string;
  source: string;
  context: string | null;
  user_id: number | null;
  user_email: string | null;
}

describe("feedback — public submit", () => {
  test("anonymous POST is accepted with a message", async () => {
    wipeAll();
    const r = await req("POST", "/api/feedback", { message: "Hi I'm new!" });
    expect(r.status).toBe(200);
  });

  test("anonymous POST accepted with rating only", async () => {
    wipeAll();
    const r = await req("POST", "/api/feedback", { rating: 8 });
    expect(r.status).toBe(200);
  });

  test("anonymous POST accepted with monthly_value_ft only", async () => {
    wipeAll();
    const r = await req("POST", "/api/feedback", { monthly_value_ft: 1500 });
    expect(r.status).toBe(200);
  });

  test("POST with no payload at all → 400", async () => {
    wipeAll();
    const r = await req("POST", "/api/feedback", {});
    expect(r.status).toBe(400);
  });

  test("POST with rating out of range → 400", async () => {
    wipeAll();
    const r = await req("POST", "/api/feedback", { rating: 99 });
    expect(r.status).toBe(400);
  });

  test("POST with bad from_email → 400", async () => {
    wipeAll();
    const r = await req("POST", "/api/feedback", {
      message: "hi",
      from_email: "garbage",
    });
    expect(r.status).toBe(400);
  });

  test("app-source POST persists the in-app context path", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("POST", "/api/feedback", {
      source: "app",
      context: "/app/media",
      message: "Photo gallery feels slow.",
    });
    expect(r.status).toBe(200);
    const list = await req<{ entries: FeedbackRow[] }>("GET", "/api/admin/feedback", undefined, {
      token: adminToken,
    });
    const entry = list.data.entries.find((e) => e.message === "Photo gallery feels slow.");
    expect(entry?.source).toBe("app");
    expect(entry?.context).toBe("/app/media");
  });

  test("landing-source POST drops any context the client tries to attach", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("POST", "/api/feedback", {
      source: "landing",
      context: "/app/media",
      message: "Landing should not carry a context.",
    });
    expect(r.status).toBe(200);
    const list = await req<{ entries: FeedbackRow[] }>("GET", "/api/admin/feedback", undefined, {
      token: adminToken,
    });
    const entry = list.data.entries.find(
      (e) => e.message === "Landing should not carry a context.",
    );
    expect(entry?.source).toBe("landing");
    expect(entry?.context).toBeNull();
  });
});

describe("feedback — admin list/status/delete", () => {
  test("admin list returns both submitted entries", async () => {
    const adminToken = await bootstrapAdmin();
    await req("POST", "/api/feedback", { message: "first" });
    await req("POST", "/api/feedback", { message: "second" });
    const list = await req<{ entries: FeedbackRow[] }>("GET", "/api/admin/feedback", undefined, {
      token: adminToken,
    });
    expect(list.status).toBe(200);
    expect(list.data.entries.length).toBe(2);
    // Ordering is `ORDER BY created_at DESC` — but in tests both rows can land
    // in the same millisecond, so we only assert presence. The integration
    // tests over real-world timestamps cover the ordering separately.
    const messages = list.data.entries.map((e) => e.message);
    expect(messages).toContain("first");
    expect(messages).toContain("second");
  });

  test("admin can move status new → reviewed → fixed → rejected", async () => {
    const adminToken = await bootstrapAdmin();
    await req("POST", "/api/feedback", { message: "moving" });
    const list = await req<{ entries: FeedbackRow[] }>("GET", "/api/admin/feedback", undefined, {
      token: adminToken,
    });
    const id = list.data.entries[0]!.id;
    for (const status of ["reviewed", "fixed", "rejected"] as const) {
      const r = await req<{ entry: FeedbackRow }>(
        "PATCH",
        `/api/admin/feedback/${id}/status`,
        { status },
        { token: adminToken },
      );
      expect(r.status).toBe(200);
      expect(r.data.entry.status).toBe(status);
    }
  });

  test("admin PATCH status — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "PATCH",
      "/api/admin/feedback/99999/status",
      { status: "reviewed" },
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("admin PATCH status — bad id → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "PATCH",
      "/api/admin/feedback/abc/status",
      { status: "read" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("admin PATCH status — invalid status string → 400", async () => {
    const adminToken = await bootstrapAdmin();
    await req("POST", "/api/feedback", { message: "x" });
    const list = await req<{ entries: FeedbackRow[] }>("GET", "/api/admin/feedback", undefined, {
      token: adminToken,
    });
    const id = list.data.entries[0]!.id;
    const r = await req(
      "PATCH",
      `/api/admin/feedback/${id}/status`,
      { status: "wat" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("admin DELETE — hard-removes the row", async () => {
    const adminToken = await bootstrapAdmin();
    await req("POST", "/api/feedback", { message: "delete me" });
    const list = await req<{ entries: FeedbackRow[] }>("GET", "/api/admin/feedback", undefined, {
      token: adminToken,
    });
    const id = list.data.entries[0]!.id;
    const del = await req("DELETE", `/api/admin/feedback/${id}`, undefined, {
      token: adminToken,
    });
    expect(del.status).toBe(200);
    const after = await req<{ entries: FeedbackRow[] }>("GET", "/api/admin/feedback", undefined, {
      token: adminToken,
    });
    expect(after.data.entries.length).toBe(0);
  });

  test("admin DELETE — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("DELETE", "/api/admin/feedback/99999", undefined, { token: adminToken });
    expect(r.status).toBe(404);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Category 7 — Supplier taxonomy (public read + admin CRUD).
// ────────────────────────────────────────────────────────────────────────────

interface GroupRow {
  id: number;
  slug: string;
  label_hu: string;
  label_en: string;
  sort_order: number;
}

interface CategoryRow extends GroupRow {
  group_id: number;
  budget_category: string;
}

interface TaxonomyResp {
  groups: Array<GroupRow & { categories: CategoryRow[] }>;
}

describe("supplier taxonomy — admin groups CRUD", () => {
  test("public GET returns the seeded 9 groups", async () => {
    wipeAll();
    const r = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    expect(r.status).toBe(200);
    expect(r.data.groups.length).toBe(9);
  });

  test("admin POST create group — happy path", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req<{ group: GroupRow }>(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "new_group", label_hu: "Új", label_en: "New" },
      { token: adminToken },
    );
    expect(r.status).toBe(201);
    expect(r.data.group.slug).toBe("new_group");
    expect(r.data.group.label_hu).toBe("Új");
  });

  test("admin POST create group — duplicate slug → 409", async () => {
    const adminToken = await bootstrapAdmin();
    await req(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "dup_group", label_hu: "X", label_en: "X" },
      { token: adminToken },
    );
    const r = await req(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "dup_group", label_hu: "Y", label_en: "Y" },
      { token: adminToken },
    );
    expect(r.status).toBe(409);
  });

  test("admin POST create group — invalid slug shape → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "Bad Slug!", label_hu: "x", label_en: "x" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("admin POST create group — missing label_hu → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "missing_label", label_en: "X" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("admin PATCH group — preserves untouched fields", async () => {
    const adminToken = await bootstrapAdmin();
    const created = await req<{ group: GroupRow }>(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "patch_target", label_hu: "PHU", label_en: "PEN" },
      { token: adminToken },
    );
    const patched = await req<{ group: GroupRow }>(
      "PATCH",
      `/api/admin/supplier-groups/${created.data.group.id}`,
      { label_hu: "PHU2" },
      { token: adminToken },
    );
    expect(patched.status).toBe(200);
    expect(patched.data.group.label_hu).toBe("PHU2");
    expect(patched.data.group.label_en).toBe("PEN"); // unchanged
    expect(patched.data.group.slug).toBe("patch_target"); // unchanged
  });

  test("admin PATCH group — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "PATCH",
      "/api/admin/supplier-groups/99999",
      { label_hu: "X" },
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("admin DELETE group — refuses while categories remain → 409", async () => {
    const adminToken = await bootstrapAdmin();
    // Pull a seeded group id (any one — they all have categories).
    const tax = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    const seededId = tax.data.groups[0]!.id;
    const r = await req("DELETE", `/api/admin/supplier-groups/${seededId}`, undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(409);
  });

  test("admin DELETE group — succeeds on an empty group", async () => {
    const adminToken = await bootstrapAdmin();
    const created = await req<{ group: GroupRow }>(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "empty_group", label_hu: "X", label_en: "X" },
      { token: adminToken },
    );
    const r = await req(
      "DELETE",
      `/api/admin/supplier-groups/${created.data.group.id}`,
      undefined,
      { token: adminToken },
    );
    expect(r.status).toBe(200);
  });

  test("admin DELETE group — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("DELETE", "/api/admin/supplier-groups/99999", undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(404);
  });
});

describe("supplier taxonomy — admin categories CRUD", () => {
  test("admin POST create category — happy path", async () => {
    const adminToken = await bootstrapAdmin();
    const tax = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    const groupId = tax.data.groups[0]!.id;
    const r = await req<{ category: CategoryRow }>(
      "POST",
      "/api/admin/supplier-categories",
      {
        group_id: groupId,
        slug: "new_cat",
        label_hu: "Új kat",
        label_en: "New cat",
      },
      { token: adminToken },
    );
    expect(r.status).toBe(201);
    expect(r.data.category.slug).toBe("new_cat");
    expect(r.data.category.group_id).toBe(groupId);
  });

  test("admin POST create category — duplicate slug → 409", async () => {
    const adminToken = await bootstrapAdmin();
    const tax = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    const groupId = tax.data.groups[0]!.id;
    await req(
      "POST",
      "/api/admin/supplier-categories",
      { group_id: groupId, slug: "dup_cat", label_hu: "x", label_en: "x" },
      { token: adminToken },
    );
    const r = await req(
      "POST",
      "/api/admin/supplier-categories",
      { group_id: groupId, slug: "dup_cat", label_hu: "y", label_en: "y" },
      { token: adminToken },
    );
    expect(r.status).toBe(409);
  });

  test("admin POST create category — missing group_id → 400", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/supplier-categories",
      { slug: "no_gid", label_hu: "x", label_en: "x" },
      { token: adminToken },
    );
    expect(r.status).toBe(400);
  });

  test("admin POST create category — unknown group_id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "POST",
      "/api/admin/supplier-categories",
      { group_id: 99999, slug: "ghost_cat", label_hu: "x", label_en: "x" },
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("admin PATCH category — preserves untouched fields", async () => {
    const adminToken = await bootstrapAdmin();
    const tax = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    const groupId = tax.data.groups[0]!.id;
    const created = await req<{ category: CategoryRow }>(
      "POST",
      "/api/admin/supplier-categories",
      {
        group_id: groupId,
        slug: "patch_cat",
        label_hu: "CHU",
        label_en: "CEN",
        budget_category: "venue",
      },
      { token: adminToken },
    );
    const patched = await req<{ category: CategoryRow }>(
      "PATCH",
      `/api/admin/supplier-categories/${created.data.category.id}`,
      { label_hu: "CHU2" },
      { token: adminToken },
    );
    expect(patched.status).toBe(200);
    expect(patched.data.category.label_hu).toBe("CHU2");
    expect(patched.data.category.label_en).toBe("CEN");
    expect(patched.data.category.slug).toBe("patch_cat");
    expect(patched.data.category.budget_category).toBe("venue");
  });

  test("admin PATCH category — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req(
      "PATCH",
      "/api/admin/supplier-categories/99999",
      { label_hu: "X" },
      { token: adminToken },
    );
    expect(r.status).toBe(404);
  });

  test("admin DELETE category — refuses while active community suppliers reference it → 409", async () => {
    const adminToken = await bootstrapAdmin();
    const { token } = await bootstrapCouple("supref@weddly.test");
    await insertSupplierAwaitingReview(token); // category=venue
    // Find the seeded `venue` category id.
    const tax = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    const venueCat = tax.data.groups.flatMap((g) => g.categories).find((c) => c.slug === "venue");
    expect(venueCat).toBeDefined();
    const r = await req("DELETE", `/api/admin/supplier-categories/${venueCat!.id}`, undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(409);
  });

  test("admin DELETE category — succeeds when nothing references it", async () => {
    const adminToken = await bootstrapAdmin();
    const tax = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    const groupId = tax.data.groups[0]!.id;
    const created = await req<{ category: CategoryRow }>(
      "POST",
      "/api/admin/supplier-categories",
      {
        group_id: groupId,
        slug: "deletable_cat",
        label_hu: "X",
        label_en: "X",
      },
      { token: adminToken },
    );
    const del = await req(
      "DELETE",
      `/api/admin/supplier-categories/${created.data.category.id}`,
      undefined,
      { token: adminToken },
    );
    expect(del.status).toBe(200);
  });

  test("admin DELETE category — unknown id → 404", async () => {
    const adminToken = await bootstrapAdmin();
    const r = await req("DELETE", "/api/admin/supplier-categories/99999", undefined, {
      token: adminToken,
    });
    expect(r.status).toBe(404);
  });

  test("admin mutations propagate to the public taxonomy endpoint", async () => {
    const adminToken = await bootstrapAdmin();
    const before = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    const beforeCount = before.data.groups.length;
    await req(
      "POST",
      "/api/admin/supplier-groups",
      { slug: "publish_test", label_hu: "Publish", label_en: "Publish" },
      { token: adminToken },
    );
    const after = await req<TaxonomyResp>("GET", "/api/supplier-categories");
    expect(after.data.groups.length).toBe(beforeCount + 1);
    expect(after.data.groups.some((g) => g.slug === "publish_test")).toBe(true);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// Purged tombstones must never reach the admin user list. A purge scrubs the
// row but keeps it (FK target for audit_log + couples) and NULLs couple_id, so
// without an explicit filter every deleted user reappears forever as
// "Purged user" under "Munkaterület nélküli felhasználók".
// ────────────────────────────────────────────────────────────────────────────
describe("admin user list — purged tombstones", () => {
  test("a purged orphan is hidden from the user list", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "to-purge@weddly.test",
      password: "supersafe123",
      full_name: "Doomed",
    });
    const userId = reg.data.user.id;

    const before = await req<{ users: { id: number }[] }>("GET", "/api/admin/users", undefined, {
      token: adminToken,
    });
    expect(before.data.users.some((u) => u.id === userId)).toBe(true);

    purgeOneUser(userId);

    const after = await req<{ users: { id: number; email: string }[] }>(
      "GET",
      "/api/admin/users",
      undefined,
      { token: adminToken },
    );
    expect(after.data.users.some((u) => u.id === userId)).toBe(false);
    expect(after.data.users.some((u) => u.email.endsWith("@purged.local"))).toBe(false);
    // The admin themselves must survive the filter — proves the new WHERE
    // clause didn't over-match (the OR-precedence trap).
    expect(after.data.users.some((u) => u.email === "admin@test.test")).toBe(true);
  });

  test("resend-verify refuses a purged user", async () => {
    const adminToken = await bootstrapAdmin();
    const reg = await registerAndVerify({
      email: "purged-resend@weddly.test",
      password: "supersafe123",
      full_name: "Doomed",
    });
    const userId = reg.data.user.id;
    // Purge never resets verified_email, so this row still looks "resendable" —
    // without the guard we'd mail a fresh link to deleted-N@purged.local.
    purgeOneUser(userId);

    const r = await req(
      "POST",
      `/api/admin/users/${userId}/resend-verify`,
      {},
      {
        token: adminToken,
      },
    );
    expect(r.status).toBe(400);
  });
});

// Reference to addAdmin to satisfy "unused" lint if Bun-test ever flags it.
// Kept exported as part of the module surface for sibling test files.
void addAdmin;
