import type { SubscriptionStatus } from "@shared/billing";
import type { AdminCoupleView, AdminEmailLogEntry, AdminUserView } from "@shared/types";
import { formatActiveDuration, formatLastActive, intlLocale } from "../lib/format";
import {
  Bird,
  Briefcase,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  DollarSign,
  EllipsisVertical,
  Flag,
  FlagOff,
  FlaskConical,
  Gem,
  Gift,
  Heart,
  History,
  Hourglass,
  KeyRound,
  Layers,
  Mail,
  MailCheck,
  MessageSquare,
  RefreshCw,
  Search,
  Store,
  Trash2,
  User,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SupplierCategory } from "@shared/suppliers";
import {
  AdminEmptyState,
  AdminFilterChip,
  AdminPageHeader,
  AdminSectionHeader,
  Pill,
} from "../components/admin";
import { ConvertToVendorDialog } from "../components/ConvertToVendorDialog";
import { FlagUserDialog } from "../components/FlagUserDialog";
import { Skeleton, useConfirm, useEntryPrompt, useToast } from "../components/ui";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { adminUserApi } from "../lib/endpoints";
import { type Locale, useT } from "../lib/i18n";

/** `created_at` is Unix milliseconds (see backend/src/db.ts `now()`). Mirrors
 *  the formatter on AdminSuppliersPage so the admin pages render dates
 *  identically (e.g. "2026. máj. 12."). */
function formatDate(unixMs: number, locale: Locale): string {
  const d = new Date(unixMs);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(intlLocale(locale), {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(d);
}

/** Calendar days between today and `unixMs`, both floored to local midnight, so
 *  a 7-day deadline set yesterday reads "6" today rather than holding at 7 for
 *  a full 24h. Math.round absorbs the ±1h DST wobble; never negative, since the
 *  hourly sweep clears the row on the next tick past the deadline. */
function daysLeftUntil(unixMs: number): number {
  return Math.max(
    0,
    Math.round(
      (new Date(unixMs).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) /
        (24 * 60 * 60 * 1000),
    ),
  );
}

/** Collapses the six raw subscription statuses into the four buckets an admin
 *  actually filters by — mirrors renderBillingPill's own grouping so the
 *  filter chips never disagree with the pill shown on the row. */
type BillingFilterBucket = "trialing" | "founding" | "paying" | "lapsed";
const BILLING_FILTER_BUCKETS: readonly BillingFilterBucket[] = [
  "trialing",
  "founding",
  "paying",
  "lapsed",
];
function billingFilterBucket(s: SubscriptionStatus): BillingFilterBucket {
  if (s === "trialing") return "trialing";
  if (s === "founding") return "founding";
  if (s === "active" || s === "past_due") return "paying";
  return "lapsed"; // canceled | none
}

type AccountTypeFilterBucket = "admin" | "vendor" | "planner";
const ACCOUNT_TYPE_FILTER_BUCKETS: readonly AccountTypeFilterBucket[] = [
  "admin",
  "vendor",
  "planner",
];

/** How many days of inactivity a row must clear to match — 0 means "any". */
const INACTIVITY_DAY_OPTIONS = [0, 7, 14, 30, 60] as const;

/** Calendar days since `lastSeenAt`, or +Infinity when nobody has ever been
 *  seen — so a never-active row always clears an inactivity threshold rather
 *  than being excluded by a null check. */
function daysSinceSeen(lastSeenAt: number | null): number {
  if (lastSeenAt == null) return Number.POSITIVE_INFINITY;
  return Math.floor((Date.now() - lastSeenAt) / (24 * 60 * 60 * 1000));
}

function toggleInSet<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function workspaceLabel(c: AdminCoupleView): string {
  if (c.display_name && c.display_name.trim()) return c.display_name;
  const a = c.bride_name?.trim();
  const b = c.groom_name?.trim();
  if (a && b) return `${a} & ${b}`;
  return a || b || `#${c.id}`;
}

export interface ResolvedAdminWorkspaceMember {
  partner: AdminCoupleView["partners"][number];
  /** Full admin user data is absent for account types intentionally filtered
   * from /api/admin/users. Identity still comes from the couple projection. */
  user: AdminUserView | null;
}

/** The couple endpoint is the source of truth for workspace membership. The
 * users endpoint is only an enrichment/action source and deliberately omits
 * real vendor/planner accounts, so a failed lookup must never erase identity. */
export function resolveAdminWorkspaceMembers(
  c: AdminCoupleView,
  userById: ReadonlyMap<number, AdminUserView>,
): ResolvedAdminWorkspaceMember[] {
  return c.partners
    .filter((p) => p.email && !p.email.endsWith("@purged.local"))
    .map((partner) => ({ partner, user: userById.get(partner.id) ?? null }));
}

/** One row inside the per-user action menu — icon + label, optional trailing
 *  badge for an already-done state (e.g. "sent this session"). Pure
 *  presentation; the menu itself owns open/close. */
function AdminRowMenuItem({
  icon,
  label,
  onClick,
  disabled,
  tone = "default",
  trailing,
}: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  tone?: "default" | "danger" | "success";
  trailing?: ReactNode;
}) {
  const toneClass =
    tone === "danger"
      ? "text-blush-700 dark:text-blush-300"
      : tone === "success"
        ? "text-sage-700 dark:text-sage-300"
        : "text-ink-700 dark:text-paper-100";
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      disabled={disabled}
      className={`flex min-h-tap w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm ${toneClass} hover:bg-paper-100 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent dark:hover:bg-umber-700`}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {trailing}
    </button>
  );
}

export default function AdminUsersPage() {
  const { t, locale } = useT();
  const { user: currentAdmin } = useAuth();
  const toast = useToast();
  const promptEntry = useEntryPrompt();
  const confirm = useConfirm();
  const [users, setUsers] = useState<AdminUserView[]>([]);
  const [couples, setCouples] = useState<AdminCoupleView[]>([]);
  const [loading, setLoading] = useState(true);

  // Track which users the admin has already seen. On mount we read the
  // timestamp of the previous visit (or fall back to 48h ago on first open)
  // and immediately stamp the current visit so the next open won't re-highlight
  // anything seen today.
  const NEW_SEEN_KEY = "weddly.admin.users_last_seen";
  // pageLoadTime is captured once at mount and used to enforce the 30-minute
  // green window: a user only shows as new if they joined since the last visit
  // AND within 30 minutes of this page load.
  const [pageLoadTime] = useState<number>(() => Date.now());
  const [newThreshold] = useState<number>(() => {
    const stored = localStorage.getItem(NEW_SEEN_KEY);
    return stored ? Number(stored) : Date.now() - 48 * 60 * 60 * 1000;
  });
  useEffect(() => {
    localStorage.setItem(NEW_SEEN_KEY, String(Date.now()));
  }, []);
  const isNew = (createdAt: number) =>
    createdAt > newThreshold && createdAt > pageLoadTime - 30 * 60 * 1000;
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [resendEmailPending, setResendEmailPending] = useState(false);
  const [verifySentIds, setVerifySentIds] = useState<Set<number>>(new Set());
  // Per-row action menu — one trigger button, everything else behind it.
  // Portal-rendered to document.body rather than positioned relative to the
  // trigger: the workspace table sits inside an `overflow-x-auto` wrapper,
  // and per the CSS spec an unset overflow-y on a box whose overflow-x isn't
  // `visible` computes to `auto`, not `visible` — so a menu anchored to a row
  // near the bottom of a long list would be clipped by the table's own
  // bottom edge instead of floating over the page. The panel's position is a
  // snapshot of the trigger's viewport rect taken at open time; a scroll or
  // resize invalidates that snapshot, so both just close the menu rather than
  // trying to track a moving target. At most one row's menu is open at a
  // time, so one trigger ref + one panel ref (reassigned to whichever row is
  // open) are enough to tell an outside click from one inside either part.
  const [actionsMenuUserId, setActionsMenuUserId] = useState<number | null>(null);
  // `top` XOR `bottom` — whichever side of the trigger had more room at open
  // time. `maxHeight` is the ACTUAL remaining space in that direction, so the
  // panel caps its own height and scrolls internally rather than ever running
  // past the viewport edge (the fallback that made "flip" necessary in the
  // first place: a trigger near the bottom of a long, scrolled page has very
  // little room below it).
  const [actionsMenuPos, setActionsMenuPos] = useState<{
    top?: number;
    bottom?: number;
    right: number;
    maxHeight: number;
  } | null>(null);
  const actionsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const actionsPanelRef = useRef<HTMLDivElement | null>(null);
  const closeActionsMenu = () => {
    setActionsMenuUserId(null);
    setActionsMenuPos(null);
  };
  useEffect(() => {
    if (actionsMenuUserId == null) return;
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (actionsTriggerRef.current?.contains(target)) return;
      if (actionsPanelRef.current?.contains(target)) return;
      closeActionsMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      closeActionsMenu();
      actionsTriggerRef.current?.focus();
    };
    const onViewportChange = () => closeActionsMenu();
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onViewportChange, { capture: true, passive: true });
    window.addEventListener("resize", onViewportChange);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onViewportChange, { capture: true });
      window.removeEventListener("resize", onViewportChange);
    };
  }, [actionsMenuUserId]);
  // Solo-workspace "nudge partner invite" — local pending state for the
  // button spinner. The "already sent" check reads couples.invite_partner_reminded_at
  // off the AdminCoupleView so a refresh keeps the sage Mail+Check state.
  const [remindPendingCoupleId, setRemindPendingCoupleId] = useState<number | null>(null);
  const [askPausePendingCoupleId, setAskPausePendingCoupleId] = useState<number | null>(null);

  // Email log panel — shows the last N email_log rows for a user so admin
  // can verify delivery of account_flagged / welcome_verify etc.
  const [emailLogUserId, setEmailLogUserId] = useState<number | null>(null);
  const [emailLog, setEmailLog] = useState<AdminEmailLogEntry[]>([]);
  const [emailLogLoading, setEmailLogLoading] = useState(false);
  const [resendFlagPending, setResendFlagPending] = useState<number | null>(null);

  async function onOpenEmailLog(u: AdminUserView) {
    if (emailLogUserId === u.id) {
      setEmailLogUserId(null);
      return;
    }
    setEmailLogUserId(u.id);
    setEmailLogLoading(true);
    try {
      const r = await adminUserApi.listEmails(u.id);
      setEmailLog(r.emails);
    } catch {
      setEmailLog([]);
    } finally {
      setEmailLogLoading(false);
    }
  }

  async function onResendFlagEmail(u: AdminUserView) {
    setResendFlagPending(u.id);
    try {
      await adminUserApi.resendFlagEmail(u.id);
      toast.success(t("admin.resend_flag_email_success"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setResendFlagPending(null);
    }
  }

  // Sticky client-side search across name / email / workspace id / slug.
  // We keep the raw input separate from the debounced query so typing stays
  // responsive (no re-filter on every keystroke when the list is large) but
  // the search input itself is fully controlled. 150ms feels snappy without
  // burning re-renders on each character — same pacing as the supplier
  // directory filter.
  const [searchInput, setSearchInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  useEffect(() => {
    const handle = window.setTimeout(() => setSearchQuery(searchInput.trim().toLowerCase()), 150);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  // Facet filters — narrow every list below (workspaces, orphans, demo) the
  // same additive way the search box does, so e.g. "unverified" + "inactive
  // 30+ days" can be combined instead of hand-scanning every section. Each
  // facet ANDs into the row's match; a multi-select facet (billing, account
  // type) ORs within itself. Chip-filter pattern shared with the
  // suppliers/waitlist admin pages (AdminFilterChip).
  const [billingFilter, setBillingFilter] = useState<Set<BillingFilterBucket>>(new Set());
  const [verifiedFilter, setVerifiedFilter] = useState<"all" | "verified" | "unverified">("all");
  const [flaggedOnlyFilter, setFlaggedOnlyFilter] = useState(false);
  const [accountTypeFilter, setAccountTypeFilter] = useState<Set<AccountTypeFilterBucket>>(
    new Set(),
  );
  const [inactivityDays, setInactivityDays] = useState<number>(0);

  const hasActiveFacetFilters =
    billingFilter.size > 0 ||
    verifiedFilter !== "all" ||
    flaggedOnlyFilter ||
    accountTypeFilter.size > 0 ||
    inactivityDays > 0;
  const activeFacetFilterCount =
    billingFilter.size +
    (verifiedFilter !== "all" ? 1 : 0) +
    (flaggedOnlyFilter ? 1 : 0) +
    accountTypeFilter.size +
    (inactivityDays > 0 ? 1 : 0);
  // Single flag for "the view is currently narrowed" — text or facets, same
  // consequence everywhere it's read: force sections open, hide the manual
  // fold controls, suppress the new-signups digest, drive the empty state.
  const isFiltering = searchQuery !== "" || hasActiveFacetFilters;
  function clearFacetFilters() {
    setBillingFilter(new Set());
    setVerifiedFilter("all");
    setFlaggedOnlyFilter(false);
    setAccountTypeFilter(new Set());
    setInactivityDays(0);
  }
  function clearAllFilters() {
    setSearchInput("");
    setSearchQuery("");
    clearFacetFilters();
  }

  // Collapsed-by-default demo summary. Real couples win the above-the-fold
  // real estate; the demo list opens on demand. Stays collapsed across
  // re-fetches because the state is component-local — that's intentional,
  // an admin who opened it expects it to stay open while triaging.
  const [demoOpen, setDemoOpen] = useState(false);
  // Same collapsed-by-default treatment for the beta-tester bucket — the
  // team's own test workspaces live below the real-couple list.
  const [betaOpen, setBetaOpen] = useState(false);
  const [flaggedOpen, setFlaggedOpen] = useState(true);
  // The three real-signup lists (paired couples, solo workspaces, orphan
  // users) are each collapsible. They open by default — they're the page's
  // primary content — but an admin triaging a long list can fold the ones
  // they're not working. An active search force-opens all three (see the
  // `*ListOpen` derivations below) so matches never hide behind a fold.
  const [couplesOpen, setCouplesOpen] = useState(true);
  const [soloOpen, setSoloOpen] = useState(true);
  // Married is the graduated set — collapsed by default so the active couples
  // stay front and centre.
  const [marriedOpen, setMarriedOpen] = useState(false);
  const [orphansOpen, setOrphansOpen] = useState(true);

  type WorkspaceSortKey =
    | "id"
    | "name"
    | "members"
    | "wedding_date"
    | "created_at"
    | "last_seen_at"
    | "total_active_seconds";
  const [sortKey, setSortKey] = useState<WorkspaceSortKey>("id");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  function toggleSort(key: WorkspaceSortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "last_seen_at" || key === "wedding_date" ? "asc" : "asc");
    }
  }

  function sortCouples(list: AdminCoupleView[]): AdminCoupleView[] {
    const sign = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sortKey) {
        case "id":
          return (a.id - b.id) * sign;
        case "name":
          return workspaceLabel(a).localeCompare(workspaceLabel(b), "hu") * sign;
        case "members": {
          const aCount = resolveAdminWorkspaceMembers(a, userById).length;
          const bCount = resolveAdminWorkspaceMembers(b, userById).length;
          return (aCount - bCount) * sign;
        }
        case "wedding_date": {
          const aD = a.wedding_date ?? "9999-99-99";
          const bD = b.wedding_date ?? "9999-99-99";
          return aD.localeCompare(bD) * sign;
        }
        case "created_at":
          return (a.created_at - b.created_at) * sign;
        case "last_seen_at": {
          const aTs = a.last_seen_at ?? 0;
          const bTs = b.last_seen_at ?? 0;
          return (aTs - bTs) * sign;
        }
        case "total_active_seconds":
          return (a.total_active_seconds - b.total_active_seconds) * sign;
        default:
          return 0;
      }
    });
  }

  useEffect(() => {
    let cancelled = false;
    Promise.all([adminUserApi.listUsers(), adminUserApi.listCouples()])
      .then(([u, c]) => {
        if (cancelled) return;
        setUsers(u.users);
        setCouples(c.couples);
      })
      .catch((e) => {
        if (cancelled) return;
        toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [toast, t]);

  // Split rows into "in a workspace" vs "orphan" so each couple collapses
  // into a single line (members listed inside) instead of one row per user.
  const userById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
  // Orphans = real registered users with no workspace yet. Demo vendors/planners
  // are also workspace-less (demo-…@demo.weddly.local, no couples row), but they
  // must NOT pool with real signups — they'd inflate the orphan list AND the
  // "new sign-ups" digest/count. Pull them out here so both fall away, then
  // surface them separately in the Demo section below.
  const orphans = useMemo(() => users.filter((u) => u.couple_id == null && !u.is_demo), [users]);
  const demoOrphans = useMemo(() => users.filter((u) => u.couple_id == null && u.is_demo), [users]);
  // Demo vendors and demo planners, split so the admin can tell the two demo
  // kinds apart at a glance (alongside demo couples, which live in demoCouples).
  const demoVendors = useMemo(
    () =>
      demoOrphans
        .filter((u) => u.account_type === "vendor")
        .sort((a, b) => b.created_at - a.created_at),
    [demoOrphans],
  );
  const demoPlanners = useMemo(
    () =>
      demoOrphans
        .filter((u) => u.account_type === "planner")
        .sort((a, b) => b.created_at - a.created_at),
    [demoOrphans],
  );
  // Couples flagged "deleting" are already-purged tombstones (PII scrubbed,
  // row kept for audit retention). Hide them from the main list — the hourly
  // purge sweep finalises any residue automatically, so there's nothing for an
  // admin to act on here.
  const visibleCouples = useMemo(() => couples.filter((c) => c.status !== "deleting"), [couples]);
  // Demo workspaces ("try Shrek & Fiona") are seeded by the landing-page
  // flow; keep them out of the real-couple list so the admin overview
  // reflects actual signups, but surface them in their own section below.
  // Beta-tester workspaces ("just my testers") are pulled into their own
  // collapsible section so the real-couple count reflects actual signups, not
  // the team's own test accounts. Demo wins over beta when a row is both.
  const realCouples = useMemo(
    () => visibleCouples.filter((c) => !c.is_demo && !c.is_beta_tester),
    [visibleCouples],
  );
  const betaCouples = useMemo(
    () => visibleCouples.filter((c) => !c.is_demo && c.is_beta_tester),
    [visibleCouples],
  );
  const flaggedCouples = useMemo(
    () =>
      visibleCouples.filter(
        (c) => !c.is_demo && c.partners.some((p) => userById.get(p.id)?.active_flag != null),
      ),
    [visibleCouples, userById],
  );
  const demoCouples = useMemo(() => visibleCouples.filter((c) => c.is_demo), [visibleCouples]);
  const foundingCouples = useMemo(
    () => visibleCouples.filter((c) => !c.is_demo && c.billing.is_founding_member),
    [visibleCouples],
  );

  // ── Owner grouping ────────────────────────────────────────────────────────
  // Every real workspace grouped by its owner so ONE person appears exactly
  // once: their FIRST (oldest) workspace is the anchor, any additional events
  // they spun up band underneath it with an "×N" pill. Keyed by owner_user_id
  // (the owner-role member, resolved server-side); a workspace with no
  // resolvable owner keys on its own id so it never merges into someone else's
  // group. Ordered oldest-first, so workspaces[0] is the primary — the same
  // "first workspace" the billing verdict is anchored to server-side.
  interface OwnerGroup {
    key: string;
    ownerId: number | null;
    workspaces: AdminCoupleView[];
    primary: AdminCoupleView;
    /** Primary has both partners present → the group lives in "Páros"; else
     *  "Egyedüli". Additional events are always solo and nest either way. */
    paired: boolean;
  }
  const ownerGroups = useMemo<OwnerGroup[]>(() => {
    const byOwner = new Map<string, AdminCoupleView[]>();
    for (const c of realCouples) {
      const key = c.owner_user_id != null ? `u${c.owner_user_id}` : `c${c.id}`;
      const bucket = byOwner.get(key);
      if (bucket) bucket.push(c);
      else byOwner.set(key, [c]);
    }
    const groups: OwnerGroup[] = [];
    for (const [key, items] of byOwner) {
      const workspaces = [...items].sort((a, b) => a.created_at - b.created_at || a.id - b.id);
      const primary = workspaces[0];
      if (!primary) continue;
      const paired = resolveAdminWorkspaceMembers(primary, userById).length >= 2;
      groups.push({ key, ownerId: primary.owner_user_id, workspaces, primary, paired });
    }
    return groups;
  }, [realCouples, userById]);

  // Wedding day already behind them → the "Married" segment, split out of the
  // active Couple/Solo lists so the admin sees who's still planning vs already
  // wed. Keyed off the primary (main) workspace's date; `en-CA` yields a local
  // 'YYYY-MM-DD', and ISO date strings compare lexicographically, so `<` works.
  const todayIso = new Date().toLocaleDateString("en-CA");
  const isMarried = (g: OwnerGroup): boolean =>
    g.primary.wedding_date != null && g.primary.wedding_date < todayIso;

  // Order groups by their primary using the active workspace sort, so bands and
  // single cards interleave in the same order the columns are sorted by.
  function sortGroups(groups: OwnerGroup[]): OwnerGroup[] {
    const order = new Map(sortCouples(groups.map((g) => g.primary)).map((c, i) => [c.id, i]));
    return [...groups].sort(
      (a, b) => (order.get(a.primary.id) ?? 0) - (order.get(b.primary.id) ?? 0),
    );
  }
  // Keep an owner group whenever ANY of its workspaces matches the search —
  // and keep the group whole (primary + all extras) so the collapsed one-row
  // card always shows the primary as context, with the matched extra listed
  // beneath it. Groups with no match at all drop out.
  function filterGroupsForDisplay(groups: OwnerGroup[]): OwnerGroup[] {
    if (!isFiltering) return groups;
    return groups.filter((g) => g.workspaces.some(coupleMatches));
  }
  // Demo activity in the last 24h — drives the collapsed summary headline so
  // a glance tells the admin whether the bucket is hot. Covers all three demo
  // kinds: couples + demo vendors + demo planners.
  const demoRecent24h = useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const fresh = (ts: number | null) => ts != null && ts >= cutoff;
    return (
      demoCouples.filter((c) => fresh(c.last_seen_at)).length +
      demoOrphans.filter((u) => fresh(u.last_seen_at)).length
    );
  }, [demoCouples, demoOrphans]);
  // Total demo accounts across every kind — drives the section header count.
  const demoTotal = demoCouples.length + demoOrphans.length;

  // "Not yet seen" bucket — every real signup created since the admin's last
  // visit (the localStorage watermark read into `newThreshold` at mount). These
  // rows ALSO live in their own sections below; this is just a category-free
  // digest pinned to the top so a returning admin sees what's new at a glance.
  // Demo + beta are excluded (realCouples already drops them) so the digest
  // reflects actual signups. Newest first.
  // A "new registration" is a new OWNER, not a new workspace: key on the
  // group's PRIMARY (first workspace) so an existing owner spinning up an extra
  // event doesn't re-surface here. Newest owner first.
  const unseenGroups = useMemo(
    () =>
      ownerGroups
        .filter((g) => g.primary.created_at > newThreshold)
        .sort((a, b) => b.primary.created_at - a.primary.created_at),
    [ownerGroups, newThreshold],
  );
  const unseenOrphans = useMemo(
    () =>
      orphans
        .filter((u) => u.created_at > newThreshold)
        .sort((a, b) => b.created_at - a.created_at),
    [orphans, newThreshold],
  );
  const unseenCount = unseenGroups.length + unseenOrphans.length;

  // Display codes are positional, not the raw DB id: real signups get a
  // gap-free 5-digit sequence ("00001"…) while demo workspaces get a separate
  // D-prefixed 4-digit one ("D0001"…). Seeding a demo (or any non-signup row)
  // no longer punches a gap into the real-couple numbering. Ordered by id
  // ascending = signup order, so "00001" is the very first couple. Counted
  // over visibleCouples — deleting tombstones are hidden, so they don't
  // reserve a number.
  const displayCodeById = useMemo(() => {
    const map = new Map<number, string>();
    const byIdAsc = (a: AdminCoupleView, b: AdminCoupleView) => a.id - b.id;
    visibleCouples
      .filter((c) => !c.is_demo)
      .sort(byIdAsc)
      .forEach((c, i) => map.set(c.id, String(i + 1).padStart(5, "0")));
    visibleCouples
      .filter((c) => c.is_demo)
      .sort(byIdAsc)
      .forEach((c, i) => map.set(c.id, `D${String(i + 1).padStart(4, "0")}`));
    return map;
  }, [visibleCouples]);
  const workspaceId = (c: AdminCoupleView): string =>
    displayCodeById.get(c.id) ?? String(c.id).padStart(5, "0");

  // ── Search predicates ───────────────────────────────────────────────────
  // Match the workspace by id (padded code), slug, display name, bride/groom
  // names, and every member's name + email. Match orphans by their own name +
  // email. The query is already lower-cased + trimmed in the debounced state.
  function matchesQuery(haystacks: (string | null | undefined)[], q: string): boolean {
    if (q === "") return true;
    for (const raw of haystacks) {
      if (!raw) continue;
      if (raw.toLowerCase().includes(q)) return true;
    }
    return false;
  }
  function coupleTextMatches(c: AdminCoupleView): boolean {
    if (searchQuery === "") return true;
    const members = c.partners
      .map((p) => userById.get(p.id))
      .filter((u): u is AdminUserView => u != null);
    const memberFields: string[] = [];
    for (const m of members) {
      memberFields.push(m.full_name, m.email);
    }
    for (const p of c.partners) {
      memberFields.push(p.full_name, p.email);
    }
    return matchesQuery(
      [c.display_name, c.slug, c.bride_name, c.groom_name, workspaceId(c), ...memberFields],
      searchQuery,
    );
  }
  function orphanTextMatches(u: AdminUserView): boolean {
    if (searchQuery === "") return true;
    return matchesQuery([u.full_name, u.email], searchQuery);
  }
  // ── Facet predicates ────────────────────────────────────────────────────
  // Billing has no meaning for a workspace-less account, so an active billing
  // filter excludes every orphan/demo user outright rather than ignoring it.
  function facetMatchesUser(u: AdminUserView): boolean {
    if (billingFilter.size > 0) return false;
    if (verifiedFilter === "verified" && !u.verified_email) return false;
    if (verifiedFilter === "unverified" && u.verified_email) return false;
    if (flaggedOnlyFilter && u.active_flag == null) return false;
    if (accountTypeFilter.size > 0) {
      const matchesType =
        (accountTypeFilter.has("admin") && u.is_admin) ||
        (accountTypeFilter.has("vendor") && u.account_type === "vendor") ||
        (accountTypeFilter.has("planner") && u.account_type === "planner");
      if (!matchesType) return false;
    }
    if (inactivityDays > 0 && daysSinceSeen(u.last_seen_at) < inactivityDays) return false;
    return true;
  }
  // Billing + inactivity read off the workspace itself; verified/flagged/
  // account-type match if ANY resolvable member qualifies, so filtering for
  // "unverified" surfaces a workspace where one partner hasn't clicked yet.
  function facetMatchesCouple(c: AdminCoupleView): boolean {
    if (
      billingFilter.size > 0 &&
      !billingFilter.has(billingFilterBucket(c.billing.subscription_status))
    )
      return false;
    if (inactivityDays > 0 && daysSinceSeen(c.last_seen_at) < inactivityDays) return false;
    if (verifiedFilter !== "all" || flaggedOnlyFilter || accountTypeFilter.size > 0) {
      const members = resolveAdminWorkspaceMembers(c, userById);
      const anyMemberMatches = members.some(({ user }) => {
        if (!user) return false;
        if (verifiedFilter === "verified" && !user.verified_email) return false;
        if (verifiedFilter === "unverified" && user.verified_email) return false;
        if (flaggedOnlyFilter && user.active_flag == null) return false;
        if (accountTypeFilter.size > 0) {
          const matchesType =
            (accountTypeFilter.has("admin") && user.is_admin) ||
            (accountTypeFilter.has("vendor") && user.account_type === "vendor") ||
            (accountTypeFilter.has("planner") && user.account_type === "planner");
          if (!matchesType) return false;
        }
        return true;
      });
      if (!anyMemberMatches) return false;
    }
    return true;
  }
  function coupleMatches(c: AdminCoupleView): boolean {
    return coupleTextMatches(c) && facetMatchesCouple(c);
  }
  function orphanMatches(u: AdminUserView): boolean {
    return orphanTextMatches(u) && facetMatchesUser(u);
  }

  // coupleMatches/orphanMatches close over searchQuery + userById + the facet
  // filter states; every dep array below lists them so a facet-only change
  // (no search text) still recomputes the memo.
  const filteredRealCouples = useMemo(
    () => (!isFiltering ? realCouples : realCouples.filter(coupleMatches)),
    [
      realCouples,
      searchQuery,
      userById,
      billingFilter,
      verifiedFilter,
      flaggedOnlyFilter,
      accountTypeFilter,
      inactivityDays,
    ],
  );
  const filteredBetaCouples = useMemo(
    () => (!isFiltering ? betaCouples : betaCouples.filter(coupleMatches)),
    [
      betaCouples,
      searchQuery,
      userById,
      billingFilter,
      verifiedFilter,
      flaggedOnlyFilter,
      accountTypeFilter,
      inactivityDays,
    ],
  );
  const filteredFlaggedCouples = useMemo(
    () => (!isFiltering ? flaggedCouples : flaggedCouples.filter(coupleMatches)),
    [
      flaggedCouples,
      searchQuery,
      userById,
      billingFilter,
      verifiedFilter,
      flaggedOnlyFilter,
      accountTypeFilter,
      inactivityDays,
    ],
  );
  // Owner groups split into pairs (primary has both partners) vs solo (primary
  // is a one-member workspace), search-filtered and sorted for display. An
  // owner's additional solo events nest under the PRIMARY's section wherever it
  // lives, so a paired-primary owner never also shows up as a loose solo card.
  // Married graduates out of BOTH pair + solo lists (a solo whose wedding passed
  // is married too), into its own section, so the Couple/Solo lists only ever
  // show couples still in the run-up.
  const groupFilterDeps = [
    ownerGroups,
    searchQuery,
    userById,
    sortKey,
    sortDir,
    todayIso,
    billingFilter,
    verifiedFilter,
    flaggedOnlyFilter,
    accountTypeFilter,
    inactivityDays,
  ] as const;
  const marriedGroups = useMemo(
    () => sortGroups(filterGroupsForDisplay(ownerGroups.filter(isMarried))),
    groupFilterDeps,
  );
  const pairedGroups = useMemo(
    () => sortGroups(filterGroupsForDisplay(ownerGroups.filter((g) => g.paired && !isMarried(g)))),
    groupFilterDeps,
  );
  const soloGroups = useMemo(
    () => sortGroups(filterGroupsForDisplay(ownerGroups.filter((g) => !g.paired && !isMarried(g)))),
    groupFilterDeps,
  );
  // Header stat counts are per-OWNER (one card each), computed over the full
  // unfiltered set so the top-of-page tally stays stable while searching.
  const totalMarried = useMemo(() => ownerGroups.filter(isMarried).length, [ownerGroups, todayIso]);
  const totalCouplePairs = useMemo(
    () => ownerGroups.filter((g) => g.paired && !isMarried(g)).length,
    [ownerGroups, todayIso],
  );
  const totalSoloWorkspaces = useMemo(
    () => ownerGroups.filter((g) => !g.paired && !isMarried(g)).length,
    [ownerGroups, todayIso],
  );
  const orphanFilterDeps = [
    searchQuery,
    billingFilter,
    verifiedFilter,
    flaggedOnlyFilter,
    accountTypeFilter,
    inactivityDays,
  ] as const;
  const filteredOrphans = useMemo(
    () => (!isFiltering ? orphans : orphans.filter(orphanMatches)),
    [orphans, ...orphanFilterDeps],
  );
  // Demo accounts are the only place a demo vendor/planner is listed (they're
  // filtered out of the dedicated admin Vendors/Planners pages), so the Demo
  // section stays filterable — otherwise filtering for a demo account by name
  // or facet would turn up nothing.
  const filteredDemoCouples = useMemo(
    () => (!isFiltering ? demoCouples : demoCouples.filter(coupleMatches)),
    [demoCouples, userById, ...orphanFilterDeps],
  );
  const filteredDemoVendors = useMemo(
    () => (!isFiltering ? demoVendors : demoVendors.filter(orphanMatches)),
    [demoVendors, ...orphanFilterDeps],
  );
  const filteredDemoPlanners = useMemo(
    () => (!isFiltering ? demoPlanners : demoPlanners.filter(orphanMatches)),
    [demoPlanners, ...orphanFilterDeps],
  );
  const filteredDemoTotal =
    filteredDemoCouples.length + filteredDemoVendors.length + filteredDemoPlanners.length;
  // Auto-expand while filtering (search or facets) so matches never hide
  // behind a fold; the fold toggle itself is suppressed then (see below).
  const betaListOpen = betaOpen || isFiltering;
  const flaggedListOpen = flaggedOpen || isFiltering;
  const couplesListOpen = couplesOpen || isFiltering;
  const soloListOpen = soloOpen || isFiltering;
  const marriedListOpen = marriedOpen || isFiltering;
  const orphansListOpen = orphansOpen || isFiltering;
  const demoListOpen = demoOpen || isFiltering;
  const totalFilteredHits =
    filteredRealCouples.length +
    filteredBetaCouples.length +
    filteredOrphans.length +
    filteredDemoTotal;

  async function onResendVerify(u: AdminUserView) {
    setPendingId(u.id);
    try {
      const r = await adminUserApi.resendVerify(u.id);
      if (r.already_verified) {
        toast.success(t("admin.resend_verify_already"));
        setUsers((cur) => cur.map((x) => (x.id === u.id ? { ...x, verified_email: true } : x)));
      } else {
        toast.success(t("admin.resend_verify_sent"));
        setVerifySentIds((prev) => {
          const next = new Set(prev);
          next.add(u.id);
          return next;
        });
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setPendingId(null);
    }
  }

  async function onSendPasswordReset(u: AdminUserView) {
    setPendingId(u.id);
    try {
      const r = await adminUserApi.sendPasswordReset(u.id);
      toast.success(
        r.outcome === "google_only_notified"
          ? t("admin.send_password_reset_google_only")
          : t("admin.send_password_reset_sent"),
      );
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setPendingId(null);
    }
  }

  /** The one gap the per-row buttons can't close: a search that matches no
   *  user or couple at all. If the query itself looks like an email, offer to
   *  resend verification to it directly — covers a registration that's still
   *  sitting in pending_signups (no users row yet, so it can never appear as
   *  a row above) as well as a plain typo'd search. */
  async function onResendVerifyByEmail(email: string) {
    setResendEmailPending(true);
    try {
      const r = await adminUserApi.resendVerifyByEmail(email);
      if (r.outcome === "not_found") {
        toast.error(t("admin.resend_verify_email_not_found"));
      } else if (r.outcome === "already_verified") {
        toast.success(t("admin.resend_verify_already"));
      } else {
        toast.success(t("admin.resend_verify_sent"));
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setResendEmailPending(false);
    }
  }

  async function onDelete(u: AdminUserView) {
    if (currentAdmin && u.id === currentAdmin.id) {
      toast.error(t("admin.delete_user_cannot_self"));
      return;
    }
    const phrase = t("admin.delete_user_confirm_phrase");
    const result = await promptEntry({
      title: `${t("admin.delete_user_confirm_title")}: ${u.email}`,
      label: t("admin.delete_user_confirm_label"),
      placeholder: t("admin.delete_user_confirm_placeholder"),
      helperText: t("admin.delete_user_confirm_help"),
      confirmLabel: t("admin.delete_user"),
      cancelLabel: t("common.cancel"),
      validate: (v) =>
        v.trim().toLowerCase() === phrase.toLowerCase()
          ? null
          : t("admin.delete_user_confirm_mismatch"),
    });
    if (result === null) return;
    const ok = await confirm({
      title: t("admin.delete_user_confirm_title"),
      body: u.email,
      confirmLabel: t("admin.delete_user"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setPendingId(u.id);
    try {
      await adminUserApi.remove(u.id);
      // Server `purgeOneUser` either scrubs the user PII (orphan) or purges
      // the whole couple workspace. Re-fetch to surface the new state — too
      // many invariants to patch in-place reliably.
      const [u2, c2] = await Promise.all([adminUserApi.listUsers(), adminUserApi.listCouples()]);
      setUsers(u2.users);
      setCouples(c2.couples);
      toast.success(t("admin.delete_user_success"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setPendingId(null);
    }
  }

  // The flag flow uses a dedicated dialog (template chips + textarea)
  // instead of the generic single-input prompt, so we manage the open
  // state + target here. `flagTarget` is the AdminUserView we're acting
  // on; `flagPending` flips while the request is in flight.
  const [flagTarget, setFlagTarget] = useState<AdminUserView | null>(null);
  const [flagPending, setFlagPending] = useState(false);

  function onFlag(u: AdminUserView) {
    if (currentAdmin && u.id === currentAdmin.id) {
      toast.error(t("admin.flag_cannot_self"));
      return;
    }
    setFlagTarget(u);
  }

  async function onFlagConfirm(reason: string) {
    if (!flagTarget) return;
    const target = flagTarget;
    setFlagPending(true);
    setPendingId(target.id);
    try {
      const r = await adminUserApi.flag(target.id, reason);
      if (r.user) setUsers((cur) => cur.map((x) => (x.id === target.id ? r.user! : x)));
      toast.success(t("admin.flag_user_success"));
      setFlagTarget(null);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setFlagPending(false);
      setPendingId(null);
    }
  }

  // "Channel over to vendor" flow — a dedicated dialog collects the business
  // name + supplier category, then converts the account server-side. The user
  // leaves this couples-oriented list and lands on Szolgáltatók, so we refetch
  // both lists on success rather than patching in place.
  const [convertTarget, setConvertTarget] = useState<AdminUserView | null>(null);
  const [convertPending, setConvertPending] = useState(false);

  function onConvertToVendor(u: AdminUserView) {
    setConvertTarget(u);
  }

  async function onConvertConfirm(body: {
    business_name: string;
    category: SupplierCategory;
    custom_category?: string;
  }) {
    if (!convertTarget) return;
    const target = convertTarget;
    setConvertPending(true);
    setPendingId(target.id);
    try {
      await adminUserApi.convertToVendor(target.id, body);
      const [u2, c2] = await Promise.all([adminUserApi.listUsers(), adminUserApi.listCouples()]);
      setUsers(u2.users);
      setCouples(c2.couples);
      toast.success(t("admin.convert_vendor_success"));
      setConvertTarget(null);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setConvertPending(false);
      setPendingId(null);
    }
  }

  async function onUnflag(u: AdminUserView) {
    const note = await promptEntry({
      title: t("admin.unflag_user_title"),
      label: t("admin.unflag_user_label"),
      placeholder: t("admin.unflag_user_placeholder"),
      helperText: t("admin.unflag_user_help"),
      confirmLabel: t("admin.unflag_user_clear"),
      cancelLabel: t("common.cancel"),
      // Note is optional — accept empty.
      validate: () => null,
    });
    if (note === null) return;
    setPendingId(u.id);
    try {
      const r = await adminUserApi.unflag(u.id, note.trim());
      if (r.user) setUsers((cur) => cur.map((x) => (x.id === u.id ? r.user! : x)));
      toast.success(t("admin.unflag_user_success"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setPendingId(null);
    }
  }

  // Mark / unmark a beta tester. Non-destructive — just a label — so there's
  // no confirm dialog. Because the workspace may hop between the real-couple
  // and beta sections, we refetch couples after the toggle rather than trying
  // to recompute `is_beta_tester` on the couple locally.
  async function onSetBeta(u: AdminUserView, beta: boolean) {
    setPendingId(u.id);
    try {
      const r = await adminUserApi.setBetaTester(u.id, beta);
      if (r.user) setUsers((cur) => cur.map((x) => (x.id === u.id ? r.user! : x)));
      const c2 = await adminUserApi.listCouples();
      setCouples(c2.couples);
      toast.success(beta ? t("admin.beta_set_success") : t("admin.beta_unset_success"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setPendingId(null);
    }
  }

  async function onRemindInvitePartner(c: AdminCoupleView) {
    const ok = await confirm({
      title: t("admin.remind_invite_partner_confirm_title"),
      body: t("admin.remind_invite_partner_confirm_body", { workspace: workspaceLabel(c) }),
      confirmLabel: t("admin.remind_invite_partner_confirm"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    setRemindPendingCoupleId(c.id);
    try {
      const r = await adminUserApi.remindInvitePartner(c.id);
      // Persist the stamp into the local couples cache so the row's
      // sage Mail+Check state survives the rest of this session without
      // a re-fetch; a hard refresh re-reads it from the server.
      setCouples((cur) =>
        cur.map((x) => (x.id === c.id ? { ...x, invite_partner_reminded_at: r.reminded_at } : x)),
      );
      toast.success(t("admin.remind_invite_partner_success"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setRemindPendingCoupleId(null);
    }
  }

  /** Ask a departed couple what was actually missing for them. Confirmed rather
   *  than one-click: it is one shot per departure, and the recipient has
   *  already told us they are leaving. */
  async function onAskPauseFeedback(c: AdminCoupleView) {
    const ok = await confirm({
      title: t("admin.ask_pause_feedback_confirm_title"),
      body: t("admin.ask_pause_feedback_confirm_body", { workspace: workspaceLabel(c) }),
      confirmLabel: t("admin.ask_pause_feedback_confirm"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    setAskPausePendingCoupleId(c.id);
    try {
      const r = await adminUserApi.askPauseFeedback(c.id);
      // Same reason as the partner reminder above: fold the stamp into the
      // local cache so the row shows "asked" for the rest of the session.
      setCouples((cur) =>
        cur.map((x) =>
          x.id === c.id && x.pause
            ? { ...x, pause: { ...x.pause, feedback_asked_at: r.asked_at } }
            : x,
        ),
      );
      toast.success(t("admin.ask_pause_feedback_success"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setAskPausePendingCoupleId(null);
    }
  }

  async function onToggleFree(c: AdminCoupleView) {
    const isFree = c.billing.subscription_status === "founding";
    const ok = await confirm({
      title: isFree ? t("admin.revoke_free_confirm_title") : t("admin.grant_free_confirm_title"),
      body: isFree
        ? t("admin.revoke_free_confirm_body", { workspace: workspaceLabel(c) })
        : t("admin.grant_free_confirm_body", { workspace: workspaceLabel(c) }),
      confirmLabel: isFree ? t("admin.revoke_free") : t("admin.grant_free"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    try {
      const r = isFree ? await adminUserApi.revokeFree(c.id) : await adminUserApi.grantFree(c.id);
      setCouples((cur) => cur.map((x) => (x.id === c.id ? r.couple : x)));
      toast.success(isFree ? t("admin.revoke_free_success") : t("admin.grant_free_success"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Compact billing badge so the admin can see at a glance who's free. Free
   *  workspaces (founding / admin-comped) carry no pill — the green gift frame
   *  on the left already marks them, so the "free" tag is redundant. */
  function renderBillingPill(c: AdminCoupleView) {
    const s = c.billing.subscription_status;
    if (s === "founding") return null;
    if (s === "trialing") return <Pill tone="paper">{t("admin.billing_trial")}</Pill>;
    if (s === "active" || s === "past_due")
      return <Pill tone="violet">{t("admin.billing_paying")}</Pill>;
    return <Pill tone="blush">{t("admin.billing_lapsed")}</Pill>;
  }

  /** Pay-or-not marker shown right of the gift icon: green dollar + check for a
   *  paying subscriber, red X for anyone not subscribed. Free (founding)
   *  workspaces show nothing — the green gift frame already conveys "free". */
  function renderPaymentStatus(c: AdminCoupleView) {
    const s = c.billing.subscription_status;
    if (s === "founding") return null;
    if (s === "active" || s === "past_due") {
      return (
        <span
          className="relative inline-flex items-center text-sage-600 dark:text-sage-300"
          title={t("admin.billing_paying")}
          aria-label={t("admin.billing_paying")}
        >
          <DollarSign size={14} aria-hidden />
          <span className="pointer-events-none absolute -right-1 -bottom-1 inline-flex h-3 w-3 items-center justify-center rounded-full bg-sage-500 text-paper-50 ring-1 ring-paper-50 dark:ring-umber-900">
            <Check size={8} strokeWidth={3} aria-hidden />
          </span>
        </span>
      );
    }
    // On trial: its own amber hourglass so it reads as "time-limited, not paying
    // yet" rather than the red X of a lapsed/never-subscribed workspace.
    if (s === "trialing") {
      return (
        <span
          className="inline-flex items-center text-amber-600 dark:text-amber-300"
          title={t("admin.billing_trial")}
          aria-label={t("admin.billing_trial")}
        >
          <Hourglass size={14} aria-hidden />
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center text-blush-600 dark:text-blush-300"
        title={t("admin.billing_not_subscribed")}
        aria-label={t("admin.billing_not_subscribed")}
      >
        <X size={14} strokeWidth={2.5} aria-hidden />
      </span>
    );
  }

  function renderUserInfo(u: AdminUserView, opts: { showLastActive?: boolean } = {}) {
    const flag = u.active_flag;
    const flagDaysLeft = flag ? daysLeftUntil(flag.scheduled_delete_at) : 0;
    return (
      <div className="flex min-w-0 flex-col gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-medium text-neutral-900 dark:text-paper-50">{u.full_name}</span>
          <span className="min-w-0 truncate text-xs text-neutral-500 dark:text-umber-300">
            {u.email}
          </span>
          {u.is_admin && (
            <Pill tone="violet" srLabel={t("admin.badge_admin")}>
              {t("admin.badge_admin")}
            </Pill>
          )}
          {u.account_type === "vendor" && (
            <Pill tone="ink" icon={<Store size={11} aria-hidden />}>
              {t("admin.badge_vendor")}
            </Pill>
          )}
          {u.account_type === "planner" && (
            <Pill tone="ink" icon={<Briefcase size={11} aria-hidden />}>
              {t("admin.badge_planner")}
            </Pill>
          )}
          {u.is_demo && <Pill tone="muted">{t("admin.demo_badge")}</Pill>}
          {u.status === "suspended" && (
            <Pill tone="muted" srLabel={t("admin.badge_suspended")}>
              {t("admin.badge_suspended")}
            </Pill>
          )}
          {!u.verified_email && <Pill tone="muted">{t("admin.badge_unverified")}</Pill>}
          {flag && (
            <span
              title={flag.reason}
              aria-label={t("admin.flag_badge_days_left", { n: flagDaysLeft })}
              className="inline-flex items-center gap-0.5 text-blush-600 dark:text-blush-300"
            >
              <Flag size={12} aria-hidden />
              {u.activity.prior_flag_count > 0 && (
                <span className="text-[10px] font-semibold leading-none">
                  {u.activity.prior_flag_count + 1}
                </span>
              )}
            </span>
          )}
          {u.activity.prior_flag_count > 0 && (
            <span
              title={t("admin.activity_prior_flags_tooltip", { n: u.activity.prior_flag_count })}
            >
              <Pill tone="paper" icon={<Flag size={11} aria-hidden />}>
                {u.activity.prior_flag_count}
              </Pill>
            </span>
          )}
          {opts.showLastActive && (
            <span className="text-[11px] text-neutral-500 dark:text-umber-300">
              {t("admin.table_workspace_last_active")}:{" "}
              {formatLastActive(u.last_seen_at, locale, t)}
            </span>
          )}
          {opts.showLastActive && (
            <span
              className="text-[11px] text-neutral-500 dark:text-umber-300"
              title={t("admin.total_time_tooltip")}
            >
              {t("admin.table_workspace_total_time")}:{" "}
              {formatActiveDuration(u.activity.total_active_seconds, t)}
            </span>
          )}
        </div>
        {u.is_beta_tester && (
          <div>
            <Pill tone="sage" icon={<FlaskConical size={11} aria-hidden />}>
              {t("admin.badge_beta")}
            </Pill>
          </div>
        )}
      </div>
    );
  }

  function renderPartnerIdentity(partner: AdminCoupleView["partners"][number]) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-medium text-neutral-900 dark:text-paper-50">{partner.full_name}</span>
        <span className="min-w-0 truncate text-xs text-neutral-500 dark:text-umber-300">
          {partner.email}
        </span>
        {/* This member was channelled to a real vendor/planner account after
            joining — the workspace is preserved (non-destructive) but they're
            no longer a couple, so say so rather than render them like an
            active partner. Matches the badge renderUserInfo shows on the
            Szolgáltatók/Szervezők pages themselves. */}
        {partner.account_type === "vendor" && (
          <Pill tone="ink" icon={<Store size={11} aria-hidden />}>
            {t("admin.badge_vendor")}
          </Pill>
        )}
        {partner.account_type === "planner" && (
          <Pill tone="ink" icon={<Briefcase size={11} aria-hidden />}>
            {t("admin.badge_planner")}
          </Pill>
        )}
      </div>
    );
  }

  /** Right-side per-user action cluster. One trigger button per row —
   *  everything that used to be its own icon now lives behind it, in a
   *  dropdown menu. A tiny status dot on the trigger keeps the one signal
   *  that mattered at a glance (flagged / unverified) without any icons
   *  showing outside the menu. Rendered into the dedicated "MŰVELETEK" grid
   *  column on the workspace list and the orphans table so every row's
   *  trigger lines up in the same column. */
  function renderUserActions(u: AdminUserView, opts: { remindCouple?: AdminCoupleView } = {}) {
    const isSelf = currentAdmin?.id === u.id;
    const isPending = pendingId === u.id;
    const flag = u.active_flag;
    const isMenuOpen = actionsMenuUserId === u.id;
    const dotTone = flag ? "bg-blush-500" : !u.verified_email ? "bg-amber-500" : null;

    return (
      <>
        <button
          ref={isMenuOpen ? actionsTriggerRef : undefined}
          type="button"
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
          aria-label={t("admin.table_admin_actions")}
          onClick={(e) => {
            if (isMenuOpen) {
              closeActionsMenu();
              return;
            }
            const rect = e.currentTarget.getBoundingClientRect();
            const margin = 8;
            const right = Math.max(margin, window.innerWidth - rect.right);
            const spaceBelow = window.innerHeight - rect.bottom - margin;
            const spaceAbove = rect.top - margin;
            // Open downward whenever there's reasonable room, or when there's
            // simply more of it below than above — only flip up when below is
            // both tight AND the worse of the two sides.
            if (spaceBelow >= 160 || spaceBelow >= spaceAbove) {
              setActionsMenuPos({
                top: rect.bottom + 4,
                right,
                maxHeight: Math.max(120, spaceBelow),
              });
            } else {
              setActionsMenuPos({
                bottom: window.innerHeight - rect.top + 4,
                right,
                maxHeight: Math.max(120, spaceAbove),
              });
            }
            setActionsMenuUserId(u.id);
          }}
          className={`btn-ghost btn-sm relative inline-flex min-h-tap min-w-tap items-center justify-center sm:min-h-0 sm:min-w-0${
            isMenuOpen ? " bg-paper-200 dark:bg-umber-800" : ""
          }`}
        >
          <EllipsisVertical size={14} strokeWidth={1.75} aria-hidden />
          {dotTone && (
            <span
              aria-hidden="true"
              className={`pointer-events-none absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full ring-1 ring-paper-50 dark:ring-umber-900 ${dotTone}`}
            />
          )}
        </button>
        {isMenuOpen &&
          actionsMenuPos &&
          createPortal(
            <div
              ref={actionsPanelRef}
              role="menu"
              style={{
                top: actionsMenuPos.top,
                bottom: actionsMenuPos.bottom,
                right: actionsMenuPos.right,
                maxHeight: actionsMenuPos.maxHeight,
              }}
              className="fixed z-50 w-60 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl border border-paper-300 bg-white p-1 shadow-pop dark:border-umber-700 dark:bg-umber-800"
            >
              {opts.remindCouple &&
                (opts.remindCouple.invite_partner_reminded_at != null ? (
                  <AdminRowMenuItem
                    icon={<Mail size={16} strokeWidth={1.75} aria-hidden />}
                    label={t("admin.remind_invite_partner_sent_label")}
                    disabled
                    tone="success"
                    trailing={<Check size={14} strokeWidth={2} aria-hidden />}
                  />
                ) : (
                  <AdminRowMenuItem
                    icon={<Mail size={16} strokeWidth={1.75} aria-hidden />}
                    label={t("admin.remind_invite_partner_aria")}
                    disabled={remindPendingCoupleId === opts.remindCouple.id}
                    onClick={() => {
                      closeActionsMenu();
                      if (opts.remindCouple) onRemindInvitePartner(opts.remindCouple);
                    }}
                  />
                ))}
              {!isSelf && !u.email.endsWith("@purged.local") && (
                <AdminRowMenuItem
                  icon={<KeyRound size={16} strokeWidth={1.75} aria-hidden />}
                  label={t("admin.send_password_reset")}
                  disabled={isPending}
                  onClick={() => {
                    closeActionsMenu();
                    onSendPasswordReset(u);
                  }}
                />
              )}
              {!u.verified_email &&
                (verifySentIds.has(u.id) ? (
                  <AdminRowMenuItem
                    icon={<Mail size={16} strokeWidth={1.75} aria-hidden />}
                    label={t("admin.resend_verify_sent_label")}
                    disabled
                    tone="success"
                    trailing={<Check size={14} strokeWidth={2} aria-hidden />}
                  />
                ) : (
                  <AdminRowMenuItem
                    icon={<Mail size={16} strokeWidth={1.75} aria-hidden />}
                    label={t("admin.resend_verify")}
                    disabled={isPending}
                    onClick={() => {
                      closeActionsMenu();
                      onResendVerify(u);
                    }}
                  />
                ))}
              {!isSelf && (
                <AdminRowMenuItem
                  icon={<FlaskConical size={16} strokeWidth={1.75} aria-hidden />}
                  label={
                    u.is_beta_tester ? t("admin.beta_unset_button") : t("admin.beta_set_button")
                  }
                  tone={u.is_beta_tester ? "success" : "default"}
                  disabled={isPending}
                  onClick={() => {
                    closeActionsMenu();
                    onSetBeta(u, !u.is_beta_tester);
                  }}
                />
              )}
              {!isSelf && !flag && (
                <AdminRowMenuItem
                  icon={<Flag size={16} strokeWidth={1.75} aria-hidden />}
                  label={t("admin.flag_user_button")}
                  disabled={isPending}
                  onClick={() => {
                    closeActionsMenu();
                    onFlag(u);
                  }}
                />
              )}
              {!isSelf && flag && (
                <>
                  <AdminRowMenuItem
                    icon={
                      <RefreshCw
                        size={16}
                        strokeWidth={1.75}
                        aria-hidden
                        className={resendFlagPending === u.id ? "animate-spin" : ""}
                      />
                    }
                    label={t("admin.resend_flag_email_button")}
                    disabled={resendFlagPending === u.id}
                    onClick={() => {
                      closeActionsMenu();
                      onResendFlagEmail(u);
                    }}
                  />
                  <AdminRowMenuItem
                    icon={<FlagOff size={16} strokeWidth={1.75} aria-hidden />}
                    label={t("admin.unflag_user_button")}
                    tone="danger"
                    disabled={isPending}
                    onClick={() => {
                      closeActionsMenu();
                      onUnflag(u);
                    }}
                  />
                </>
              )}
              <AdminRowMenuItem
                icon={<History size={16} strokeWidth={1.75} aria-hidden />}
                label={t("admin.email_log_button")}
                onClick={() => {
                  closeActionsMenu();
                  onOpenEmailLog(u);
                }}
              />
              {!isSelf && !u.is_admin && !u.is_demo && u.account_type === "couple" && (
                <AdminRowMenuItem
                  icon={<Store size={16} strokeWidth={1.75} aria-hidden />}
                  label={t("admin.convert_vendor_button")}
                  disabled={isPending}
                  onClick={() => {
                    closeActionsMenu();
                    onConvertToVendor(u);
                  }}
                />
              )}
              {!isSelf && (
                <>
                  <div className="my-1 h-px bg-paper-200 dark:bg-umber-700" />
                  <AdminRowMenuItem
                    icon={<Trash2 size={16} strokeWidth={1.75} aria-hidden />}
                    label={t("admin.delete_user")}
                    tone="danger"
                    disabled={isPending}
                    onClick={() => {
                      closeActionsMenu();
                      onDelete(u);
                    }}
                  />
                </>
              )}
            </div>,
            document.body,
          )}
      </>
    );
  }

  /** Inner content of one workspace row — id, name, members (info + actions),
   *  created/active dates. Rendered on its own inside a standalone `.admin-card`
   *  (renderCoupleCard) or stacked with siblings inside a shared owner band
   *  (renderOwnerBand), so the two layouts share identical row markup. */
  function renderCoupleCardBody(c: AdminCoupleView) {
    const members = resolveAdminWorkspaceMembers(c, userById);
    const statusLabel = c.status === "paused" ? t("admin.workspace_status_paused") : null;

    // Shared clusters — composed into a 6-column grid on md+ and into a
    // compact stacked layout on phones (where the grid would otherwise turn
    // into six tall, full-width rows with the action icons detached from the
    // member they belong to).
    const idCluster = (
      <div className="flex items-center gap-1.5 whitespace-nowrap">
        <code className="rounded bg-paper-100 dark:bg-umber-700/60 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 dark:text-paper-100">
          {workspaceId(c)}
        </code>
        {/* Early-bird mark: one of the first 200 founding couples. */}
        {!c.is_demo && c.billing.is_founding_member && (
          <span
            title={t("admin.first200_early_bird")}
            aria-label={t("admin.first200_early_bird")}
            className="text-umber-600 dark:text-umber-300"
          >
            <Bird size={14} aria-hidden />
          </span>
        )}
        {/* Grant/revoke free access — gift icon next to the ID. When the
            workspace is free (founding) the gift gets a green frame + white
            icon so it reads as "comped" at a glance; muted otherwise. */}
        {!c.is_demo && (
          <button
            type="button"
            onClick={() => onToggleFree(c)}
            className={`inline-flex items-center rounded-md p-0.5 ${
              c.billing.subscription_status === "founding"
                ? "border border-sage-600 bg-sage-500 text-paper-50 hover:bg-sage-600 dark:border-sage-400 dark:bg-sage-600 dark:hover:bg-sage-500"
                : "text-neutral-400 hover:text-neutral-700 dark:text-umber-400 dark:hover:text-paper-100"
            }`}
            title={
              c.billing.subscription_status === "founding"
                ? t("admin.revoke_free")
                : t("admin.grant_free")
            }
            aria-label={
              c.billing.subscription_status === "founding"
                ? t("admin.revoke_free")
                : t("admin.grant_free")
            }
          >
            <Gift size={14} aria-hidden />
          </button>
        )}
        {!c.is_demo && renderPaymentStatus(c)}
      </div>
    );

    // A paused workspace is on a 30-day delete countdown, so the row says WHY
    // it stopped (the exit dialog's canonical EN reason + the couple's own
    // note), who stopped it, and how long is left before the purge sweep takes
    // it. Without this the admin list only reports the fact of the churn.
    // The reason names a CATEGORY and almost never a note, so the line ends in
    // the one control that can turn it into something actionable: ask them what
    // was missing. One shot per departure, after which the control becomes a
    // date, because "asked, no answer" is itself a thing to know.
    const pauseLine = c.pause ? (
      <p className="mt-0.5 text-[11px] leading-snug text-neutral-500 dark:text-umber-300">
        <span className="text-neutral-700 dark:text-paper-200">
          {c.pause.reason ?? t("admin.pause_reason_none")}
        </span>
        {c.pause.requested_by_name && <> · {c.pause.requested_by_name}</>}
        {" · "}
        {t("admin.pause_purges_in", { n: daysLeftUntil(c.pause.scheduled_delete_at) })}
        {" · "}
        {c.pause.feedback_asked_at ? (
          <span
            className="inline-flex items-center gap-1 text-sage-700 dark:text-sage-300"
            title={t("admin.ask_pause_feedback_sent_at", {
              date: new Date(c.pause.feedback_asked_at).toISOString().slice(0, 10),
            })}
          >
            <MailCheck size={11} aria-hidden />
            {t("admin.ask_pause_feedback_sent")}
          </span>
        ) : (
          <button
            type="button"
            onClick={() => onAskPauseFeedback(c)}
            disabled={askPausePendingCoupleId === c.id}
            className="inline-flex items-center gap-1 underline decoration-dotted underline-offset-2 hover:text-neutral-900 disabled:opacity-50 dark:hover:text-paper-50"
          >
            <MessageSquare size={11} aria-hidden />
            {t("admin.ask_pause_feedback")}
          </button>
        )}
      </p>
    ) : null;

    const nameCluster = (
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-medium text-neutral-900 dark:text-paper-50">
            {workspaceLabel(c)}
          </span>
          {statusLabel && <Pill tone="muted">{statusLabel}</Pill>}
          {!c.is_demo && renderBillingPill(c)}
        </div>
        {pauseLine}
      </div>
    );

    const weddingDateCell = c.wedding_date ? (
      <span className="font-medium text-ink-700 dark:text-paper-200">{c.wedding_date}</span>
    ) : (
      <span className="text-neutral-400 dark:text-umber-500">-</span>
    );

    return (
      <>
        {/* Desktop / tablet: aligned 6-column grid. */}
        <div className="hidden gap-x-4 gap-y-1 md:grid md:grid-cols-[7rem_minmax(0,1fr)_minmax(0,3fr)_6rem_10rem_4.5rem] md:items-center">
          {idCluster}
          {nameCluster}
          <div>
            {members.length === 0 ? (
              <span className="text-xs text-neutral-500 dark:text-umber-300">-</span>
            ) : (
              <ul className="divide-y divide-paper-200/70 dark:divide-umber-700">
                {members.map(({ partner, user }) => (
                  <li key={partner.id} className="py-1 first:pt-0 last:pb-0">
                    {user ? renderUserInfo(user) : renderPartnerIdentity(partner)}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="whitespace-nowrap text-xs text-neutral-500 dark:text-umber-300">
            {weddingDateCell}
          </div>
          <div className="whitespace-nowrap text-xs text-neutral-500 dark:text-umber-300">
            <div>{formatDate(c.created_at, locale)}</div>
            <div className="mt-0.5 text-neutral-500/70 dark:text-umber-300/80">
              {formatLastActive(c.last_seen_at, locale, t)}
            </div>
            <div
              className="mt-0.5 text-neutral-500/70 dark:text-umber-300/80"
              title={t("admin.total_time_tooltip")}
            >
              {formatActiveDuration(c.total_active_seconds, t)}
            </div>
          </div>
          <div>
            {members.length === 0 ? null : (
              <ul className="divide-y divide-paper-200/70 dark:divide-umber-700">
                {members.map(({ partner, user }) => (
                  <li key={partner.id} className="py-1 first:pt-0 last:pb-0">
                    {user
                      ? renderUserActions(user, {
                          remindCouple: members.length === 1 ? c : undefined,
                        })
                      : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Phone: compact stack — id + name on one line, each member's info
            paired with its own action icons, dates collapsed to one row. */}
        <div className="space-y-1.5 md:hidden">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {idCluster}
            {nameCluster}
          </div>
          {members.length > 0 && (
            <ul className="divide-y divide-paper-200/70 dark:divide-umber-700">
              {members.map(({ partner, user }) => (
                <li
                  key={partner.id}
                  className="flex items-start justify-between gap-2 py-1.5 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    {user ? renderUserInfo(user) : renderPartnerIdentity(partner)}
                  </div>
                  {user
                    ? renderUserActions(user, {
                        remindCouple: members.length === 1 ? c : undefined,
                      })
                    : null}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-neutral-500 dark:text-umber-300">
            {weddingDateCell}
            <span className="text-neutral-300 dark:text-umber-600">·</span>
            <span>{formatDate(c.created_at, locale)}</span>
            <span className="text-neutral-500/70 dark:text-umber-300/80">
              {formatLastActive(c.last_seen_at, locale, t)}
            </span>
            <span
              className="text-neutral-500/70 dark:text-umber-300/80"
              title={t("admin.total_time_tooltip")}
            >
              {formatActiveDuration(c.total_active_seconds, t)}
            </span>
          </div>
        </div>

        <div className="px-0.5">
          {members.map(({ user }) => (user ? renderEmailLogPanel(user.id) : null))}
        </div>
      </>
    );
  }

  /** One workspace as a standalone `.admin-card`. Used everywhere a workspace
   *  is NOT part of a same-owner band (couple pairs, beta, flagged, single-solo
   *  owners, the new-signups digest). */
  function renderCoupleCard(c: AdminCoupleView) {
    return (
      <li
        key={c.id}
        className={`admin-card !py-2.5 transition-colors duration-150 hover:bg-paper-100/60 dark:hover:bg-umber-800/60${isNew(c.created_at) ? " bg-sage-50 dark:bg-sage-900/20" : ""}`}
      >
        {renderCoupleCardBody(c)}
      </li>
    );
  }

  /** All of ONE owner's workspaces under a single band (one `.admin-card`): a
   *  header row naming the owner + an "×N" pill, then each workspace as a
   *  divided row keeping its full content + per-workspace actions. So the admin
   *  reads "these N events all belong to hlilla97@gmail.com" at a glance instead
   *  of loose cards. `g.workspaces` is pre-sorted oldest-first. */
  function renderPrimaryWithExtras(g: OwnerGroup) {
    // One row = the owner's PRIMARY (its ID, both members, billing controls,
    // its actions). The additional events are just RECORDED under it: no extra
    // row, no extra ID — a muted chip each (event name + date), with an "×N"
    // pill so the admin sees at a glance that this account runs several events.
    const primary = g.primary;
    const extras = g.workspaces.filter((c) => c.id !== primary.id);
    const n = g.workspaces.length;
    return (
      <li
        key={`owner-${primary.id}`}
        className={`admin-card !py-2.5 transition-colors duration-150 hover:bg-paper-100/60 dark:hover:bg-umber-800/60${isNew(primary.created_at) ? " bg-sage-50 dark:bg-sage-900/20" : ""}`}
      >
        {renderCoupleCardBody(primary)}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-paper-200/70 pt-2 dark:border-umber-700">
          <Pill
            tone="ink"
            icon={<Layers size={11} />}
            srLabel={t("admin.owner_workspaces_title", { n })}
          >
            {t("admin.owner_workspaces_pill", { n })}
          </Pill>
          <span className="eyebrow text-neutral-500 dark:text-umber-300">
            {t("admin.also_events")}
          </span>
          {extras.map((c) => (
            <Pill key={c.id} tone="muted">
              {workspaceLabel(c)}
              {c.wedding_date ? ` · ${c.wedding_date}` : ""}
            </Pill>
          ))}
        </div>
      </li>
    );
  }

  /** Render one owner group: the primary as a single row with any additional
   *  events recorded as chips beneath it (one account = one ID = one row), or a
   *  plain card when the owner has just the one workspace. Shared by the Páros
   *  and Egyedüli sections and the new-signups digest. */
  function renderOwnerGroup(g: OwnerGroup) {
    if (g.workspaces.length > 1) return renderPrimaryWithExtras(g);
    const only = g.workspaces[0];
    return only ? renderCoupleCard(only) : null;
  }

  /** One orphan (no-workspace) user as a card — used by the "new sign-ups"
   *  digest so couples and solo users render as a single uniform card list
   *  there. The orphans section further down keeps its own table layout. */
  function renderOrphanCard(u: AdminUserView) {
    return (
      <li
        key={`new-orphan-${u.id}`}
        className={`admin-card !py-2.5 transition-colors duration-150 hover:bg-paper-100/60 dark:hover:bg-umber-800/60${isNew(u.created_at) ? " bg-sage-50 dark:bg-sage-900/20" : ""}`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">{renderUserInfo(u, { showLastActive: true })}</div>
          {renderUserActions(u)}
        </div>
        {renderEmailLogPanel(u.id)}
      </li>
    );
  }

  /** One demo vendor / demo planner (workspace-less demo account) as a card
   *  for the Demo section. Same layout as an orphan card; the Demo + account
   *  badges are rendered by renderUserInfo, so the three demo kinds stay
   *  visually distinct. Keyed apart from the orphan digest to avoid collisions. */
  function renderDemoUserCard(u: AdminUserView) {
    return (
      <li
        key={`demo-user-${u.id}`}
        className="admin-card !py-2.5 transition-colors duration-150 hover:bg-paper-100/60 dark:hover:bg-umber-800/60"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">{renderUserInfo(u, { showLastActive: true })}</div>
          {renderUserActions(u)}
        </div>
        {renderEmailLogPanel(u.id)}
      </li>
    );
  }

  /** Inline email delivery log for a single user. Shown when the admin
   *  clicks the History icon on a user row. Lets them verify whether
   *  account_flagged / welcome_verify / etc. actually reached the inbox. */
  function renderEmailLogPanel(userId: number) {
    if (emailLogUserId !== userId) return null;
    const statusDot = (s: AdminEmailLogEntry["status"]) => {
      if (s === "sent") return "bg-sage-500";
      if (s === "failed") return "bg-blush-500";
      return "bg-neutral-400";
    };
    return (
      <div className="mt-2 rounded-md border border-paper-200 bg-paper-50 dark:border-umber-700 dark:bg-umber-900/50 text-xs">
        <div className="flex items-center justify-between border-b border-paper-200 dark:border-umber-700 px-3 py-1.5 eyebrow text-neutral-500 dark:text-umber-300">
          <span>{t("admin.email_log_panel_title")}</span>
          {emailLogLoading && (
            <RefreshCw size={11} aria-hidden className="animate-spin text-neutral-400" />
          )}
        </div>
        {!emailLogLoading && emailLog.length === 0 && (
          <p className="px-3 py-2 text-neutral-500 dark:text-umber-400">
            {t("admin.email_log_empty")}
          </p>
        )}
        {!emailLogLoading && emailLog.length > 0 && (
          <ul className="divide-y divide-paper-200 dark:divide-umber-700/60">
            {emailLog.map((e) => (
              <li key={e.id} className="flex items-start gap-2 px-3 py-1.5">
                <span
                  className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${statusDot(e.status)}`}
                  title={e.status}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0">
                    <span className="font-mono text-neutral-700 dark:text-paper-200">{e.kind}</span>
                    <span className="text-neutral-400 dark:text-umber-400">{e.to_email}</span>
                  </div>
                  {e.error && (
                    <p className="mt-0.5 font-mono text-blush-600 dark:text-blush-400 break-all">
                      {e.error}
                    </p>
                  )}
                </div>
                <span className="shrink-0 text-neutral-400 dark:text-umber-500 whitespace-nowrap">
                  {formatDate(e.created_at, locale)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  /** Collapse / expand chevron for a section header's `actions` slot.
   *  Used by the paired-couples, solo and orphan lists so all three fold the
   *  same way; the beta/demo buckets keep their own summary-card toggles. */
  function SectionToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
    return (
      <button
        type="button"
        className="btn-ghost btn-sm inline-flex items-center gap-1"
        onClick={onToggle}
        aria-expanded={open}
      >
        {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        <span>{open ? t("admin.section_hide") : t("admin.section_show")}</span>
      </button>
    );
  }

  // Shared md+ column-label row for the card lists (paired couples + solo).
  // Matches the 5-column grid the cards use so the headers line up exactly.
  function SortIcon({ col }: { col: WorkspaceSortKey }) {
    if (sortKey !== col)
      return <ChevronsUpDown size={11} className="ml-0.5 opacity-40" aria-hidden />;
    return sortDir === "asc" ? (
      <ChevronUp size={11} className="ml-0.5" aria-hidden />
    ) : (
      <ChevronDown size={11} className="ml-0.5" aria-hidden />
    );
  }
  function SortBtn({
    col,
    children,
    className,
  }: {
    col: WorkspaceSortKey;
    children: ReactNode;
    className?: string;
  }) {
    return (
      <button
        type="button"
        onClick={() => toggleSort(col)}
        className={`inline-flex cursor-pointer select-none items-center gap-0 transition-opacity hover:opacity-70 ${className ?? ""}`}
      >
        {children}
        <SortIcon col={col} />
      </button>
    );
  }
  const workspaceColumnHeader = (
    <div className="mb-2 hidden grid-cols-[7rem_minmax(0,1fr)_minmax(0,3fr)_6rem_10rem_4.5rem] gap-4 px-4 eyebrow md:grid">
      <SortBtn col="id">{t("admin.table_workspace_id")}</SortBtn>
      <SortBtn col="name">{t("admin.table_workspace_name")}</SortBtn>
      <SortBtn col="members">{t("admin.table_workspace_members")}</SortBtn>
      <SortBtn col="wedding_date">{t("admin.table_workspace_wedding_date")}</SortBtn>
      <div>
        <SortBtn col="created_at">{t("admin.table_workspace_created")}</SortBtn>
        <div className="mt-0.5">
          <SortBtn col="last_seen_at" className="text-neutral-500/70 dark:text-umber-300/80">
            {t("admin.table_workspace_last_active")}
          </SortBtn>
        </div>
        <div className="mt-0.5">
          <SortBtn
            col="total_active_seconds"
            className="text-neutral-500/70 dark:text-umber-300/80"
          >
            {t("admin.table_workspace_total_time")}
          </SortBtn>
        </div>
      </div>
      <div className="text-right">{t("admin.table_admin_actions")}</div>
    </div>
  );

  return (
    <>
      <AdminPageHeader
        title={t("admin.users_title")}
        subtitle={t("admin.users_sub")}
        actions={
          !loading ? (
            <div className="flex divide-x divide-paper-300 dark:divide-umber-700">
              {(
                [
                  { key: "admin-section-couples", value: totalCouplePairs, icon: Heart },
                  { key: "admin-section-solo", value: totalSoloWorkspaces, icon: User },
                  { key: "admin-section-married", value: totalMarried, icon: Gem },
                  { key: "admin-section-beta", value: betaCouples.length, icon: FlaskConical },
                  { key: "admin-section-founding", value: foundingCouples.length, icon: Gift },
                ] as const
              ).map(({ key, value, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() =>
                    document
                      .getElementById(key)
                      ?.scrollIntoView({ behavior: "smooth", block: "start" })
                  }
                  className="flex flex-col items-center gap-0.5 px-4 text-ink-700 transition-opacity hover:opacity-70 dark:text-paper-100"
                >
                  <span className="text-2xl font-bold tabular-nums leading-none tracking-tight">
                    {value}
                  </span>
                  <Icon size={13} className="text-ink-600 dark:text-umber-300" aria-hidden />
                </button>
              ))}
            </div>
          ) : undefined
        }
      />

      {loading ? (
        <>
          <section className="mb-6">
            <AdminSectionHeader title={t("admin.workspaces_section")} />
            <div className="mb-2 hidden grid-cols-[7rem_minmax(0,1fr)_minmax(0,3fr)_6rem_10rem_4.5rem] gap-4 px-4 eyebrow md:grid">
              <div>{t("admin.table_workspace_id")}</div>
              <div>{t("admin.table_workspace_name")}</div>
              <div>{t("admin.table_workspace_members")}</div>
              <div>{t("admin.table_workspace_wedding_date")}</div>
              <div>
                <div>{t("admin.table_workspace_created")}</div>
                <div className="mt-0.5 text-neutral-500/70 dark:text-umber-300/80">
                  {t("admin.table_workspace_last_active")}
                </div>
              </div>
              <div className="text-right">{t("admin.table_admin_actions")}</div>
            </div>
            <ul className="space-y-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <li key={i} className="admin-card">
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-[7rem_minmax(0,1fr)_minmax(0,3fr)_6rem_10rem_4.5rem] md:items-center">
                    <Skeleton width={56} height={18} rounded="sm" />
                    <Skeleton width={160} height={16} />
                    <div className="flex flex-col gap-1.5">
                      <Skeleton width="80%" height={14} />
                      <Skeleton width="60%" height={12} />
                    </div>
                    <Skeleton width={64} height={12} />
                    <div className="flex flex-col gap-1">
                      <Skeleton width={96} height={12} />
                      <Skeleton width={72} height={11} />
                    </div>
                    <div className="flex justify-end gap-1.5">
                      <Skeleton width={28} height={28} rounded="md" />
                      <Skeleton width={28} height={28} rounded="md" />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <AdminSectionHeader title={t("admin.orphans_section")} />
            <div className="card overflow-x-auto p-0">
              <table className="min-w-full text-sm">
                <thead className="bg-paper-100 text-left eyebrow dark:bg-umber-700/60">
                  <tr>
                    <th className="px-3 py-2">{t("admin.table_name")}</th>
                    <th className="px-3 py-2 text-right">{t("admin.table_admin_actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {Array.from({ length: 3 }).map((_, i) => (
                    <tr key={i} className="border-t border-paper-200 dark:border-umber-700">
                      <td className="px-3 py-2" colSpan={2}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                            <Skeleton width={120} height={14} />
                            <Skeleton width={180} height={12} />
                            <Skeleton width={56} height={16} rounded="full" />
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Skeleton width={28} height={28} rounded="md" />
                            <Skeleton width={28} height={28} rounded="md" />
                          </div>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : (
        <>
          {/* ── Sticky search bar ──────────────────────────────────────────
           *  Filters every list below (workspaces, demos, orphans). Sticky
           *  BELOW the app header (top-20, matching the section nav) so it never
           *  overlaps the wordmark. Opaque page-coloured band (no lighter tint,
           *  no backdrop-blur) so rows scrolling underneath are masked without a
           *  visible lighter strip. */}
          <div className="sticky top-20 z-20 -mx-4 mb-4 bg-paper-100 px-4 py-2 dark:bg-umber-900 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8 xl:-mx-10 xl:px-10">
            <div className="relative">
              <Search
                size={14}
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 dark:text-umber-400"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t("admin.users_search_placeholder")}
                aria-label={t("admin.users_search_placeholder")}
                className="input pl-9 pr-9"
              />
              {searchInput !== "" && (
                <button
                  type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-neutral-500 hover:bg-paper-100 dark:text-umber-300 dark:hover:bg-umber-800"
                  onClick={() => {
                    setSearchInput("");
                    setSearchQuery("");
                  }}
                  aria-label={t("admin.users_search_clear")}
                >
                  <X size={14} aria-hidden />
                </button>
              )}
            </div>

            {/* ── Facet filter bar ────────────────────────────────────────
             *  Chip toggles + one select, all additive with the search box
             *  and with each other. Always visible (not tucked behind a
             *  collapse) so the active narrowing is legible at a glance —
             *  that transparency is the point, not just the filtering. */}
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="eyebrow text-neutral-500 dark:text-umber-300">
                  {t("admin.users_filter_billing_label")}
                </span>
                {BILLING_FILTER_BUCKETS.map((b) => (
                  <AdminFilterChip
                    key={b}
                    active={billingFilter.has(b)}
                    onClick={() => setBillingFilter((cur) => toggleInSet(cur, b))}
                    label={t(`admin.users_filter_billing_${b}`)}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="eyebrow text-neutral-500 dark:text-umber-300">
                  {t("admin.users_filter_verified_label")}
                </span>
                {(["verified", "unverified"] as const).map((v) => (
                  <AdminFilterChip
                    key={v}
                    active={verifiedFilter === v}
                    onClick={() => setVerifiedFilter((cur) => (cur === v ? "all" : v))}
                    label={t(`admin.users_filter_verified_${v}`)}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <AdminFilterChip
                  active={flaggedOnlyFilter}
                  onClick={() => setFlaggedOnlyFilter((v) => !v)}
                  label={t("admin.users_filter_flagged")}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="eyebrow text-neutral-500 dark:text-umber-300">
                  {t("admin.users_filter_account_type_label")}
                </span>
                {ACCOUNT_TYPE_FILTER_BUCKETS.map((a) => (
                  <AdminFilterChip
                    key={a}
                    active={accountTypeFilter.has(a)}
                    onClick={() => setAccountTypeFilter((cur) => toggleInSet(cur, a))}
                    label={t(`admin.users_filter_account_${a}`)}
                  />
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="eyebrow text-neutral-500 dark:text-umber-300">
                  {t("admin.users_filter_inactivity_label")}
                </span>
                <select
                  value={inactivityDays}
                  onChange={(e) => setInactivityDays(Number(e.target.value))}
                  aria-label={t("admin.users_filter_inactivity_label")}
                  className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500/40 ${
                    inactivityDays > 0
                      ? "border-neutral-900 bg-neutral-900 text-paper-100 dark:border-neutral-500/50 dark:bg-neutral-500/30 dark:text-neutral-100"
                      : "border-paper-300 bg-paper-50 text-neutral-950 dark:border-umber-700 dark:bg-umber-800 dark:text-neutral-200"
                  }`}
                >
                  {INACTIVITY_DAY_OPTIONS.map((d) => (
                    <option key={d} value={d}>
                      {d === 0
                        ? t("admin.users_filter_inactivity_any")
                        : t("admin.users_filter_inactivity_days", { n: d })}
                    </option>
                  ))}
                </select>
              </div>
              {hasActiveFacetFilters && (
                <button
                  type="button"
                  className="btn-ghost btn-sm inline-flex items-center gap-1 text-blush-700 dark:text-blush-300"
                  onClick={clearFacetFilters}
                >
                  <X size={12} aria-hidden />
                  {t("admin.users_filter_clear")}
                  <span className="tabular-nums">({activeFacetFilterCount})</span>
                </button>
              )}
            </div>
          </div>

          {/* When filtering (search text and/or facets) returns no hits in
           *  ANY workspace or orphan list, hand off to the empty state. Demo
           *  workspaces are hidden while filtering regardless. */}
          {isFiltering && totalFilteredHits === 0 ? (
            <AdminEmptyState
              icon={<Search size={28} aria-hidden />}
              title={t("admin.users_search_empty")}
              description={t("admin.users_search_empty_help")}
              action={
                <div className="flex flex-col items-center gap-2">
                  {/* A search this specific found no row at all — which is
                   *  exactly the case of a registration still sitting in
                   *  pending_signups, since it has no users row to match.
                   *  Offer the one thing still possible: resend its link. */}
                  {searchQuery.trim().includes("@") && (
                    <button
                      type="button"
                      className="btn-outline btn-sm"
                      disabled={resendEmailPending}
                      onClick={() => onResendVerifyByEmail(searchQuery.trim())}
                    >
                      {t("admin.resend_verify_email_button", { email: searchQuery.trim() })}
                    </button>
                  )}
                  <button type="button" className="btn-outline btn-sm" onClick={clearAllFilters}>
                    {t("admin.users_filters_clear_all")}
                  </button>
                </div>
              }
            />
          ) : (
            <>
              {/* ── New sign-ups — everything created since the admin's last
               *  visit, couples + solo users together, no sub-categories.
               *  Pinned to the very top so a returning admin triages what's new
               *  first; the same rows still appear in their own sections below.
               *  Hidden when empty or while filtering (search or facets — the
               *  lists below take over). ────────────────────────────────── */}
              {!isFiltering && unseenCount > 0 && (
                <section id="admin-section-new" className="mb-6 scroll-mt-20">
                  <AdminSectionHeader
                    title={t("admin.new_section")}
                    count={t(unseenCount === 1 ? "admin.new_count_one" : "admin.new_count_other", {
                      n: unseenCount,
                    })}
                    description={t("admin.new_section_help")}
                  />
                  <ul className="space-y-1.5">
                    {unseenGroups.map((g) => renderOwnerGroup(g))}
                    {unseenOrphans.map(renderOrphanCard)}
                  </ul>
                </section>
              )}

              {/* ── Paired couples — primary has both partners; the owner's
               *  additional solo events (if any) nest under the same card ── */}
              <section id="admin-section-couples" className="mb-6 scroll-mt-20">
                <AdminSectionHeader
                  title={t("admin.workspaces_section")}
                  count={t(
                    pairedGroups.length === 1
                      ? "admin.couples_count_one"
                      : "admin.couples_count_other",
                    { n: pairedGroups.length },
                  )}
                  collapse={
                    !isFiltering
                      ? {
                          open: couplesOpen,
                          onToggle: () => setCouplesOpen((v) => !v),
                          label: t(couplesOpen ? "admin.section_hide" : "admin.section_show"),
                        }
                      : undefined
                  }
                />
                {couplesListOpen &&
                  (pairedGroups.length === 0 ? (
                    <AdminEmptyState>{t("admin.couples_empty")}</AdminEmptyState>
                  ) : (
                    <>
                      {workspaceColumnHeader}
                      <ul className="space-y-1.5">
                        {pairedGroups.map((g) => renderOwnerGroup(g))}
                      </ul>
                    </>
                  ))}
              </section>

              {/* ── Solo workspaces — primary is a one-member workspace; an
               *  owner's several solo events band together under one card ── */}
              <section id="admin-section-solo" className="mb-6 scroll-mt-20">
                <AdminSectionHeader
                  title={t("admin.solo_section")}
                  count={t(
                    soloGroups.length === 1 ? "admin.solo_count_one" : "admin.solo_count_other",
                    { n: soloGroups.length },
                  )}
                  collapse={
                    !isFiltering
                      ? {
                          open: soloOpen,
                          onToggle: () => setSoloOpen((v) => !v),
                          label: t(soloOpen ? "admin.section_hide" : "admin.section_show"),
                        }
                      : undefined
                  }
                />
                {soloListOpen &&
                  (soloGroups.length === 0 ? (
                    <AdminEmptyState>{t("admin.solo_empty")}</AdminEmptyState>
                  ) : (
                    <>
                      {workspaceColumnHeader}
                      <ul className="space-y-1.5">{soloGroups.map((g) => renderOwnerGroup(g))}</ul>
                    </>
                  ))}
              </section>

              {/* ── Married — couples whose wedding day has already passed;
               *  graduated out of the active Couple/Solo lists ── */}
              <section id="admin-section-married" className="mb-6 scroll-mt-20">
                <AdminSectionHeader
                  title={t("admin.married_section")}
                  count={t(
                    marriedGroups.length === 1
                      ? "admin.married_count_one"
                      : "admin.married_count_other",
                    { n: marriedGroups.length },
                  )}
                  collapse={
                    !isFiltering
                      ? {
                          open: marriedOpen,
                          onToggle: () => setMarriedOpen((v) => !v),
                          label: t(marriedOpen ? "admin.section_hide" : "admin.section_show"),
                        }
                      : undefined
                  }
                />
                {marriedListOpen &&
                  (marriedGroups.length === 0 ? (
                    <AdminEmptyState>{t("admin.married_empty")}</AdminEmptyState>
                  ) : (
                    <>
                      {workspaceColumnHeader}
                      <ul className="space-y-1.5">
                        {marriedGroups.map((g) => renderOwnerGroup(g))}
                      </ul>
                    </>
                  ))}
              </section>

              {/* ── Beta testers — admin-marked test accounts, bucketed out of
               *  the real-couple list so signup metrics stay honest. Collapsed
               *  by default like the demo bucket, but unlike demos it stays
               *  searchable: an active search auto-expands the list to reveal
               *  matching beta workspaces. ──────────────────────────────────── */}
              {flaggedCouples.length > 0 && (filteredFlaggedCouples.length > 0 || !isFiltering) && (
                <section className="mb-6">
                  <AdminSectionHeader
                    title={t("admin.flagged_section")}
                    count={t(
                      flaggedCouples.length === 1
                        ? "admin.flagged_count_one"
                        : "admin.flagged_count_other",
                      { n: flaggedCouples.length },
                    )}
                    collapse={
                      !isFiltering
                        ? {
                            open: flaggedOpen,
                            onToggle: () => setFlaggedOpen((v) => !v),
                            label: t(flaggedOpen ? "admin.section_hide" : "admin.section_show"),
                          }
                        : undefined
                    }
                  />
                  {flaggedListOpen &&
                    (filteredFlaggedCouples.length === 0 ? (
                      <AdminEmptyState>{t("admin.couples_empty")}</AdminEmptyState>
                    ) : (
                      <ul className="space-y-1.5">
                        {filteredFlaggedCouples.map((c) => renderCoupleCard(c))}
                      </ul>
                    ))}
                </section>
              )}

              {betaCouples.length > 0 && (filteredBetaCouples.length > 0 || !isFiltering) && (
                <section id="admin-section-beta" className="mb-6 scroll-mt-20">
                  <AdminSectionHeader
                    title={t("admin.beta_workspaces_section")}
                    count={t(
                      betaCouples.length === 1
                        ? "admin.beta_workspaces_summary_one"
                        : "admin.beta_workspaces_summary_other",
                      { n: betaCouples.length },
                    )}
                    collapse={
                      !isFiltering
                        ? {
                            open: betaOpen,
                            onToggle: () => setBetaOpen((v) => !v),
                            label: t(betaOpen ? "admin.section_hide" : "admin.section_show"),
                          }
                        : undefined
                    }
                  />
                  {betaListOpen &&
                    (filteredBetaCouples.length === 0 ? (
                      <AdminEmptyState>{t("admin.couples_empty")}</AdminEmptyState>
                    ) : (
                      <ul className="space-y-1.5">
                        {filteredBetaCouples.map((c) => renderCoupleCard(c))}
                      </ul>
                    ))}
                </section>
              )}

              {/* ── Demo accounts — landing-page "try the demo" seedlings, all
               *  three kinds in one collapsed bucket: demo couples ("Shrek &
               *  Fiona"), demo vendors, demo planners. Kept apart from the real
               *  lists (and the new-sign-ups digest) so signup metrics stay
               *  honest; the backend purge worker reaps them on its own
               *  schedule, so no destructive action surface here. Suppressed
               *  while searching — results live in the lists above. ────────── */}
              {demoTotal > 0 && (filteredDemoTotal > 0 || !isFiltering) && (
                <section id="admin-section-demo" className="mb-6 scroll-mt-20">
                  <AdminSectionHeader
                    title={t("admin.demo_section")}
                    count={
                      <span>
                        {t(
                          demoTotal === 1 ? "admin.demo_summary_one" : "admin.demo_summary_other",
                          { n: demoTotal },
                        )}{" "}
                        <span className="text-neutral-400 dark:text-umber-400">
                          · {t("admin.demo_workspaces_recent_24h", { n: demoRecent24h })}
                        </span>
                      </span>
                    }
                    collapse={
                      !isFiltering
                        ? {
                            open: demoOpen,
                            onToggle: () => setDemoOpen((v) => !v),
                            label: t(demoOpen ? "admin.section_hide" : "admin.section_show"),
                          }
                        : undefined
                    }
                  />
                  {demoListOpen && (
                    <div className="space-y-4">
                      {filteredDemoCouples.length > 0 && (
                        <div>
                          <p className="mb-1.5 eyebrow text-neutral-500 dark:text-umber-300">
                            {t("admin.demo_couples_subhead", { n: filteredDemoCouples.length })}
                          </p>
                          <ul className="space-y-1.5">
                            {filteredDemoCouples.map((c) => {
                              const firstMemberEmail =
                                resolveAdminWorkspaceMembers(c, userById)[0]?.partner.email ?? "-";
                              // Feature-usage chips: sort by event count desc, show the
                              // top 6 inline + a "+N more" pill when the demo went deep.
                              const counts = c.demo_feature_counts ?? {};
                              const total = c.demo_total_events ?? 0;
                              // The demo.start row is bookkeeping noise — strip it so the
                              // chips only reflect what the visitor actually touched.
                              const usable = Object.entries(counts).filter(
                                ([feature]) => feature !== "demo",
                              );
                              const usableTotal = usable.reduce((s, [, n]) => s + n, 0);
                              const sortedFeatures = usable.sort(
                                (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
                              );
                              const visible = sortedFeatures.slice(0, 6);
                              const hidden = sortedFeatures.length - visible.length;
                              return (
                                <li
                                  key={c.id}
                                  className="admin-card transition-colors duration-150 hover:bg-paper-100/60 dark:hover:bg-umber-800/60"
                                >
                                  <div className="grid grid-cols-1 gap-x-4 gap-y-1 md:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1.4fr)_10rem] md:items-center">
                                    <div className="whitespace-nowrap">
                                      <code className="rounded bg-paper-100 dark:bg-umber-700/60 px-1.5 py-0.5 text-[11px] font-medium text-neutral-700 dark:text-paper-100">
                                        {workspaceId(c)}
                                      </code>
                                    </div>
                                    <div className="flex items-center gap-2 text-sm text-neutral-700 dark:text-paper-100">
                                      <Pill tone="muted">{t("admin.demo_badge")}</Pill>
                                      <span className="truncate">{workspaceLabel(c)}</span>
                                    </div>
                                    <div className="truncate text-xs text-neutral-500 dark:text-umber-300">
                                      {firstMemberEmail}
                                    </div>
                                    <div className="whitespace-nowrap text-xs text-neutral-500 dark:text-umber-300">
                                      <div>{formatDate(c.created_at, locale)}</div>
                                      <div className="mt-0.5 text-neutral-500/70 dark:text-umber-300/80">
                                        {formatLastActive(c.last_seen_at, locale, t)}
                                      </div>
                                    </div>
                                  </div>
                                  {c.demo_feature_counts !== null && (
                                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                                      <span className="text-neutral-500 dark:text-umber-300">
                                        {usableTotal === 0
                                          ? t("admin.demo_events_none")
                                          : t(
                                              total === 1
                                                ? "admin.demo_events_label_one"
                                                : "admin.demo_events_label_other",
                                              { n: total },
                                            )}
                                      </span>
                                      {visible.map(([feature, n]) => (
                                        <Pill key={feature} tone="paper">
                                          <span className="font-medium">{feature}</span>
                                          <span className="ml-1 text-neutral-500 dark:text-umber-300">
                                            {n}
                                          </span>
                                        </Pill>
                                      ))}
                                      {hidden > 0 && (
                                        <span className="text-neutral-500 dark:text-umber-300">
                                          {t("admin.demo_feature_more", { n: hidden })}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                      {filteredDemoVendors.length > 0 && (
                        <div>
                          <p className="mb-1.5 eyebrow text-neutral-500 dark:text-umber-300">
                            {t("admin.demo_vendors_subhead", { n: filteredDemoVendors.length })}
                          </p>
                          <ul className="space-y-1.5">
                            {filteredDemoVendors.map(renderDemoUserCard)}
                          </ul>
                        </div>
                      )}
                      {filteredDemoPlanners.length > 0 && (
                        <div>
                          <p className="mb-1.5 eyebrow text-neutral-500 dark:text-umber-300">
                            {t("admin.demo_planners_subhead", { n: filteredDemoPlanners.length })}
                          </p>
                          <ul className="space-y-1.5">
                            {filteredDemoPlanners.map(renderDemoUserCard)}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              )}

              {/* ── Orphan users — no workspace yet ───────────────────────── */}
              <section>
                <AdminSectionHeader
                  title={t("admin.orphans_section")}
                  count={t(
                    filteredOrphans.length === 1
                      ? "admin.orphans_count_one"
                      : "admin.orphans_count_other",
                    { n: filteredOrphans.length },
                  )}
                  actions={
                    !isFiltering ? (
                      <SectionToggle
                        open={orphansOpen}
                        onToggle={() => setOrphansOpen((v) => !v)}
                      />
                    ) : undefined
                  }
                />
                {orphansListOpen &&
                  (filteredOrphans.length === 0 ? (
                    <AdminEmptyState>{t("admin.orphans_empty")}</AdminEmptyState>
                  ) : (
                    <div className="admin-card overflow-x-auto !p-0">
                      <table className="min-w-full text-sm">
                        <thead className="bg-paper-100 text-left eyebrow dark:bg-umber-700/60">
                          <tr>
                            <th className="px-3 py-2">{t("admin.table_name")}</th>
                            <th className="px-3 py-2 text-right">
                              {t("admin.table_admin_actions")}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredOrphans.map((u) => (
                            <>
                              <tr
                                key={u.id}
                                className={`border-t border-paper-200 transition-colors duration-150 hover:bg-paper-100/60 dark:border-umber-700 dark:hover:bg-umber-700/40${isNew(u.created_at) ? " bg-sage-50 dark:bg-sage-900/20" : ""}`}
                              >
                                <td className="px-3 py-2">
                                  {renderUserInfo(u, { showLastActive: true })}
                                </td>
                                <td className="px-3 py-2 text-right align-middle">
                                  {renderUserActions(u)}
                                </td>
                              </tr>
                              {emailLogUserId === u.id && (
                                <tr
                                  key={`${u.id}-emails`}
                                  className="border-t border-paper-200 dark:border-umber-700"
                                >
                                  <td colSpan={2} className="px-3 pb-2">
                                    {renderEmailLogPanel(u.id)}
                                  </td>
                                </tr>
                              )}
                            </>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
              </section>
            </>
          )}
        </>
      )}
      <FlagUserDialog
        open={flagTarget !== null}
        targetEmail={flagTarget?.email ?? ""}
        pending={flagPending}
        onClose={() => {
          if (!flagPending) setFlagTarget(null);
        }}
        onConfirm={onFlagConfirm}
      />
      <ConvertToVendorDialog
        open={convertTarget !== null}
        targetEmail={convertTarget?.email ?? ""}
        defaultBusinessName={convertTarget?.full_name ?? ""}
        pending={convertPending}
        onClose={() => {
          if (!convertPending) setConvertTarget(null);
        }}
        onConfirm={onConvertConfirm}
      />
    </>
  );
}
