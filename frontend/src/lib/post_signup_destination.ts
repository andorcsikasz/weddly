// Where a new account should land once it has finished signing up.
//
// The anonymous vendor page ends every visit in a sign-up CTA, and a CTA that
// drops the visitor on the generic dashboard after email verification and
// onboarding has thrown away the one thing they told us: which vendor they came
// for. This remembers that vendor's internal page across the whole sign-up
// (register, verify email, onboarding) and hands it back exactly once.
//
// localStorage rather than a query string because the trip crosses an email
// link and a wizard; a query param would have to be threaded through both. The
// cost is that it does not follow a visitor who opens the verification link on
// another device, who simply lands on /app like everybody else did before.
//
// The destination is an ALLOWLIST of three shapes (an internal vendor page, the
// /camera non-Weddly start page with its guest tier, and a partner invite link
// /invite/<token>), re-checked on read:
// anything else that ends up in storage is ignored, so this can never become
// an open redirect.
//
// The camera start page is the one destination that must be taken BEFORE the
// onboarding wizard rather than after it: that visitor asked for a camera-only
// account, so walking them through the planner set-up first would be exactly
// what they opted out of (see takeCameraStartDestination).

const KEY = "weddly.post_signup_destination";

/** Long enough to cover a sign-up that is finished the next day; matches the
 *  pending-signup TTL, after which the verification link is dead anyway. */
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

const VENDOR_PAGE = /^\/app\/suppliers\/[A-Za-z0-9][A-Za-z0-9._~%-]{0,119}$/;
// A tryout code rides along too (an admin's shared /camera/start?code=… link
// has to survive sign-up), in exactly the shape the backend accepts a code.
const CAMERA_START =
  /^\/camera\/start(\?cap=\d{1,3}(&code=[A-Z0-9-]{4,32})?|\?code=[A-Z0-9-]{4,32})?$/;
// A partner invite. Tokens are 48 hex characters (generateInviteToken); the
// class is wider so a future token format does not silently stop working.
const INVITE = /^\/invite\/[A-Za-z0-9_-]{16,128}$/;

export function isSafeDestination(path: unknown): path is string {
  return (
    typeof path === "string" &&
    (VENDOR_PAGE.test(path) || CAMERA_START.test(path) || INVITE.test(path))
  );
}

/** The remembered partner invite, cleared as it is read. Any other remembered
 *  destination is left in place for whichever hand-off owns it. Used by the
 *  verify step and the onboarding wizard, so an invited person reaches the
 *  accept page instead of creating a workspace of their own. */
export function takeInviteDestination(now: number = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof parsed.path !== "string" || !INVITE.test(parsed.path)) return null;
    localStorage.removeItem(KEY);
    if (typeof parsed.at !== "number" || now - parsed.at > TTL_MS) return null;
    return parsed.path;
  } catch {
    return null;
  }
}

/** True for the /camera/start shape the backend accepts (tier and code optional). */
export function isCameraStartPath(path: unknown): path is string {
  return typeof path === "string" && CAMERA_START.test(path);
}

/** The remembered camera start page WITHOUT clearing it, for screens that must
 *  look like the camera before the hand-off happens (the verify step). */
export function peekCameraStartDestination(now: number = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof parsed.path !== "string" || !CAMERA_START.test(parsed.path)) return null;
    if (typeof parsed.at !== "number" || now - parsed.at > TTL_MS) return null;
    return parsed.path;
  } catch {
    return null;
  }
}

/** The remembered camera start page, cleared as it is read; any other
 *  remembered destination is left in place for the wizard's own hand-off. */
export function takeCameraStartDestination(now: number = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof parsed.path !== "string" || !CAMERA_START.test(parsed.path)) return null;
    localStorage.removeItem(KEY);
    if (typeof parsed.at !== "number" || now - parsed.at > TTL_MS) return null;
    return parsed.path;
  } catch {
    return null;
  }
}

/** Drops whatever is remembered, so a visitor who chose a full Weddly account
 *  is not later sent back to the camera page by a stale choice. */
export function forgetDestination(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* blocked storage holds nothing to forget */
  }
}

export function rememberDestination(path: string, now: number = Date.now()): void {
  if (!isSafeDestination(path)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ path, at: now }));
  } catch {
    /* private mode or blocked storage: the visitor lands on /app instead */
  }
}

/** The remembered destination, cleared as it is read. Null when there is none,
 *  it has expired, or what is stored is not a shape we would ever have written. */
export function takeDestination(now: number = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return null;
    localStorage.removeItem(KEY);
    const parsed = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof parsed.at !== "number" || now - parsed.at > TTL_MS) return null;
    return isSafeDestination(parsed.path) ? parsed.path : null;
  } catch {
    return null;
  }
}
