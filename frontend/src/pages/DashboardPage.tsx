// Workspace overview: KPI tiles (countdown, RSVPs, spend, seated), an RSVP
// breakdown bar, a derived setup-checklist, and quick links to the deep tools.

import type {
  BudgetCategory,
  BudgetGoal,
  BudgetLine,
  Couple,
  CoupleActivityEntry,
  CoupleInvite,
  Currency,
  DietarySummary,
  Guest,
  WeddingDateGoal,
} from "@shared/types";
import type { ScheduleEvent } from "@shared/schedule";
import {
  Armchair,
  ArrowRight,
  BarChart2,
  CalendarClock,
  CalendarHeart,
  Camera,
  ChevronDown,
  ChevronUp,
  Clipboard,
  ClipboardList,
  Clock,
  Coins,
  Download,
  Heart,
  Link2,
  Mail,
  MapPin,
  Plane,
  Printer,
  QrCode,
  RotateCcw,
  Store,
  Tablet,
  Users,
  Wallet,
  WifiOff,
  X,
} from "lucide-react";
import { type FormEvent, type JSX, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { ActivityPanel } from "../components/ActivityPanel";
import { AnimatedNumber } from "../components/AnimatedNumber";
import {
  CATEGORY_ICONS,
  CostPlanningCard,
  PER_GUEST_CATEGORIES,
} from "../components/CostPlanningCard";
import { SpendingCharts } from "../components/SpendingCharts";
import { PartnerMergeBanner } from "../components/PartnerMergeBanner";
import { PlannerApprovalBanner } from "../components/PlannerApprovalBanner";
import { DeadlineShiftPrompt } from "../components/DeadlineShiftPrompt";
import { KeyInfoCard } from "../components/KeyInfoCard";
import { RateVendorsCard } from "../components/RateVendorsCard";
import { UpcomingTasksCard } from "../components/UpcomingTasksCard";
import { Button, CalendarPicker, Dialog, Skeleton, useConfirm, useToast } from "../components/ui";
import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  applyCategoryPlanned,
  commitLinePlan,
  createBudgetWriteQueue,
  guestCountBaseline,
  guestCountBounds,
  isNoopPlan,
  mergeLines,
  planCategoryPlanned,
} from "../lib/budget";
import {
  hydrateCostPlanningCount,
  readCostPlanningCount,
  subscribeCostPlanningCount,
  writeCostPlanningCount,
} from "../lib/cost_planning";
import { greetingKeyFor, greetingNameFor } from "../lib/greeting";
import {
  budgetApi,
  coupleApi,
  dietaryApi,
  fetchPdfBlob,
  guestApi,
  placeCardsUrl,
  scheduleApi,
  seatingApi,
} from "../lib/endpoints";
import {
  formatDate,
  formatDateShort,
  formatMoney,
  formatMoneyCompact,
  formatNumber,
  isPlausibleDateIso,
  todayIso,
} from "../lib/format";
import { type Locale, useT } from "../lib/i18n";
import { useDocumentMeta } from "../lib/seo";
import { publish } from "../lib/sync";

type Loaded = {
  couple: Couple;
  guests: Guest[];
  lines: BudgetLine[];
  tableCount: number;
  seatedGuestIds: Set<number>;
  /** Day-of catering aggregate — null until the lazy hydrate fires below.
   *  Kept on the loaded blob so the planning-mode "Caterer summary" tile and
   *  the day-of dashboard share one network round-trip. */
  dietary: DietarySummary | null;
  /** Day-of schedule — same lazy-hydrate story as `dietary`. */
  schedule: ScheduleEvent[] | null;
};

function budgetCapHuf(goal: BudgetGoal): number | null {
  if (goal.kind === "exact") return goal.exact_huf;
  // For ranges, the upper bound is the cap users care about on a dashboard.
  if (goal.kind === "range") return goal.max_huf;
  return null;
}

function targetGuestCount(couple: Couple): number | null {
  const g = couple.guest_count_goal;
  if (g.kind === "exact") return g.exact;
  if (g.kind === "range" && g.min !== null && g.max !== null) {
    return Math.round((g.min + g.max) / 2);
  }
  return null;
}

function DashboardSkeleton() {
  return (
    <>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-2">
          <Skeleton variant="block" width={240} height={36} rounded="md" />
          <Skeleton variant="block" width={160} height={16} rounded="md" />
        </div>
        <Skeleton variant="block" width={96} height={12} rounded="md" />
      </header>

      <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="card flex h-[120px] flex-col justify-between">
            <Skeleton variant="block" width={96} height={12} rounded="md" />
            <Skeleton variant="block" width={120} height={32} rounded="md" />
            <Skeleton variant="line" />
          </div>
        ))}
      </section>

      <section className="mb-8 grid gap-4 lg:grid-cols-3">
        <div className="card flex flex-col gap-4 lg:col-span-2">
          <div className="flex items-center justify-between">
            <Skeleton variant="block" width={140} height={20} rounded="md" />
            <Skeleton variant="block" width={64} height={12} rounded="md" />
          </div>
          <Skeleton variant="block" height={6} rounded="full" />
          <ul className="grid gap-2 sm:grid-cols-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <li key={i} className="flex items-center gap-2 px-2 py-1.5">
                <Skeleton variant="circle" width={16} />
                <Skeleton variant="line" />
              </li>
            ))}
          </ul>
        </div>
        <div className="card flex h-full flex-col gap-4">
          <Skeleton variant="block" width={120} height={16} rounded="md" />
          <Skeleton variant="block" height={8} rounded="full" />
          <ul className="flex flex-1 flex-col gap-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <li key={i} className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Skeleton variant="circle" width={10} />
                  <Skeleton variant="block" width={80} height={12} rounded="md" />
                </div>
                <Skeleton variant="block" width={48} height={12} rounded="md" />
              </li>
            ))}
          </ul>
        </div>
      </section>
    </>
  );
}

export default function DashboardPage() {
  const { t, locale } = useT();
  useDocumentMeta("seo.dashboard_title", "seo.dashboard_description");
  const confirm = useConfirm();
  const toast = useToast();
  const { user: currentUser } = useAuth();
  const [data, setData] = useState<Loaded | null | "loading">("loading");
  // A failed initial fetch must not be confused with "no couple yet": `null`
  // navigates to onboarding, so on error we keep `data` at "loading" and drop
  // into a dedicated error card with a retry. `reloadTick` re-arms the fetch.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  // Remounts the upcoming-tasks card after the couple moves their deadlines
  // with the wedding date, since it loads its own rows.
  const [tasksKey, setTasksKey] = useState(0);
  const [rsvpOpen, setRsvpOpen] = useState(false);
  const [roiOpen, setRoiOpen] = useState(false);
  const [invite, setInvite] = useState<CoupleInvite | null>(null);
  const [copied, setCopied] = useState(false);
  // Partner-invite form state (email-or-link flow).
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteEmailError, setInviteEmailError] = useState<string | null>(null);
  const [inviteSending, setInviteSending] = useState(false);
  const [sentToEmail, setSentToEmail] = useState<string | null>(null);
  // Cost-planning slider — defaults to baseline once couple loads.
  const [planningCount, setPlanningCount] = useState<number | null>(null);
  // Date-changed notify — separate spinners so the button labels can swap to a
  // localised "sending…" copy on press.
  const [notifyingDateChange, setNotifyingDateChange] = useState(false);
  const [dismissingDateChange, setDismissingDateChange] = useState(false);
  // Cancel-invite spinner. Must be declared up here with the other useState
  // calls — placing it after the early `data === "loading"` return below
  // would violate the Rules of Hooks (React error #310 on first → loaded
  // transition).
  const [inviteCancelling, setInviteCancelling] = useState(false);
  // Session-dismiss for the slim pending invite banner. Does NOT cancel the
  // backend invite — just hides the nudge for the rest of this browser session
  // so a solo planner who already sent the invite isn't nagged on every visit.
  const [inviteBannerDismissed, setInviteBannerDismissed] = useState(() => {
    try {
      return sessionStorage.getItem("weddly.invite_banner_dismissed") === "1";
    } catch {
      return false;
    }
  });
  // "Lock the wedding date" CTA opens a modal date picker in-place instead
  // of bouncing the user to /onboarding. State + draft live with the other
  // hooks above the early returns so the Rules of Hooks stays clean.
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [datePickerDraft, setDatePickerDraft] = useState("");
  const [datePickerSaving, setDatePickerSaving] = useState(false);
  /** Couple-wide audit feed — moved here from /app/profile per the 5-agent
   *  debate. The Dashboard is the natural home for "what just changed"
   *  context; under Profile (a settings page) it was invisible. */
  const [activity, setActivity] = useState<CoupleActivityEntry[]>([]);
  /** Serialises budget writes per row/category so two quick slider drags
   *  can't PATCH concurrently, and so a slow response that has already been
   *  superseded doesn't overwrite the newer value. */
  const budgetWrites = useRef(createBudgetWriteQueue()).current;

  useEffect(() => {
    (async () => {
      try {
        setLoadError(null);
        const couple = (await coupleApi.current()).couple;
        if (!couple) {
          setData(null);
          return;
        }
        // Seed the cost-planning cache from the couple we just fetched so the
        // slider lands on the shared scenario count instantly — no waiting on
        // a second round-trip just to hydrate one number.
        hydrateCostPlanningCount(couple);
        const seeded = readCostPlanningCount(couple.id);
        if (seeded !== null) setPlanningCount(seeded);
        const [guestsR, linesR, planR, inviteR, activityR] = await Promise.all([
          guestApi.list(),
          budgetApi.listLines(),
          seatingApi.plan(),
          // Hydrate any in-flight partner invite so the dashboard can hide
          // its "invite your partner" panel across page reloads (the panel
          // is only useful before an invite is sent — afterwards the user
          // manages the invite from the Profile partner card).
          couple.partner_b_id ? Promise.resolve({ invite: null }) : coupleApi.currentInvite(),
          coupleApi.activity(),
        ]);
        setInvite(inviteR.invite);
        setActivity(activityR.entries);
        setData({
          couple,
          guests: guestsR.guests,
          lines: linesR.lines,
          tableCount: planR.tables.length,
          seatedGuestIds: new Set(planR.assignments.map((a) => a.guest_id)),
          dietary: null,
          schedule: null,
        });
      } catch (e) {
        // Leave `data` at "loading" (the error card) rather than `null` — the
        // latter navigates to /onboarding, which would wrongly bounce an
        // already-onboarded couple there on a mere network hiccup. The inline
        // card is persistent (unlike a toast), so the failure has a retry.
        setLoadError(e instanceof ApiError ? e.message : t("common.error_generic"));
      }
    })();
  }, [reloadTick]);

  // Cross-tab cost-planning subscription. Once the couple is loaded, any
  // partner-side slider drag on /app/budget (or another /app tab) flows in
  // here so the KPI tiles re-scale without a manual refresh.
  useEffect(() => {
    if (data === "loading" || data === null) return;
    const id = data.couple.id;
    return subscribeCostPlanningCount(id, (next) => {
      setPlanningCount(next);
    });
  }, [data]);

  // ── Day-of payloads (dietary aggregate + schedule preview) ───────────
  // Lazy-hydrated AFTER the first paint so the planning-mode dashboard
  // doesn't pay for two extra fetches up-front. Re-runs when the loaded
  // blob arrives so we don't fire against a `null` couple.
  useEffect(() => {
    if (data === "loading" || data === null) return;
    if (data.dietary !== null && data.schedule !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const [dietaryR, scheduleR] = await Promise.all([dietaryApi.summary(), scheduleApi.list()]);
        if (cancelled) return;
        setData((cur) => {
          if (cur === "loading" || cur === null) return cur;
          return { ...cur, dietary: dietaryR, schedule: scheduleR.events };
        });
      } catch {
        // Day-of payloads are best-effort — a 401 mid-load on the
        // planning-mode dashboard shouldn't blow up the rest of the page.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data]);

  if (data === "loading" && loadError) {
    return (
      <div
        data-testid="dashboard-load-error"
        className="flex min-h-[55vh] animate-fade-in flex-col items-center justify-center gap-5 text-center"
      >
        <div className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-paper-100 text-ink-500 dark:bg-umber-800 dark:text-umber-300">
          <WifiOff size={24} aria-hidden />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-ink-900 dark:text-paper-50">
            {t("dashboard.load_error_title")}
          </h2>
          <p className="mx-auto mt-1 max-w-sm text-sm text-ink-600 dark:text-umber-200">
            {t("dashboard.load_error_body")}
          </p>
        </div>
        <Button
          variant="primary"
          leftIcon={<RotateCcw size={15} aria-hidden />}
          onClick={() => {
            setData("loading");
            setReloadTick((tick) => tick + 1);
          }}
        >
          {t("dashboard.load_retry")}
        </Button>
      </div>
    );
  }
  // A camera-only account's workspace is its film page (User.camera_only).
  if (currentUser?.camera_only) return <Navigate to="/app/media" replace />;
  if (data === "loading") return <DashboardSkeleton />;
  if (data === null) return <Navigate to="/onboarding" replace />;

  const { couple, guests, lines, tableCount, seatedGuestIds, dietary, schedule } = data;

  // ── Days countdown — only meaningful when an exact date is locked. ─────
  // Measure midnight-to-midnight (both local) so the delta is a whole number of
  // days regardless of the time of day. Using Date.now() (with the current
  // time-of-day) made "today" round to -1 in the afternoon, which then read as
  // "past" once day-of mode stopped clamping the value.
  const exactDate = couple.wedding_date_goal.kind === "exact" ? couple.wedding_date : null;
  const todayMidnightMs = (() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  })();
  const rawDelta = exactDate
    ? Math.round(
        (new Date(`${exactDate}T00:00:00`).getTime() - todayMidnightMs) / (1000 * 60 * 60 * 24),
      )
    : null;
  const daysUntil = rawDelta !== null ? Math.max(0, rawDelta) : null;
  // True if we have an exact date AND it's already passed.
  const weddingPast = rawDelta !== null && rawDelta < 0;
  // ── Day-of mode flag ─────────────────────────────────────────────────
  // Engaged the morning of (D-day) and the eve (D-1). Drops the planning-
  // mode KPI / checklist / cost-planning surface in favour of a compact
  // jumbo check-in panel + day-of-only call-outs. Archived workspaces keep
  // their planning chrome so the past-wedding tile can still link to PDFs.
  // Gate on the RAW delta, not the clamped `daysUntil` (which floors at 0): the
  // clamp would keep day-of mode stuck on the morning AFTER the wedding (raw
  // -1 → clamped 0). With rawDelta the eve (1) and the day itself (0) light up,
  // and the day after correctly falls through to the past-wedding tile.
  const dayOfMode = rawDelta !== null && rawDelta <= 1 && rawDelta >= 0 && !couple.archived_at;

  // ── RSVP breakdown ────────────────────────────────────────────────────
  // The couple's own two rows are `guests` too — `ensurePartnerGuests` inserts
  // them with `rsvp_status = 'yes'` — and /app/guests hides them from every
  // stat it draws (`listableGuests`). Counting them here is what made the same
  // account read two different numbers on two pages, always off by exactly two.
  // `invited` is the shared definition: everyone the couple actually invited.
  const invited = guests.filter((g) => g.partner_role === null);
  const rsvp = { yes: 0, no: 0, maybe: 0, pending: 0 };
  for (const g of invited) rsvp[g.rsvp_status] += 1;
  const invitedCount = invited.length;
  // Kept on the full list: the cost-planning baseline asks "how many people are
  // we feeding", and the couple eats at their own wedding.
  const totalGuests = guests.length;
  // ── Day-of: how many guests checked in today? ────────────────────────
  // "Today" = the user's local start of day. We bucket on `rsvp_responded_at`
  // so a couple kicking the dashboard between rounds can see the trend.
  const startOfToday = (() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  })();
  const checkedInToday = dayOfMode
    ? invited.filter((g) => g.rsvp_responded_at !== null && g.rsvp_responded_at >= startOfToday)
        .length
    : 0;
  // Denominator for "X / Y invited": the real guest list. It used to be the
  // onboarding goal, which nothing ever reconciles against the list — so a
  // couple who added forty guests watched the number sit still, reported
  // 2026-08-03. The goal is a plan, not a headcount; it stays visible as a
  // secondary line in the breakdown so "126 invited, we planned for 120" reads
  // as the useful comparison it is.
  const plannedCount = targetGuestCount(couple);
  const guestDenominator = invitedCount;
  // The headline is how many have REPLIED, not how many said yes: the tile is
  // labelled "RSVPs in" / "Visszajelzés", and "of 100 invited, 62 have
  // answered" is the number that tells a couple whether to start chasing.
  // Who is actually coming is the yes row in the breakdown one line below.
  const respondedCount = invitedCount - rsvp.pending;

  // ── Budget ────────────────────────────────────────────────────────────
  const totalPlanned = lines.reduce((s, l) => s + l.planned_huf, 0);
  const totalActual = lines.reduce((s, l) => s + l.actual_huf, 0);
  const cap = budgetCapHuf(couple.budget_goal);
  // Currency lives on the couple — KPI tiles + the cost-planning card both
  // read this so a flip on /app/profile re-skins the dashboard immediately.
  const currency: Currency = couple.currency ?? "HUF";
  const spentPct = cap && cap > 0 ? Math.min(100, Math.round((totalActual / cap) * 100)) : null;
  const overCap = cap !== null && totalPlanned > cap;

  // ── ROI / cost-per-guest ─────────────────────────────────────────────
  // Prefer actual ÷ confirmed; fall back to *scaled* planned ÷ slider count
  // so the tile follows the cost-planning slider in real time. The scaling
  // mirrors CostPlanningCard: per-guest categories scale with count/baseline;
  // fixed categories stay put. Declared further down — it depends on
  // baselineCount + effectivePlanningCount which are computed below.

  // ── Eloping guard ────────────────────────────────────────────────────
  // When the couple is eloping (10-or-fewer exact guests) or hasn't set a
  // target at all and the list is empty, the cost-per-guest tile is
  // misleading — show "Total spend" instead so the dashboard keeps a 4th
  // KPI without misrepresenting the math.
  const goal = couple.guest_count_goal;
  const eloping =
    (goal.kind === "exact" && goal.exact !== null && goal.exact <= 10) ||
    (goal.kind === "tbd" && totalGuests === 0);

  // ── Date-changed guard ───────────────────────────────────────────────
  // The backend snapshots `previous_wedding_date` whenever the date moves;
  // surface a banner when it differs from the current date so the couple
  // can fan out a notification to every guest.
  const dateChanged =
    couple.previous_wedding_date !== null &&
    couple.previous_wedding_date !== couple.wedding_date &&
    !couple.archived_at;
  // Headcount used in the confirm copy.
  const notifyableGuests = guests.filter((g) => g.email && g.email.trim() !== "").length;

  // ── Cost-planning baseline + slider bounds ─────────────────────────────
  // Sourced from `lib/budget.ts` so /app and /app/budget compute identical
  // numbers (the user complained about the dashboard and budget pages
  // showing different min/max). Bounds come straight from
  // couple.guest_count_goal when it's a range — editing them on either page
  // persists back to the goal, keeping the two pages in lockstep.
  const baselineCount = guestCountBaseline(couple, totalGuests);
  const { min: boundsMin, max: boundsMax } = guestCountBounds(couple, baselineCount);
  const effectivePlanningCount = planningCount ?? baselineCount;

  // ── Scaled ROI ──────────────────────────────────────────────────────
  // Mirror CostPlanningCard's scaling so the tile tracks the slider live:
  // per-guest categories scale with count/baseline; fixed categories don't.
  // Frozen categories skip the rescale entirely (the couple has locked them
  // to a real quote that shouldn't drift with the headcount slider).
  const frozenCategoriesSet = new Set<BudgetCategory>(couple.frozen_categories ?? []);
  const planningFactor = baselineCount > 0 ? effectivePlanningCount / baselineCount : 1;
  let scaledPlannedTotal = 0;
  for (const line of lines) {
    if (PER_GUEST_CATEGORIES.has(line.category) && !frozenCategoriesSet.has(line.category)) {
      scaledPlannedTotal += Math.round(line.planned_huf * planningFactor);
    } else {
      scaledPlannedTotal += line.planned_huf;
    }
  }
  // Planned-per-guest tracks the live slider. `costPerConfirmedGuest`
  // (above) is the actual-side counterpart; the dashboard tile now shows
  // both side-by-side instead of silently switching between them.
  const roiPlanned =
    scaledPlannedTotal > 0 && effectivePlanningCount > 0
      ? Math.round(scaledPlannedTotal / effectivePlanningCount)
      : null;
  // Per-category aggregates for KPI tile breakdowns.
  const byCat = new Map<BudgetCategory, { planned: number; actual: number }>();
  for (const line of lines) {
    const e = byCat.get(line.category) ?? { planned: 0, actual: 0 };
    e.planned += line.planned_huf;
    e.actual += line.actual_huf;
    byCat.set(line.category, e);
  }
  const topByActual = [...byCat.entries()]
    .filter(([, v]) => v.actual > 0)
    .sort((a, b) => b[1].actual - a[1].actual)
    .slice(0, 3);
  const topByPlanned = [...byCat.entries()]
    .filter(([, v]) => v.planned > 0)
    .sort((a, b) => b[1].planned - a[1].planned)
    .slice(0, 3);

  /** Merge rows into `data.lines` by id, functionally. Never rebuild the array
   *  from a captured `data` — a slow save would then revert whatever landed in
   *  the meantime (including the rest of `data`, not just the lines). */
  function mergeIntoData(rows: BudgetLine[]) {
    setData((cur) =>
      cur && cur !== "loading" ? { ...cur, lines: mergeLines(cur.lines, rows) } : cur,
    );
  }

  async function setCategoryPlanned(category: BudgetCategory, newTotal: number) {
    if (data === "loading" || data === null) return;
    const plan = planCategoryPlanned(category, newTotal, lines, t(`budget.cat.${category}`));
    if (isNoopPlan(plan)) return;
    // Land the amount locally before the round trip — the panel's drag
    // preview is transient, so without this the row snapped back to its
    // pre-edit value as soon as the user grabbed another slider.
    mergeIntoData(plan.updates);
    try {
      const { result, latest } = await budgetWrites.run(`cat:${category}`, () =>
        commitLinePlan(plan),
      );
      if (latest) mergeIntoData(result);
    } catch {
      // Refetch lines on failure.
      const r = await budgetApi.listLines();
      setData((cur) => (cur && cur !== "loading" ? { ...cur, lines: r.lines } : cur));
    }
  }

  async function addCustomRow(
    label: string,
    plannedHuf: number,
    options?: { perGuest?: boolean; icon?: string | null },
    // See BudgetPage's addCustomRow — same default so the dashboard's own
    // bottom-of-list "Új sor" affordance is unaffected, while a per-category
    // sub-item drawer opened here lands its line in the right bucket.
    category: BudgetCategory = "other",
  ) {
    if (data === "loading" || data === null) return;
    try {
      const r = await budgetApi.createLine({
        category,
        label,
        planned_huf: plannedHuf,
        actual_huf: 0,
        per_guest: options?.perGuest ?? false,
        icon: options?.icon ?? null,
      });
      mergeIntoData([r.line]);
    } catch {
      const r = await budgetApi.listLines();
      setData((cur) => (cur && cur !== "loading" ? { ...cur, lines: r.lines } : cur));
    }
  }

  async function setCustomRowPlanned(lineId: number, plannedHuf: number) {
    if (data === "loading" || data === null) return;
    const line = lines.find((l) => l.id === lineId);
    if (!line || line.planned_huf === plannedHuf) return;
    mergeIntoData([{ ...line, planned_huf: plannedHuf }]);
    try {
      // No If-Match: the slider is a "drag it to this total" gesture where
      // last write wins, and a queued second drag would otherwise send the
      // pre-edit version and 409 the user against their own first drag.
      // Only the changed field goes over the wire — a full-row body carries
      // `label`, which makes the backend clear the row's `preset_key`.
      const { result, latest } = await budgetWrites.run(`line:${lineId}`, () =>
        budgetApi.updateLine(lineId, { planned_huf: plannedHuf }),
      );
      if (latest) mergeIntoData([result.line]);
    } catch {
      const r = await budgetApi.listLines();
      setData((cur) => (cur && cur !== "loading" ? { ...cur, lines: r.lines } : cur));
    }
  }

  async function removeCustomRow(lineId: number) {
    if (data === "loading" || data === null) return;
    const ok = await confirm({
      title: t("common.confirm_delete_title"),
      body: t("common.confirm_delete_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await budgetApi.removeLine(lineId);
      setData((cur) =>
        cur && cur !== "loading"
          ? { ...cur, lines: cur.lines.filter((l) => l.id !== lineId) }
          : cur,
      );
    } catch {
      const r = await budgetApi.listLines();
      setData((cur) => (cur && cur !== "loading" ? { ...cur, lines: r.lines } : cur));
    }
  }

  // ── Seating ───────────────────────────────────────────────────────────
  const confirmedGuests = guests.filter((g) => g.rsvp_status === "yes");
  const seatedConfirmed = confirmedGuests.filter((g) => seatedGuestIds.has(g.id)).length;

  // ── Setup nudges — derived from couple state; injected into UpcomingTasksCard
  //    until each condition is met. Disappear automatically, no DB rows needed.
  const setupNudges = [
    { key: "task_lock_guests", done: couple.guest_count_goal.kind !== "tbd", to: "/onboarding" },
    { key: "task_lock_budget", done: couple.budget_goal.kind !== "tbd", to: "/onboarding" },
    { key: "task_set_date", done: couple.wedding_date_goal.kind === "exact", to: "/onboarding" },
    ...(couple.is_demo
      ? []
      : [
          {
            key: "task_invite_partner",
            done: couple.partner_b_id !== null || invite !== null,
            to: "/app/planning",
          },
        ]),
    // `invitedCount`, not `totalGuests`: the partner rows are auto-created, so
    // the full count is never 0 and this nudge could never fire.
    { key: "task_add_guests", done: invitedCount > 0, to: "/app/guests" },
    { key: "task_plan_budget", done: lines.length > 0, to: "/app/budget" },
    { key: "task_add_tables", done: tableCount > 0, to: "/app/seating" },
  ]
    .filter((n) => !n.done)
    .map((n) => ({ label: t(`dashboard.${n.key}`), to: n.to }));

  // ── Invite-partner inline card ────────────────────────────────────────
  const inviteUrl = invite ? `${window.location.origin}/invite/${invite.token}` : null;
  // Did the invite go out by email? Either we just sent it this session
  // (sentToEmail) or it was hydrated from the server with an invited_email.
  // When set, the full card collapses to the compact "pending" banner. The
  // section stays mounted until partner B actually joins (partner_b_id).
  const invitedEmail = sentToEmail ?? invite?.invited_email ?? null;
  async function onSendInvite(e: FormEvent) {
    e.preventDefault();
    const trimmed = inviteEmail.trim();
    // Trivial email shape check — backend revalidates on its side.
    if (trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setInviteEmailError(t("dashboard.invite_email_invalid"));
      return;
    }
    // Own-email guard — the workspace caps at two people and the inviter is
    // already one of them, so self-invites would just confuse the flow. We
    // also reject server-side; this is the friendly first line.
    if (trimmed && currentUser && trimmed.toLowerCase() === currentUser.email.toLowerCase()) {
      setInviteEmailError(t("dashboard.invite_email_own"));
      return;
    }
    setInviteEmailError(null);
    setInviteSending(true);
    try {
      const r = await coupleApi.createInvite(trimmed ? { invited_email: trimmed } : {});
      setInvite(r.invite);
      if (trimmed) setSentToEmail(trimmed);
    } catch (err) {
      // Surface the server's own-email + already-pending codes inline so the
      // user understands what went wrong without a generic error toast.
      if (err instanceof ApiError) {
        const code = (err.detail as { code?: string } | null)?.code;
        if (code === "invite_own_email") {
          setInviteEmailError(t("dashboard.invite_email_own"));
        } else {
          toast.error(err.message);
        }
      } else {
        toast.error(t("common.error_generic"));
      }
    } finally {
      setInviteSending(false);
    }
  }
  function onCopy() {
    if (!inviteUrl) return;
    navigator.clipboard?.writeText(inviteUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }
  async function onGetLink() {
    setInviteEmailError(null);
    setInviteSending(true);
    try {
      const r = await coupleApi.createInvite({});
      setInvite(r.invite);
    } catch (err) {
      if (err instanceof ApiError) toast.error(err.message);
      else toast.error(t("common.error_generic"));
    } finally {
      setInviteSending(false);
    }
  }
  // Cancel the pending invite so the inviter can send to a different address
  // (e.g. they typo'd). Voids the backend record (we don't DELETE — schema is
  // additive-only, the audit trail keeps the original row) and then the form
  // re-renders for a fresh send. `inviteCancelling` state is declared with
  // the other hooks above the early returns.
  async function onCancelInvite() {
    setInviteCancelling(true);
    try {
      await coupleApi.cancelInvite();
      toast.success(t("dashboard.invite_cancelled"));
      setInvite(null);
      setSentToEmail(null);
      setInviteEmail("");
      setInviteEmailError(null);
      setCopied(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("common.error_generic"));
    } finally {
      setInviteCancelling(false);
    }
  }

  async function onNotifyDateChange() {
    if (data === "loading" || data === null) return;
    if (notifyableGuests === 0) {
      toast.error(t("dashboard.date_changed_no_emails"));
      return;
    }
    const ok = await confirm({
      title: t("dashboard.date_changed_confirm_title"),
      body: t("dashboard.date_changed_confirm_body", { n: notifyableGuests }),
      confirmLabel: t("dashboard.date_changed_confirm_yes"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    setNotifyingDateChange(true);
    try {
      const r = await coupleApi.notifyDateChange();
      toast.success(t("dashboard.date_changed_done", { count: r.notified_count }));
      // The backend clears `previous_wedding_date` after a successful
      // fan-out; refresh the couple so the banner disappears.
      const cur = await coupleApi.current();
      if (cur.couple) setData({ ...data, couple: cur.couple });
      publish("guests:changed");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setNotifyingDateChange(false);
    }
  }

  // Dismiss the banner without sending notifications. Just clears the
  // server-side snapshot and refreshes the couple so the banner disappears.
  // No confirm + no toast — the X icon is its own intent signal.
  async function onDismissDateChange() {
    if (data === "loading" || data === null) return;
    setDismissingDateChange(true);
    try {
      await coupleApi.dismissDateChange();
      const cur = await coupleApi.current();
      if (cur.couple) setData({ ...data, couple: cur.couple });
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setDismissingDateChange(false);
    }
  }

  async function saveWeddingDate(goal: WeddingDateGoal) {
    if (data === "loading" || data === null) return;
    try {
      const r = await coupleApi.update({ wedding_date_goal: goal });
      setData({ ...data, couple: r.couple });
    } catch {
      // Refetch on failure so the displayed date stays in sync with the DB.
      const r = await coupleApi.current();
      if (r.couple) setData({ ...data, couple: r.couple });
    }
  }

  async function saveBounds(min: number, max: number) {
    if (data === "loading" || data === null) return;
    try {
      const r = await coupleApi.update({
        // Editing the bounds promotes guest_count_goal to a range — that's
        // the model where min/max are first-class. Both pages re-derive
        // from this on next load, which is the sync the user asked for.
        guest_count_goal: { kind: "range", min, max, exact: null },
      });
      setData({ ...data, couple: r.couple });
    } catch {
      const r = await coupleApi.current();
      if (r.couple) setData({ ...data, couple: r.couple });
    }
  }

  async function saveCap(newCapHuf: number) {
    if (data === "loading" || data === null) return;
    try {
      const r = await coupleApi.update({
        budget_goal: { kind: "exact", exact_huf: newCapHuf, min_huf: null, max_huf: null },
      });
      setData({ ...data, couple: r.couple });
    } catch {
      const r = await coupleApi.current();
      if (r.couple) setData({ ...data, couple: r.couple });
    }
  }

  async function toggleCountLock() {
    if (data === "loading" || data === null) return;
    const next = !data.couple.planning_count_locked;
    try {
      const r = await coupleApi.update(
        next
          ? { planning_count_locked: true, planning_count: effectivePlanningCount }
          : { planning_count_locked: false },
      );
      setData({ ...data, couple: r.couple });
    } catch {
      const r = await coupleApi.current();
      if (r.couple) setData({ ...data, couple: r.couple });
    }
  }

  // Toggle freeze state for a category. Optimistic local update + server
  // PATCH — refetch on failure so the row reverts. The set lives on `couple`
  // so it survives reload and propagates to the budget page automatically.
  async function toggleFreeze(category: BudgetCategory) {
    if (data === "loading" || data === null) return;
    const current = data.couple.frozen_categories ?? [];
    const willFreeze = !current.includes(category);
    const next = willFreeze ? [...current, category] : current.filter((c) => c !== category);
    const factor = baselineCount > 0 ? effectivePlanningCount / baselineCount : 1;
    const rewriteLines = PER_GUEST_CATEGORIES.has(category) && factor !== 1;
    const sumFor = (ls: BudgetLine[]) =>
      ls.filter((l) => l.category === category).reduce((s, l) => s + l.planned_huf, 0);
    try {
      // Freeze: pin the displayed total (scaled) into planned_huf so the
      // lock captures what the user sees. Must precede the flag flip —
      // PATCH on a frozen line is rejected when planned_huf changes.
      let nextLines = lines;
      if (willFreeze && rewriteLines) {
        const displayed = Math.round(sumFor(lines) * factor);
        if (displayed > 0) {
          nextLines = await applyCategoryPlanned(
            category,
            displayed,
            lines,
            t(`budget.cat.${category}`),
          );
        }
      }
      const r = await coupleApi.update({ frozen_categories: next });
      // Unfreeze: planned_huf still holds the displayed total from the prior
      // freeze. Scaling is about to resume, so divide by factor to cancel it.
      // Has to run AFTER the flag flips for the same frozen-line guard.
      if (!willFreeze && rewriteLines) {
        const cur = sumFor(nextLines);
        if (cur > 0) {
          const perBaseline = Math.round(cur / factor);
          nextLines = await applyCategoryPlanned(
            category,
            perBaseline,
            nextLines,
            t(`budget.cat.${category}`),
          );
        }
      }
      setData({ ...data, couple: r.couple, lines: nextLines });
    } catch {
      const r = await coupleApi.current();
      const fresh = await budgetApi.listLines();
      if (r.couple) setData({ ...data, couple: r.couple, lines: fresh.lines });
    }
  }

  return (
    <div className="animate-fade-in-up">
      {/* Surfaces when both partners signed up separately. Hidden unless
       *  there's a pending partner-invite addressed to this user's email;
       *  joining purges the user's solo workspace (typed-phrase confirm). */}
      {!couple.partner_b_id && <PartnerMergeBanner onAccepted={() => window.location.reload()} />}
      {/* Surfaces when a planner invited this couple by email and the consent
       *  request is still pending — links to settings/workspace to approve.
       *  Hidden when there's no pending planner-initiated request. */}
      <PlannerApprovalBanner />
      {/* Greeting — time-of-day (+ holiday) aware, recomputed on every render
          so a couple who leaves the tab open into the evening isn't still
          told good morning. Shares the picker with the vendor dashboard
          (`lib/greeting.ts`); only the i18n namespace differs. */}
      <header className="mb-6">
        <h1 className="break-words font-grotesk text-3xl font-semibold leading-[1.05] tracking-[-0.02em] text-ink-900 hyphens-auto sm:text-4xl dark:text-paper-50">
          {t(`dashboard.greeting.${greetingKeyFor()}`, {
            name:
              greetingNameFor(currentUser?.full_name, [couple.bride_name, couple.groom_name]) ||
              couple.bride_name,
          })}
        </h1>
      </header>

      {/* ── Invite partner: stays mounted until partner B actually joins
      (partner_b_id set), so the couple always has a live reminder while
      they wait. Surfaced at the top of the dashboard so it's the first
      thing a solo planner sees. Three states:
        • no invite yet      → full card with the email-or-link form
        • link-only invite   → full card showing the shareable link to copy
        • email invite sent  → collapses to a slim "pending" banner
      The email/sent state survives reload because it's derived from
      invite.invited_email, not just the session flag. Hidden entirely in
      the demo workspace, since there's no real partner to invite there, and
      in day-of mode where the jumbo check-in panel takes over. */}
      {!dayOfMode &&
        !couple.is_demo &&
        !couple.partner_b_id &&
        (invitedEmail && !inviteBannerDismissed ? (
          // Slim pending banner: the email is out, we're waiting for them
          // to join. The X hides it for the session (doesn't cancel the invite).
          <section
            id="invite-partner"
            data-coach-target="partner-invite"
            className="card mb-8 flex flex-wrap items-center gap-x-4 gap-y-3 scroll-mt-24 !border-ink-900 dark:!border-paper-100/40"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blush-100 text-blush-800 dark:bg-blush-400/15 dark:text-blush-300">
              <Mail size={18} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ink-900 dark:text-paper-50">
                {t("dashboard.invite_sent", { email: invitedEmail })}
              </p>
              <p className="mt-0.5 text-xs text-ink-500 dark:text-umber-300">
                {t("dashboard.invite_pending_hint")}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" className="btn-ghost btn-sm" onClick={onCopy}>
                {copied ? t("dashboard.link_copied") : t("dashboard.copy_link")}
              </button>
              <button
                type="button"
                className="btn-ghost btn-sm text-ink-500 dark:text-umber-300"
                onClick={onCancelInvite}
                disabled={inviteCancelling}
              >
                {inviteCancelling ? t("dashboard.invite_cancelling") : t("dashboard.invite_cancel")}
              </button>
              <button
                type="button"
                aria-label={t("common.dismiss")}
                className="btn-ghost btn-sm !p-1.5 text-ink-400 dark:text-umber-400"
                onClick={() => {
                  setInviteBannerDismissed(true);
                  try {
                    sessionStorage.setItem("weddly.invite_banner_dismissed", "1");
                  } catch {
                    // ignore
                  }
                }}
              >
                <X size={14} aria-hidden />
              </button>
            </div>
          </section>
        ) : (
          // Full card: collect the partner's email or mint a shareable link.
          <section
            id="invite-partner"
            data-coach-target="partner-invite"
            className="card stationery mb-6 scroll-mt-24 !border-ink-900 !p-4 dark:!border-paper-100/40"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="!text-base">{t("dashboard.invite_partner")}</h2>
              </div>
              {inviteUrl && (
                <button
                  type="button"
                  className="btn-ghost btn-sm shrink-0 text-ink-500 dark:text-umber-300"
                  onClick={onCancelInvite}
                  disabled={inviteCancelling}
                >
                  {inviteCancelling
                    ? t("dashboard.invite_cancelling")
                    : t("dashboard.invite_cancel")}
                </button>
              )}
            </div>

            {!inviteUrl ? (
              <form className="mt-4" onSubmit={onSendInvite}>
                <label htmlFor="partner-email" className="field-label">
                  {t("dashboard.invite_email_label")}
                </label>
                {/* One row on desktop; on a phone the field and the primary
                    action each take a full, thumb-sized line of their own. The
                    field is 16px so iOS doesn't zoom on focus. */}
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    id="partner-email"
                    type="email"
                    autoComplete="email"
                    enterKeyHint="send"
                    className={`input min-h-11 min-w-0 flex-1 !text-base sm:!text-sm ${inviteEmailError ? "input-invalid" : ""}`}
                    placeholder={t("dashboard.invite_email_placeholder")}
                    value={inviteEmail}
                    disabled={inviteSending}
                    onChange={(e) => {
                      setInviteEmail(e.target.value);
                      if (inviteEmailError) setInviteEmailError(null);
                    }}
                    aria-invalid={inviteEmailError ? true : undefined}
                  />
                  <button
                    type="submit"
                    className="btn-primary min-h-11 w-full shrink-0 justify-center sm:w-auto"
                    disabled={inviteSending}
                  >
                    <Mail size={16} aria-hidden="true" />
                    {inviteSending ? t("dashboard.invite_sending") : t("dashboard.invite_send")}
                  </button>
                </div>
                {inviteEmailError && <p className="field-error">{inviteEmailError}</p>}
                {/* Link-share is the quiet second path: a text link, not a
                    third button competing with Send. */}
                <button
                  type="button"
                  className="mt-3 inline-flex min-h-9 items-center gap-1.5 text-sm font-medium text-ink-600 underline-offset-[0.2em] hover:text-ink-900 hover:underline disabled:opacity-50 dark:text-umber-200 dark:hover:text-paper-50"
                  onClick={onGetLink}
                  disabled={inviteSending}
                >
                  <Link2 size={14} aria-hidden="true" />
                  {t("dashboard.copy_link")}
                </button>
              </form>
            ) : (
              // Link-only path: submitted without an email, so we show the
              // shareable URL to copy. Cancel (in the header row) voids it.
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <input
                  className="input flex-1 !min-h-0 !py-1.5 font-mono !text-xs"
                  readOnly
                  value={inviteUrl}
                />
                <button type="button" className="btn-outline btn-sm" onClick={onCopy}>
                  {copied ? t("dashboard.link_copied") : t("dashboard.copy_link")}
                </button>
              </div>
            )}
          </section>
        ))}

      {/* ── Inline wedding-date picker dialog (CTA target). ──────────────
          Reuses the same WeddingDateGoal shape as the header/KPI inline
          pickers so save → KPI tile flip works without a refetch. */}
      <Dialog
        open={datePickerOpen}
        role="dialog"
        closeOnBackdrop
        title={t("dashboard.set_date_dialog_title")}
        onClose={() => {
          if (!datePickerSaving) setDatePickerOpen(false);
        }}
        footer={
          <>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => setDatePickerOpen(false)}
              disabled={datePickerSaving}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={
                datePickerSaving ||
                !(isPlausibleDateIso(datePickerDraft) && datePickerDraft >= todayIso())
              }
              onClick={async () => {
                if (!(isPlausibleDateIso(datePickerDraft) && datePickerDraft >= todayIso())) return;
                setDatePickerSaving(true);
                try {
                  await saveWeddingDate({
                    kind: "exact",
                    exact_date: datePickerDraft,
                    target_year: Number(datePickerDraft.slice(0, 4)),
                    target_month: Number(datePickerDraft.slice(5, 7)),
                    target_season: null,
                    target_quarter: null,
                  });
                  setDatePickerOpen(false);
                } finally {
                  setDatePickerSaving(false);
                }
              }}
            >
              {t("dashboard.set_date_dialog_save")}
            </button>
          </>
        }
      >
        <p className="mb-3">{t("dashboard.set_date_dialog_body")}</p>
        <CalendarPicker
          value={datePickerDraft || null}
          min={todayIso()}
          onSelect={(ymd) => setDatePickerDraft(ymd)}
          locale={locale}
        />
      </Dialog>

      <DeadlineShiftPrompt
        couple={couple}
        onCoupleChange={(next) =>
          setData((cur) => (cur === "loading" || cur === null ? cur : { ...cur, couple: next }))
        }
        onShifted={() => setTasksKey((k) => k + 1)}
      />

      {/* ── Date-changed banner ──────────────────────────────────────
          Shown when previous_wedding_date is set AND different from the
          current wedding_date. Backend snapshots the prior date the moment
          the couple edits it; we fan-out an email and clear the flag. */}
      {dateChanged && (
        <section
          className="stationery-blush mb-6 overflow-hidden rounded-2xl border-2 border-blush-500 shadow-soft"
          role="region"
          aria-label={t("dashboard.date_changed_title")}
        >
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-5 py-4">
            {/* Identity badge — single-glance signal of *what* changed before
                the eye lands on the title. Filled blush over the striped
                ground gives the alert a clear focal point. */}
            <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-blush-600 text-white shadow-soft dark:bg-blush-500 dark:text-paper-50">
              <CalendarClock size={22} aria-hidden="true" />
            </span>

            <div className="min-w-0 flex-1">
              <h2 className="font-grotesk text-xl font-semibold leading-tight text-blush-800 dark:text-blush-300">
                {t("dashboard.date_changed_title")}
              </h2>
              {/* Old → new chip row. Renders only when both dates are present
                  (defensive — `dateChanged` already implies they are, but
                  guards a malformed previous_wedding_date from breaking the
                  banner). */}
              {couple.previous_wedding_date && couple.wedding_date && (
                <p className="mt-1.5 inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  <span className="stat-num text-ink-500 line-through decoration-blush-400 decoration-2 dark:text-umber-300">
                    {formatDate(couple.previous_wedding_date, locale)}
                  </span>
                  <ArrowRight
                    size={14}
                    className="text-blush-500 dark:text-blush-300"
                    aria-hidden="true"
                  />
                  <span className="stat-num font-semibold text-ink-900 dark:text-paper-50">
                    {formatDate(couple.wedding_date, locale)}
                  </span>
                </p>
              )}
              <p className="mt-1 text-sm text-ink-700 dark:text-paper-100">
                {t("dashboard.date_changed_body")}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-blush-300 bg-white/70 text-blush-700 transition hover:border-blush-500 hover:bg-blush-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-blush-400/40 dark:bg-umber-800/70 dark:text-blush-300 dark:hover:border-blush-300 dark:hover:bg-blush-400/15"
                onClick={onDismissDateChange}
                disabled={dismissingDateChange || notifyingDateChange}
                aria-label={t("dashboard.date_changed_dismiss_aria")}
                title={t("dashboard.date_changed_dismiss_aria")}
              >
                <X size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="btn-success btn-lg shadow-soft"
                onClick={onNotifyDateChange}
                disabled={notifyingDateChange || dismissingDateChange}
              >
                <Mail size={16} aria-hidden="true" />
                {notifyingDateChange
                  ? t("dashboard.date_changed_sending")
                  : t("dashboard.date_changed_button")}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* ── Day-of mode ─────────────────────────────────────────────
          Engaged when daysUntil <= 1. Replaces the planning-mode KPI grid,
          tasks list and cost-planning panel with a compact, big-type
          jumbo: guest check-in URL, headline counts, dietary one-liner,
          schedule preview and print actions. */}
      {dayOfMode && (
        <DayOfPanel
          couple={couple}
          rsvpYes={rsvp.yes}
          checkedInToday={checkedInToday}
          dietary={dietary}
          schedule={schedule}
          isToday={daysUntil === 0}
        />
      )}

      {/* ── Caterer summary tile (planning mode, ≤7 days) ────────────
          Only useful in the final week — before that it's just noise.
          Stays hidden in day-of mode (the dietary line lives inside the
          DayOfPanel) and post-wedding. */}
      {!dayOfMode &&
        !weddingPast &&
        daysUntil !== null &&
        daysUntil >= 0 &&
        daysUntil <= 7 &&
        dietary !== null &&
        dietary.counted_guests > 0 && <CatererSummaryCard dietary={dietary} />}

      {/* ── KPI tiles — hidden in day-of mode; the DayOfPanel above
          surfaces a compact stat row instead. ──────────────────────── */}
      {!dayOfMode && (
        <section
          data-tour-target="dashboard-kpi"
          className="mb-6 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
        >
          {weddingPast ? (
            <PastWeddingTile
              label={t("dashboard.kpi_days_past")}
              message={t("dashboard.kpi_days_past_sub")}
            />
          ) : (
            <DaysToGoTile
              label={t("dashboard.kpi_days_label")}
              days={daysUntil}
              goal={couple.wedding_date_goal}
              createdAt={couple.created_at}
              onSave={saveWeddingDate}
            />
          )}
          <KpiTile
            label={t("dashboard.kpi_guests_label")}
            icon={<Users size={16} aria-hidden="true" />}
            tone="sage"
            value={
              <AnimatedNumber value={respondedCount} format={(n) => formatNumber(n, locale)} />
            }
            unit={
              guestDenominator > 0
                ? t("dashboard.kpi_guests_unit", { total: formatNumber(guestDenominator, locale) })
                : t("dashboard.kpi_guests_no_data")
            }
            progress={
              guestDenominator > 0
                ? Math.min(100, Math.round((respondedCount / guestDenominator) * 100))
                : null
            }
            onToggle={() => setRsvpOpen((v) => !v)}
            expanded={rsvpOpen}
            breakdown={
              <div>
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-umber-700">
                  <Segment
                    count={rsvp.yes}
                    total={Math.max(invitedCount, 1)}
                    className="bg-emerald-500"
                  />
                  <Segment
                    count={rsvp.maybe}
                    total={Math.max(invitedCount, 1)}
                    className="bg-amber-400"
                  />
                  <Segment
                    count={rsvp.no}
                    total={Math.max(invitedCount, 1)}
                    className="bg-red-500"
                  />
                  <Segment
                    count={rsvp.pending}
                    total={Math.max(invitedCount, 1)}
                    className="bg-slate-300"
                  />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-0.5">
                  {(
                    [
                      {
                        status: "yes",
                        swatch: "bg-emerald-500",
                        label: t("dashboard.rsvp_yes"),
                        value: rsvp.yes,
                      },
                      {
                        status: "maybe",
                        swatch: "bg-amber-400",
                        label: t("dashboard.rsvp_maybe"),
                        value: rsvp.maybe,
                      },
                      {
                        status: "no",
                        swatch: "bg-red-500",
                        label: t("dashboard.rsvp_no"),
                        value: rsvp.no,
                      },
                      {
                        status: "pending",
                        swatch: "bg-slate-300",
                        label: t("dashboard.rsvp_pending"),
                        value: rsvp.pending,
                      },
                    ] as const
                  ).map(({ status, swatch, label, value: v }) => (
                    <Link
                      key={status}
                      to={`/app/guests?rsvp=${status}`}
                      className="flex min-w-0 items-center justify-between rounded px-1 py-1 text-xs transition hover:bg-paper-100 dark:hover:bg-umber-700/60"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-umber-800 dark:text-paper-100">
                        <span
                          className={`inline-block h-2 w-2 shrink-0 rounded-full ${swatch}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{label}</span>
                      </span>
                      <span className="shrink-0 pl-1 font-semibold tabular-nums text-umber-900 dark:text-paper-50">
                        {formatNumber(v, locale)}
                      </span>
                    </Link>
                  ))}
                </div>
                {/* The onboarding goal, demoted to a footnote. It is the only
                    place the plan still appears on this tile, and it is worth
                    keeping: "126 invited, we planned for 120" is the sentence
                    a couple actually wants. Hidden when they never set one. */}
                {plannedCount !== null && (
                  <div className="mt-1 text-[10px] text-ink-400 dark:text-umber-400">
                    {t("dashboard.kpi_guests_planned", {
                      count: formatNumber(plannedCount, locale),
                    })}
                  </div>
                )}
              </div>
            }
          />
          <BudgetKpiTile
            label={t("dashboard.kpi_budget_label")}
            totalActual={totalActual}
            cap={cap}
            currency={currency}
            locale={locale}
            onSaveCap={saveCap}
            progress={spentPct}
            progressOver={cap !== null && totalActual > cap}
            lines={lines}
          />
          {eloping ? (
            <KpiTile
              label={t("dashboard.kpi_total_spend_label")}
              icon={<Coins size={16} aria-hidden="true" />}
              tone="ink"
              value={
                totalActual > 0 ? (
                  <AnimatedNumber
                    value={totalActual}
                    format={(n) => formatMoney(n, currency, locale)}
                  />
                ) : (
                  "-"
                )
              }
              unit={
                totalActual > 0
                  ? t("dashboard.kpi_total_spend_unit")
                  : t("dashboard.kpi_roi_no_data")
              }
            />
          ) : (
            // Planned cost-per-guest only. The "actual" half (cost ÷ confirmed
            // RSVPs) is intentionally absent — early in planning the figure
            // either dashes or whiplashes as RSVPs trickle in, which read more
            // as noise than signal.
            <KpiTile
              label={t("dashboard.kpi_roi_label")}
              icon={<Coins size={16} aria-hidden="true" />}
              tone="ink"
              value={
                roiPlanned !== null ? (
                  <AnimatedNumber
                    value={roiPlanned}
                    format={(n) => formatMoneyCompact(n, currency, locale)}
                  />
                ) : (
                  "-"
                )
              }
              unit={t("dashboard.kpi_roi_unit_planned", {
                n: formatNumber(effectivePlanningCount, locale),
              })}
              onToggle={topByPlanned.length > 0 ? () => setRoiOpen((v) => !v) : undefined}
              expanded={roiOpen}
              breakdown={
                <div>
                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-umber-700">
                    {topByPlanned.map(([cat, v]) => {
                      const total = topByPlanned.reduce((s, [, x]) => s + x.planned, 0);
                      return (
                        <div
                          key={cat}
                          className="h-full bg-ink-700 odd:opacity-60 even:opacity-90 dark:bg-paper-100"
                          style={{ width: `${Math.round((v.planned / total) * 100)}%` }}
                        />
                      );
                    })}
                  </div>
                  <div className="mt-2 flex flex-col gap-0.5">
                    {topByPlanned.map(([cat, v]) => {
                      const Icon = CATEGORY_ICONS[cat];
                      const perGuest =
                        effectivePlanningCount > 0
                          ? Math.round(v.planned / effectivePlanningCount)
                          : 0;
                      return (
                        <Link
                          key={cat}
                          to="/app/budget"
                          className="flex min-w-0 items-center justify-between rounded px-1 py-0.5 text-xs transition hover:bg-paper-100 dark:hover:bg-umber-700/60"
                        >
                          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-umber-800 dark:text-paper-100">
                            {Icon && <Icon size={10} aria-hidden className="shrink-0 opacity-60" />}
                            <span className="truncate">{t(`budget.cat.${cat}`)}</span>
                          </span>
                          <span className="shrink-0 pl-1 font-semibold tabular-nums text-umber-900 dark:text-paper-50">
                            {formatMoneyCompact(perGuest, currency, locale)}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              }
            />
          )}
        </section>
      )}

      {/* ── Planning-mode body — hidden in day-of mode so the screen
          stays focused on the jumbo check-in panel. ───────────────── */}
      {!dayOfMode && (
        <>
          {/* ── Post-wedding "rate your vendors" nudge — self-fetching, only shows
              once the wedding has passed and vendors are unrated. ── */}
          <RateVendorsCard weddingDate={couple.wedding_date} />

          {/* ── Kulcsinfó — venue map/phone + booked-supplier quick-dial. Self-fetching. ── */}
          <KeyInfoCard couple={couple} />

          {/* ── Couple's own upcoming tasks — self-fetching; renders its own empty states. ── */}
          <UpcomingTasksCard
            key={tasksKey}
            weddingDate={couple.wedding_date}
            nudges={setupNudges}
          />

          {/* ── Cost planning panel — full-width, inline-edit per category. ── */}
          <section data-tour-target="dashboard-budget" className="mb-8">
            <CostPlanningCard
              lines={lines}
              baseline={baselineCount}
              boundsMin={boundsMin}
              boundsMax={boundsMax}
              cap={cap}
              count={effectivePlanningCount}
              currency={currency}
              onCountChange={(n) => {
                // Local optimistic update + debounced server write. The lib
                // collapses a slider drag into one PATCH and re-publishes
                // across tabs so /app/budget + /app/suppliers stay in sync.
                setPlanningCount(n);
                writeCostPlanningCount(couple.id, n);
              }}
              onBoundsChange={saveBounds}
              onEditPlanned={setCategoryPlanned}
              onCapChange={saveCap}
              countLocked={couple.planning_count_locked}
              onCountLockToggle={toggleCountLock}
              frozenCategories={frozenCategoriesSet}
              onToggleFreeze={toggleFreeze}
              onAddCustomRow={addCustomRow}
              onEditCustomRowPlanned={setCustomRowPlanned}
              onRemoveCustomRow={removeCustomRow}
              // Clicking a row's amount on the dashboard should land the user
              // in the budget table at the same category — `cat-<slug>` is the
              // anchor each CategoryRow renders.
              amountLinkTo="/app/budget"
            />
          </section>

          {/* ── Spending charts — paid-vs-planned + category breakdown. ── */}
          <SpendingCharts lines={lines} currency={currency} locale={locale} t={t} />

          {/* ── Quick links ───────────────────────────────────────────── */}
          {/* Compact icon-only strip mirroring the sidebar (minus the current
           *  page) so the overview doubles as a hub on mobile. Hidden on lg+
           *  because the sidebar is permanently visible there and renders the
           *  same destinations with full labels — the icon strip would just
           *  duplicate navigation. */}
          <section className="lg:hidden">
            <h2 className="mb-3 font-grotesk text-base font-medium tracking-tight text-ink-700 dark:text-paper-100">
              {t("dashboard.quick_links_title")}
            </h2>
            {/* Eight quick-link pills laid out as an equal-column grid so they
             *  span the full container width — 4 columns on mobile, 8 on
             *  ≥sm. The pills inside stretch with the cells. */}
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
              <IconNavLink to="/app/guests" icon={<Users size={18} />} label={t("nav.guests")} />
              <IconNavLink to="/app/budget" icon={<Coins size={18} />} label={t("nav.budget")} />
              <IconNavLink
                to="/app/seating"
                icon={<Armchair size={18} />}
                label={t("nav.seating")}
              />
              <IconNavLink
                to="/app/schedule"
                icon={<CalendarClock size={18} />}
                label={t("nav.schedule")}
              />
              <IconNavLink
                to="/app/vendors"
                icon={<Store size={18} />}
                label={t("nav.suppliers")}
              />
              <IconNavLink
                to="/app/planning"
                icon={<ClipboardList size={18} />}
                label={t("nav.planning")}
              />
              <IconNavLink
                to="/app/honeymoon"
                icon={<Plane size={18} />}
                label={t("nav.honeymoon")}
              />
              <IconNavLink to="/app/media" icon={<Camera size={18} />} label={t("nav.media")} />
            </div>
          </section>
        </>
      )}

      {/* Couple-wide audit feed at the bottom of the dashboard. Collapsed
       *  by default; opens to a 14-day stream of who-changed-what. Moved
       *  here from /app/profile per the agent debate — "what changed"
       *  belongs on the overview, not in account settings. */}
      <ActivityPanel
        entries={activity}
        currentUserId={currentUser?.id ?? null}
        locale={locale}
        currency={currency}
        t={t}
      />
    </div>
  );
}

/** Colour identity per KPI tile — the accent lives on the icon chip only, so
 *  four otherwise-identical white cards read apart at a glance without any
 *  of them competing for "the" brand accent. */
type TileTone = "blush" | "sage" | "amber" | "ink";

const TILE_TONE_CLASSES: Record<TileTone, string> = {
  // Icons stay a single mono colour across every tile (owner direction) — the
  // named tones below still exist so callers compile, but every one resolves to
  // the same neutral chip rather than a per-tile accent.
  blush: "bg-ink-100 text-ink-700 dark:bg-ink-500/20 dark:text-ink-200",
  sage: "bg-ink-100 text-ink-700 dark:bg-ink-500/20 dark:text-ink-200",
  amber: "bg-ink-100 text-ink-700 dark:bg-ink-500/20 dark:text-ink-200",
  ink: "bg-ink-100 text-ink-700 dark:bg-ink-500/20 dark:text-ink-200",
};

function TileIcon({ tone, children }: { tone: TileTone; children: ReactNode }) {
  return (
    <span
      // Phones get the figure, not the medallion: in a two-up grid the icon
      // and the chart toggle left a money value about 80px to sit in.
      className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-full sm:inline-flex ${TILE_TONE_CLASSES[tone]}`}
      aria-hidden="true"
    >
      {children}
    </span>
  );
}

function KpiTile({
  label,
  icon,
  tone,
  value,
  unit,
  progress,
  progressOver,
  onToggle,
  expanded,
  breakdown,
}: {
  label: string;
  icon: ReactNode;
  tone: TileTone;
  value: ReactNode;
  unit: string;
  progress?: number | null;
  progressOver?: boolean;
  onToggle?: () => void;
  expanded?: boolean;
  breakdown?: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      title={label}
      className="card flex items-center gap-3 p-3 sm:p-4 !border-ink-700 dark:!border-paper-100"
    >
      <TileIcon tone={tone}>{icon}</TileIcon>
      {/* Collapsed: just value + unit (+ optional bar) → a tighter box so the
          bar-less tiles don't leave a white gap. Only grow to fit the taller
          breakdown when it's actually expanded. */}
      <div
        className={`min-w-0 flex-1 overflow-hidden ${expanded && breakdown ? "h-[6rem]" : "h-[4.75rem]"}`}
      >
        {expanded && breakdown ? (
          breakdown
        ) : (
          <>
            {/* The label is visible, not just a tooltip: a bare "0 of 1" with
                no noun is a number the couple has to decode. */}
            <div className="truncate text-[11px] font-semibold uppercase leading-tight tracking-[0.12em] text-ink-500 dark:text-umber-300">
              {label}
            </div>
            <div className="stat-num mt-1 truncate font-grotesk text-xl font-semibold leading-none tracking-tight text-ink-900 sm:text-2xl dark:text-paper-50">
              {value}
            </div>
            <div className="mt-1.5 truncate text-xs font-medium text-ink-400 dark:text-umber-400">
              {unit}
            </div>
            {progress !== undefined && progress !== null && (
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-umber-700">
                <div
                  className={`h-full rounded-full transition-all ${
                    progressOver ? "bg-blush-700 dark:bg-blush-400" : "bg-ink-700 dark:bg-paper-100"
                  }`}
                  style={{ width: `${Math.max(2, progress)}%` }}
                />
              </div>
            )}
          </>
        )}
      </div>
      {onToggle && (
        <button
          type="button"
          onClick={onToggle}
          className={`-mr-1.5 -mt-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors active:scale-[0.97] ${
            expanded
              ? "bg-paper-100 text-umber-600 dark:bg-umber-700 dark:text-umber-300"
              : "text-ink-400 hover:bg-paper-100 hover:text-ink-700 dark:text-umber-400 dark:hover:bg-umber-800 dark:hover:text-paper-100"
          }`}
          aria-label={expanded ? "Hide RSVP breakdown" : "Show RSVP breakdown"}
          aria-pressed={expanded}
        >
          <BarChart2 size={14} />
        </button>
      )}
    </div>
  );
}

/** Spent / cap KPI tile with an inline-editable cap. Cap renders as a full
 *  HU-formatted figure (no compact "5M" abbreviation) so the user sees the
 *  exact ceiling. Double-click on the cap drops it into edit mode; single
 *  click surfaces a toast hint about the double-click affordance to teach
 *  the gesture without arming it on accidental brushes. */
function BudgetKpiTile({
  label,
  totalActual,
  cap,
  currency,
  locale,
  onSaveCap,
  progress,
  progressOver,
  lines,
}: {
  label: string;
  totalActual: number;
  cap: number | null;
  currency: Currency;
  locale: Locale;
  onSaveCap: (next: number) => Promise<void>;
  progress: number | null;
  progressOver: boolean;
  lines: BudgetLine[];
}) {
  const { t } = useT();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);

  const topSpend = (() => {
    const agg = new Map<BudgetCategory, number>();
    for (const l of lines) {
      if (l.actual_huf > 0) agg.set(l.category, (agg.get(l.category) ?? 0) + l.actual_huf);
    }
    return [...agg.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  })();
  const maxSpend = topSpend[0]?.[1] ?? 1;

  function startEdit() {
    if (cap === null) return;
    setDraft(formatNumber(cap, locale));
    setEditing(true);
  }

  async function commit() {
    const digits = draft.replace(/\D/g, "");
    if (digits === "") {
      setEditing(false);
      return;
    }
    const n = Number(digits);
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000_000 || n === cap) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onSaveCap(Math.round(n));
    } finally {
      setSaving(false);
      setEditing(false);
    }
  }

  return (
    <div
      role="group"
      aria-label={label}
      title={label}
      className="card flex items-center gap-3 p-3 sm:p-4 !border-ink-700 dark:!border-paper-100"
    >
      <TileIcon tone="amber">
        <Wallet size={16} aria-hidden="true" />
      </TileIcon>
      <div className="min-w-0 flex-1">
        {chartOpen ? (
          <div className="h-[4.5rem] overflow-hidden">
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-umber-700">
              {topSpend.map(([cat, v]) => (
                <div
                  key={cat}
                  className="h-full bg-ink-700 odd:opacity-60 even:opacity-90 dark:bg-paper-100"
                  style={{ width: `${Math.round((v / maxSpend) * 100)}%` }}
                />
              ))}
            </div>
            <div className="mt-2 flex flex-col gap-0.5">
              {topSpend.map(([cat, v]) => {
                const Icon = CATEGORY_ICONS[cat];
                return (
                  <Link
                    key={cat}
                    to="/app/budget"
                    className="flex min-w-0 items-center justify-between rounded px-1 py-0.5 text-xs transition hover:bg-paper-100 dark:hover:bg-umber-700/60"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-umber-800 dark:text-paper-100">
                      {Icon && <Icon size={10} aria-hidden className="shrink-0 opacity-60" />}
                      <span className="truncate">{t(`budget.cat.${cat}`)}</span>
                    </span>
                    <span className="shrink-0 pl-1 font-semibold tabular-nums text-umber-900 dark:text-paper-50">
                      {formatMoneyCompact(v, currency, locale)}
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            <div className="stat-num truncate font-grotesk text-xl font-semibold leading-none tracking-tight text-ink-900 sm:text-2xl dark:text-paper-50">
              <AnimatedNumber
                value={totalActual}
                format={(n) => formatMoney(n, currency, locale)}
              />
            </div>
            <div className="mt-1.5 flex items-baseline gap-1 text-xs font-medium text-ink-400 dark:text-umber-400">
              {cap === null ? (
                <span>{t("dashboard.kpi_budget_no_cap")}</span>
              ) : editing ? (
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  autoFocus
                  disabled={saving}
                  value={draft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, "");
                    setDraft(digits === "" ? "" : formatNumber(Number(digits), locale));
                  }}
                  onBlur={commit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                    else if (e.key === "Escape") setEditing(false);
                  }}
                  aria-label={t("dashboard.kpi_budget_edit_aria")}
                  className="stat-num w-32 rounded border border-blush-500 bg-white px-1 py-1 text-center text-base font-semibold text-ink-900 focus:outline-none focus:ring-2 focus:ring-blush-100 sm:py-0.5 sm:text-xs dark:bg-umber-800 dark:text-paper-50"
                />
              ) : (
                <>
                  <span>{t("dashboard.kpi_budget_unit_connector")}</span>
                  <button
                    type="button"
                    onClick={() => toast.info(t("dashboard.kpi_budget_edit_hint"))}
                    onDoubleClick={startEdit}
                    title={t("dashboard.kpi_budget_edit_hint")}
                    aria-label={t("dashboard.kpi_budget_edit_aria")}
                    className="stat-num cursor-pointer underline decoration-dotted decoration-ink-400 underline-offset-4 transition hover:text-ink-900 hover:decoration-ink-700 dark:hover:text-paper-50 dark:hover:decoration-paper-100"
                  >
                    {formatMoney(cap, currency, locale)}
                  </button>
                </>
              )}
            </div>
            {progress !== null && (
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-umber-700">
                <div
                  className={`h-full rounded-full transition-all ${
                    progressOver ? "bg-blush-700 dark:bg-blush-400" : "bg-ink-700 dark:bg-paper-100"
                  }`}
                  style={{ width: `${Math.max(2, progress)}%` }}
                />
              </div>
            )}
          </>
        )}
      </div>
      {topSpend.length > 0 && (
        <button
          type="button"
          onClick={() => setChartOpen((v) => !v)}
          className={`shrink-0 flex items-center justify-center rounded p-1 transition-colors ${
            chartOpen
              ? "text-umber-600 dark:text-umber-300"
              : "text-ink-400 hover:text-ink-700 dark:text-umber-400 dark:hover:text-paper-100"
          }`}
          aria-label={chartOpen ? "Hide breakdown" : "Show breakdown"}
          aria-pressed={chartOpen}
        >
          <BarChart2 size={14} />
        </button>
      )}
    </div>
  );
}

/** Clickable variant of the days-countdown KPI. Tapping the tile swaps the
 *  big number for an inline `<input type="date">` so couples can shift the
 *  date without leaving the dashboard. Reuses the same WeddingDateGoal
 *  shape as the header `<EditableWeddingDate>` widget. */
function DaysToGoTile({
  label,
  days,
  goal,
  createdAt,
  onSave,
}: {
  label: string;
  days: number | null;
  goal: WeddingDateGoal;
  createdAt: number;
  onSave: (next: WeddingDateGoal) => Promise<void>;
}) {
  const { t, locale } = useT();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const planningPct = (() => {
    if (!goal.exact_date) return null;
    const weddingMs = new Date(goal.exact_date).getTime();
    const nowMs = Date.now();
    const totalMs = weddingMs - createdAt;
    if (totalMs <= 0) return null;
    return Math.max(0, Math.min(100, Math.round(((nowMs - createdAt) / totalMs) * 100)));
  })();
  const daysElapsed = Math.max(0, Math.floor((Date.now() - createdAt) / 86_400_000));

  useEffect(() => {
    if (!editing) return;
    const onMouse = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setEditing(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setEditing(false);
    };
    document.addEventListener("mousedown", onMouse);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouse);
      document.removeEventListener("keydown", onKey);
    };
  }, [editing]);

  async function commit(ymd: string) {
    if (!isPlausibleDateIso(ymd) || ymd < todayIso() || ymd === goal.exact_date) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onSave({
        kind: "exact",
        exact_date: ymd,
        target_year: Number(ymd.slice(0, 4)),
        target_month: Number(ymd.slice(5, 7)),
        target_season: null,
        target_quarter: null,
      });
    } finally {
      setSaving(false);
      setEditing(false);
    }
  }

  return (
    <div
      ref={wrapperRef}
      role="group"
      aria-label={label}
      title={label}
      className={`card relative flex gap-3 p-3 sm:p-4 !border-ink-700 dark:!border-paper-100 ${
        editing ? "items-start" : "items-center"
      }`}
    >
      <TileIcon tone="blush">
        <CalendarHeart size={16} aria-hidden="true" />
      </TileIcon>
      <div className={`min-w-0 flex-1 overflow-hidden ${chartOpen ? "h-[4.5rem]" : "h-[3.75rem]"}`}>
        {chartOpen && planningPct !== null ? (
          <div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-paper-200 dark:bg-umber-700">
              <div
                className="h-full rounded-full bg-ink-700 transition-all dark:bg-paper-100"
                style={{ width: `${planningPct}%` }}
              />
            </div>
            <div className="mt-2 text-left">
              <div className="stat-num truncate font-grotesk text-xl font-semibold leading-none tracking-tight text-ink-900 sm:text-2xl dark:text-paper-50">
                {planningPct}%
              </div>
              <div className="mt-1.5 text-xs font-medium text-ink-400 dark:text-umber-400">
                {t("dashboard.kpi_days_elapsed_progress", {
                  elapsed: formatNumber(daysElapsed, locale),
                  left: days !== null ? formatNumber(days, locale) : "-",
                })}
              </div>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            disabled={saving}
            title={t("dashboard.kpi_days_edit_hint")}
            aria-label={t("dashboard.kpi_days_edit_hint")}
            className="-my-1 block w-full rounded-lg py-1 text-left transition hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 disabled:opacity-60 dark:hover:bg-umber-700"
          >
            <div className="stat-num truncate font-grotesk text-xl font-semibold leading-none tracking-tight text-ink-900 sm:text-2xl dark:text-paper-50">
              {days !== null ? (
                <AnimatedNumber value={days} format={(n) => formatNumber(n, locale)} />
              ) : (
                "-"
              )}
            </div>
            <div className="mt-1.5 text-xs font-medium text-ink-400 dark:text-umber-400">
              {days !== null && goal.exact_date
                ? formatDateShort(goal.exact_date, locale)
                : t("dashboard.kpi_days_tbd")}
            </div>
          </button>
        )}
      </div>
      {planningPct !== null && (
        <button
          type="button"
          onClick={() => setChartOpen((v) => !v)}
          className={`shrink-0 flex items-center justify-center rounded p-1 transition-colors ${
            chartOpen
              ? "text-umber-600 dark:text-umber-300"
              : "text-ink-400 hover:text-ink-700 dark:text-umber-400 dark:hover:text-paper-100"
          }`}
          aria-label={chartOpen ? "Hide timeline" : "Show timeline"}
          aria-pressed={chartOpen}
        >
          <BarChart2 size={14} />
        </button>
      )}
      {!chartOpen && editing && (
        <CalendarPicker
          value={goal.exact_date ?? null}
          min={todayIso()}
          onSelect={(ymd) => void commit(ymd)}
          locale={locale}
        />
      )}
    </div>
  );
}

// Post-wedding celebration tile — a warm thank-you + congratulations, no
// actions and no title. It's purely a moment of delight once the wedding has
// passed; the seating PDF and guest export stay on their own pages, and
// archiving the workspace lives in the account settings danger zone. Deep
// crimson (`celebrate`) with white text so it stands apart from the light KPI
// tiles beside it; a filled white heart opens the two short sentences.
function PastWeddingTile({ label, message }: { label: string; message: string }) {
  return (
    <div className="flex flex-col justify-between rounded-2xl bg-celebrate p-4 text-paper-50 shadow-soft sm:p-5">
      <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-paper-50/15">
        <Heart size={15} fill="currentColor" className="text-paper-50" aria-hidden="true" />
      </span>
      <div className="mt-4">
        <p className="font-grotesk text-base font-semibold leading-snug tracking-tight text-paper-50 text-balance">
          {label}
        </p>
        <p className="mt-1 text-sm leading-snug text-paper-50/85 text-pretty">{message}</p>
      </div>
    </div>
  );
}

function Segment({
  count,
  total,
  className,
}: {
  count: number;
  total: number;
  className: string;
}) {
  if (count <= 0) return null;
  const pct = (count / total) * 100;
  return <div className={className} style={{ width: `${pct}%` }} aria-hidden="true" />;
}

/** Wrap a dashboard section so it renders as a collapsible disclosure on
 *  phones (default closed) and as a plain block on tablet+ (no summary,
 *  no chevron, always open). The user-facing intent is "let the dashboard
 *  breathe on mobile" without losing the section on a desktop where the
 *  cards already sit side-by-side.
 *
 *  The render switches forks per viewport so the title is mounted exactly
 *  once — earlier prototypes rendered both a summary chip and a body h2
 *  with the same copy and tripped `getByText` duplicate-match assertions
 *  whenever CSS wasn't loaded (test env). */
function MobileCollapsibleCard({
  title,
  trailing,
  className,
  bodyClassName,
  children,
  open: controlledOpen,
  onToggle,
}: {
  title: ReactNode;
  trailing?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
  /** Controlled open state — pass both to share one state across cards. Omit
   *  for the default self-managed (uncontrolled) behaviour. */
  open?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  // Collapsible on every viewport (open by default). The summary is the sole
  // header — title + trailing chip + chevron — so the title mounts exactly once
  // regardless of width (no duplicate body h2 to trip duplicate-text asserts).
  const [internalOpen, setInternalOpen] = useState(true);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  function handleToggle(next: boolean) {
    if (!isControlled) setInternalOpen(next);
    onToggle?.(next);
  }
  return (
    <details
      className={className}
      open={open}
      onToggle={(e) => handleToggle((e.target as HTMLDetailsElement).open)}
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 md:px-6 md:py-4 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0 flex-1 font-grotesk text-base font-medium text-umber-900 md:text-lg md:font-semibold dark:text-paper-50">
          {title}
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs text-umber-500 dark:text-umber-300">
          {trailing}
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={`transition-transform ${open ? "rotate-180" : ""}`}
          />
        </div>
      </summary>
      <div className={bodyClassName}>{children}</div>
    </details>
  );
}

function RsvpRow({
  status,
  swatch,
  label,
  value,
  total,
  locale,
}: {
  status: "yes" | "maybe" | "no" | "pending";
  swatch: string;
  label: string;
  value: number;
  total: number;
  locale: Locale;
}) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <li>
      <Link
        to={`/app/guests?rsvp=${status}`}
        className="-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-2 text-sm transition hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-300 dark:hover:bg-umber-700/60"
      >
        <span className="flex items-center gap-2.5 text-umber-900 dark:text-paper-50">
          <span className={`inline-block h-2.5 w-2.5 rounded-full ${swatch}`} aria-hidden="true" />
          {label}
        </span>
        <span className="stat-num inline-flex items-baseline gap-2 text-umber-900 dark:text-paper-50">
          <span className="text-base font-semibold tabular-nums">
            {formatNumber(value, locale)}
          </span>
          <span className="w-10 text-right text-xs tabular-nums text-umber-500 dark:text-umber-300">
            {pct}%
          </span>
        </span>
      </Link>
    </li>
  );
}

function IconNavLink({ to, icon, label }: { to: string; icon: JSX.Element; label: string }) {
  return (
    <Link
      to={to}
      title={label}
      aria-label={label}
      className="inline-flex h-10 w-full items-center justify-center rounded-full bg-paper-50 text-ink-700 ring-1 ring-paper-200 transition hover:bg-blush-100 hover:text-blush-700 hover:ring-blush-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-300 dark:bg-umber-800 dark:text-paper-100 dark:ring-umber-700 dark:hover:bg-blush-400/15 dark:hover:text-blush-300 dark:hover:ring-blush-400/40"
    >
      {icon}
    </Link>
  );
}

// ── Day-of dashboard panel ───────────────────────────────────────────
// Engaged on D-day and D-1. Big type, max-width 800px, jumbo URL on top.
// Keep this lean — the couple is mid-prep and the screen will be glanced
// at, not read. QR is intentionally deferred to v2 (no in-repo encoder).
function DayOfPanel({
  couple,
  rsvpYes,
  checkedInToday,
  dietary,
  schedule,
  isToday,
}: {
  couple: Couple;
  rsvpYes: number;
  checkedInToday: number;
  dietary: DietarySummary | null;
  schedule: ScheduleEvent[] | null;
  isToday: boolean;
}) {
  const { t, locale } = useT();
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [printing, setPrinting] = useState(false);

  // Public check-in URL — guests visit this on their phones at the door
  // and punch in the 8-character household code from their invite. Built from
  // window.location.origin so it tracks the deployment domain at runtime.
  const checkinUrl = typeof window !== "undefined" ? `${window.location.origin}/rsvp` : "/rsvp";

  async function onCopyCheckin() {
    if (!couple.slug) return;
    try {
      await navigator.clipboard?.writeText(checkinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked — fall back to surfacing the URL inline. The
      // big-text URL above the button stays readable in that case.
    }
  }

  async function onPrintPlaceCards() {
    if (printing) return;
    setPrinting(true);
    try {
      const blob = await fetchPdfBlob(placeCardsUrl({ onlyConfirmed: true }));
      const typed =
        blob.type === "application/pdf" ? blob : blob.slice(0, blob.size, "application/pdf");
      const url = URL.createObjectURL(typed);
      const a = document.createElement("a");
      a.href = url;
      a.download = "weddly-place-cards.pdf";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setPrinting(false);
    }
  }

  // Day-of dietary one-liner — pull only the buckets that have hits so the
  // strip stays clean. Order mirrors the caterer-summary card so caterers
  // get a consistent left-to-right read.
  function dietaryStrip(): string[] {
    if (!dietary) return [];
    const pieces: string[] = [];
    if (dietary.meal.vegetarian > 0) {
      pieces.push(
        `${formatNumber(dietary.meal.vegetarian, locale)} ${t("dashboard.caterer_label_vegetarian")}`,
      );
    }
    if (dietary.meal.vegan > 0) {
      pieces.push(
        `${formatNumber(dietary.meal.vegan, locale)} ${t("dashboard.caterer_label_vegan")}`,
      );
    }
    if (dietary.allergies.gluten > 0) {
      pieces.push(
        `${formatNumber(dietary.allergies.gluten, locale)} ${t("dashboard.caterer_label_gluten")}`,
      );
    }
    if (dietary.allergies.lactose > 0) {
      pieces.push(
        `${formatNumber(dietary.allergies.lactose, locale)} ${t("dashboard.caterer_label_lactose")}`,
      );
    }
    if (dietary.allergies.nut > 0) {
      pieces.push(
        `${formatNumber(dietary.allergies.nut, locale)} ${t("dashboard.caterer_label_nut")}`,
      );
    }
    return pieces;
  }

  // Top 3 upcoming events from today. We filter to events at or after the
  // current wall-clock minute so "Coming up next" reads honestly even
  // post-ceremony. The schedule is already sorted by `starts_at_minutes`
  // on the wire.
  const nowMinutes = (() => {
    const d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  })();
  const upcoming = (schedule ?? []).filter((e) => e.starts_at_minutes >= nowMinutes).slice(0, 3);

  const stripPieces = dietaryStrip();

  return (
    <div className="mx-auto mb-8 max-w-3xl">
      {/* Hero — Today / Tomorrow + big check-in URL. On phones
       *  the section collapses behind a disclosure so the dashboard's
       *  first scroll isn't a tall blush slab — the day-of label still
       *  reads in the summary and the check-in URL is one tap away. */}
      <MobileCollapsibleCard
        className="card mb-6 border-2 border-blush-200 bg-blush-50/40 text-center md:p-6 dark:border-blush-400/40 dark:bg-blush-400/15"
        bodyClassName="px-4 pb-4 md:px-0 md:pb-0"
        title={
          <span className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-blush-700 dark:text-blush-300">
            <QrCode size={14} aria-hidden="true" />
            {t("dashboard.day_of_mode_title")}
          </span>
        }
        trailing={
          <span className="font-mono text-[11px] uppercase">
            {isToday ? t("dashboard.day_of_today_label") : t("dashboard.day_of_tomorrow_label")}
          </span>
        }
      >
        <p className="hidden text-xs font-semibold uppercase tracking-[0.2em] text-blush-700 md:block dark:text-blush-300">
          {t("dashboard.day_of_mode_title")}
        </p>
        <p className="mt-2 hidden text-3xl font-grotesk text-ink-900 md:block dark:text-paper-50">
          {isToday ? t("dashboard.day_of_today_label") : t("dashboard.day_of_tomorrow_label")}
        </p>
        <h2 className="mt-6 flex items-center justify-center gap-2 text-base font-semibold text-ink-900 dark:text-paper-50">
          <QrCode size={18} aria-hidden="true" />
          {t("dashboard.day_of_checkin_title")}
        </h2>
        <p className="mx-auto mt-1 max-w-md text-sm text-ink-600 dark:text-umber-200">
          {t("dashboard.day_of_checkin_intro")}
        </p>
        {couple.slug ? (
          <>
            <button
              type="button"
              onClick={onCopyCheckin}
              className="mt-4 inline-block w-full max-w-xl rounded-2xl border border-ink-200 bg-white px-4 py-4 text-center font-mono text-xl tabular-nums text-ink-900 transition hover:border-ink-400 sm:text-2xl dark:border-umber-700 dark:bg-umber-800 dark:text-paper-50 dark:hover:border-umber-600"
              aria-label={t("dashboard.day_of_checkin_copy")}
            >
              {checkinUrl}
            </button>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-3">
              <span className="rounded-full bg-ink-900 px-3 py-1 text-xs font-medium uppercase tracking-wider text-paper-50 dark:bg-paper-50 dark:text-umber-900">
                {couple.slug}
              </span>
              <button type="button" className="btn-outline" onClick={onCopyCheckin}>
                <Clipboard size={14} />
                {copied ? t("dashboard.day_of_checkin_copied") : t("dashboard.day_of_checkin_copy")}
              </button>
              <a
                href={`/rsvp?couple=${encodeURIComponent(couple.slug)}&kiosk=1`}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary"
                title={t("dashboard.welcome_desk_help")}
              >
                <Tablet size={14} aria-hidden />
                {t("dashboard.welcome_desk_open")}
              </a>
            </div>
          </>
        ) : (
          <p className="mt-4 rounded-xl border border-blush-300 bg-white px-4 py-3 text-sm text-ink-700 dark:border-blush-400/40 dark:bg-umber-800 dark:text-paper-100">
            {t("dashboard.day_of_checkin_no_slug")}
          </p>
        )}
      </MobileCollapsibleCard>

      {/* Live stats — two big numbers. Big type so a glance at arm's
          length reads cleanly. */}
      <section className="mb-6 grid gap-3 sm:grid-cols-2">
        <DayOfStatTile
          label={t("dashboard.day_of_stats_yes")}
          value={<AnimatedNumber value={rsvpYes} format={(n) => formatNumber(n, locale)} />}
          icon={<Users size={18} aria-hidden="true" />}
        />
        <DayOfStatTile
          label={t("dashboard.day_of_stats_checked_in")}
          value={<AnimatedNumber value={checkedInToday} format={(n) => formatNumber(n, locale)} />}
          icon={<CalendarHeart size={18} aria-hidden="true" />}
        />
      </section>

      {/* Dietary one-liner — only render when there's actually something
          to say. The 0-counts path was just noise on early-fire dashboards. */}
      {stripPieces.length > 0 && (
        <section className="card mb-6">
          <h3 className="text-sm font-semibold text-ink-700 dark:text-paper-100">
            {t("dashboard.day_of_dietary_title")}
          </h3>
          <p className="mt-2 text-base text-ink-900 dark:text-paper-50">
            {stripPieces.join(" · ")}
          </p>
        </section>
      )}

      {/* Schedule preview — top 3 upcoming events. Click goes to the full
          schedule page so the couple can edit on the way. */}
      <section className="card mb-6">
        <div className="mb-3 flex items-baseline justify-between">
          <h3 className="text-sm font-semibold text-ink-700 dark:text-paper-100">
            {t("dashboard.day_of_schedule_title")}
          </h3>
          <Link
            to="/app/schedule"
            className="text-xs text-ink-500 underline-offset-2 hover:text-ink-900 hover:underline dark:text-umber-300 dark:hover:text-paper-50"
          >
            {t("dashboard.day_of_schedule_open")}
          </Link>
        </div>
        {schedule === null ? (
          <p className="text-sm text-ink-500 dark:text-umber-300">{t("common.loading")}</p>
        ) : upcoming.length === 0 ? (
          <p className="text-sm text-ink-500 dark:text-umber-300">
            {t("dashboard.day_of_schedule_empty")}
          </p>
        ) : (
          <ul className="divide-y divide-paper-200 dark:divide-umber-700">
            {upcoming.map((event) => (
              <li key={event.id} className="flex items-start gap-4 py-2.5">
                <span className="stat-num min-w-[3.5rem] shrink-0 text-base font-semibold tabular-nums text-ink-900 dark:text-paper-50">
                  {`${String(Math.floor(event.starts_at_minutes / 60)).padStart(2, "0")}:${String(
                    event.starts_at_minutes % 60,
                  ).padStart(2, "0")}`}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-ink-900 dark:text-paper-50">
                    {event.label}
                  </p>
                  {event.location && (
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-ink-500 dark:text-umber-300">
                      <MapPin size={12} aria-hidden="true" />
                      {event.location}
                    </p>
                  )}
                </div>
                {event.duration_minutes !== null && (
                  <span className="inline-flex items-center gap-1 text-xs text-ink-500 dark:text-umber-300">
                    <Clock size={12} aria-hidden="true" />
                    {event.duration_minutes}m
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Print actions — big buttons because the bridal party is opening
          this from a stressed phone, not a calm laptop. */}
      <section className="card">
        <h3 className="text-sm font-semibold text-ink-700 dark:text-paper-100">
          {t("dashboard.day_of_print_title")}
        </h3>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            className="btn-primary justify-center"
            onClick={onPrintPlaceCards}
            disabled={printing}
          >
            <Printer size={16} aria-hidden="true" />
            {printing ? t("schedule.saving") : t("dashboard.day_of_print_place_cards")}
          </button>
          <Link to="/app/seating" className="btn-outline justify-center">
            <Download size={16} aria-hidden="true" />
            {t("dashboard.day_of_print_seating")}
          </Link>
        </div>
      </section>
    </div>
  );
}

function DayOfStatTile({
  label,
  value,
  icon,
}: {
  label: string;
  value: ReactNode;
  icon: ReactNode;
}) {
  return (
    <div className="card text-center">
      <div className="flex items-center justify-center gap-2 text-xs uppercase tracking-wide text-ink-500 dark:text-umber-300">
        {icon}
        {label}
      </div>
      <div className="stat-num mt-2 text-4xl font-semibold leading-none text-ink-900 dark:text-paper-50">
        {value}
      </div>
    </div>
  );
}

// ── Caterer summary card ─────────────────────────────────────────────
// Visible in planning mode during the final week — gives the couple a
// copy-paste-ready block for the caterer email thread. Hidden in day-of
// mode (the DayOfPanel surfaces the same data inline).
function CatererSummaryCard({ dietary }: { dietary: DietarySummary }) {
  const { t, locale } = useT();
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  // Compose the copy-paste text. We deliberately keep this as a flat list
  // (one bucket per line) so it pastes cleanly into Gmail / Messenger and
  // the caterer can scan it without a table renderer.
  function composeText(): string {
    const lines: string[] = [];
    const pushIf = (label: string, value: number) => {
      if (value > 0) lines.push(`${label}: ${value}`);
    };
    pushIf(t("dashboard.caterer_label_meat"), dietary.meal.meat);
    pushIf(t("dashboard.caterer_label_fish"), dietary.meal.fish);
    pushIf(t("dashboard.caterer_label_vegetarian"), dietary.meal.vegetarian);
    pushIf(t("dashboard.caterer_label_vegan"), dietary.meal.vegan);
    pushIf(t("dashboard.caterer_label_child"), dietary.meal.child);
    pushIf(t("dashboard.caterer_label_none"), dietary.meal.none);
    // The couple's own options, under their own names. A caterer reading this
    // needs "Halal: 4", not "x1: 4".
    for (const c of dietary.custom_meals) pushIf(c.label, c.count);
    pushIf(t("dashboard.caterer_label_unspecified"), dietary.meal.unspecified);
    pushIf(t("dashboard.caterer_label_gluten"), dietary.allergies.gluten);
    pushIf(t("dashboard.caterer_label_milk_protein"), dietary.allergies.milk_protein);
    pushIf(t("dashboard.caterer_label_lactose"), dietary.allergies.lactose);
    pushIf(t("dashboard.caterer_label_nut"), dietary.allergies.nut);
    pushIf(t("dashboard.caterer_label_egg"), dietary.allergies.egg);
    pushIf(t("dashboard.caterer_label_fish_shellfish"), dietary.allergies.fish_shellfish);
    pushIf(t("dashboard.caterer_label_other"), dietary.allergies.other_text_count);
    lines.push("");
    lines.push(`(${t("dashboard.caterer_total", { n: dietary.counted_guests })})`);
    return lines.join("\n");
  }

  async function onCopy() {
    try {
      await navigator.clipboard?.writeText(composeText());
      setCopied(true);
      toast.success(t("dashboard.caterer_copied"));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("common.error_generic"));
    }
  }

  // Inline chips — only render the buckets with hits to keep the row
  // readable. Allergies sit alongside meals since the caterer needs them
  // together anyway.
  type Chip = { label: string; value: number };
  const chips: Chip[] = [
    { label: t("dashboard.caterer_label_meat"), value: dietary.meal.meat },
    { label: t("dashboard.caterer_label_fish"), value: dietary.meal.fish },
    { label: t("dashboard.caterer_label_vegetarian"), value: dietary.meal.vegetarian },
    { label: t("dashboard.caterer_label_vegan"), value: dietary.meal.vegan },
    { label: t("dashboard.caterer_label_child"), value: dietary.meal.child },
    ...dietary.custom_meals.map((c) => ({ label: c.label, value: c.count })),
    { label: t("dashboard.caterer_label_gluten"), value: dietary.allergies.gluten },
    { label: t("dashboard.caterer_label_milk_protein"), value: dietary.allergies.milk_protein },
    { label: t("dashboard.caterer_label_lactose"), value: dietary.allergies.lactose },
    { label: t("dashboard.caterer_label_nut"), value: dietary.allergies.nut },
    { label: t("dashboard.caterer_label_egg"), value: dietary.allergies.egg },
    {
      label: t("dashboard.caterer_label_fish_shellfish"),
      value: dietary.allergies.fish_shellfish,
    },
  ].filter((c) => c.value > 0);

  return (
    <section className="card mb-6 border border-blush-200 bg-blush-50/30 dark:border-blush-400/40 dark:bg-blush-400/15">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-ink-900 dark:text-paper-50">
            {t("dashboard.caterer_title")}
          </h2>
          <p className="mt-0.5 text-xs text-ink-500 dark:text-umber-300">
            {t("dashboard.caterer_sub")}
          </p>
        </div>
        <button type="button" className="btn-outline btn-sm" onClick={onCopy}>
          <Clipboard size={14} aria-hidden="true" />
          {copied ? t("dashboard.caterer_copied") : t("dashboard.caterer_copy")}
        </button>
      </div>
      {chips.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-2">
          {chips.map((c) => (
            <li
              key={c.label}
              className="inline-flex items-center gap-1.5 rounded-full bg-paper-100 px-3 py-1 text-xs text-ink-700 dark:bg-umber-700/60 dark:text-paper-100"
            >
              <span className="font-semibold tabular-nums text-ink-900 dark:text-paper-50">
                {formatNumber(c.value, locale)}
              </span>
              {c.label}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-ink-500 dark:text-umber-300">
          {t("dashboard.day_of_dietary_empty")}
        </p>
      )}
      <p className="mt-3 text-xs text-ink-500 dark:text-umber-300">
        {t("dashboard.caterer_total", { n: dietary.counted_guests })}
      </p>
    </section>
  );
}
