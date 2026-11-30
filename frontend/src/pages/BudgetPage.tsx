// Budget planner. Hero "cost planning" panel with a guest-count slider that
// re-prices per-guest categories live, plus an inline-editable line table.

import type { CoupleSupplier } from "@shared/couple_suppliers";
import {
  type BudgetCategory,
  type BudgetDocument,
  type BudgetLine,
  type BudgetPayment,
  type BudgetSnapshot,
  type Couple,
  type Currency,
} from "@shared/types";
import {
  ArrowUpRight,
  BarChart3,
  Check,
  ChevronDown,
  CircleCheck,
  Equal,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  MoreHorizontal,
  Paperclip,
  Plus,
  Receipt,
  RotateCcw,
  Save,
  Trash2,
  TriangleAlert,
  Upload,
  X,
  GripVertical,
} from "lucide-react";
import {
  type ChangeEvent,
  type FocusEvent,
  Fragment,
  memo,
  // Aliased: the bare name would shadow the DOM `MouseEvent` this file also
  // relies on for its document-level `mousedown` listeners.
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, useLocation } from "react-router-dom";
import {
  CATEGORY_ICONS,
  CostPlanningCard,
  CUSTOM_ICON_CHOICES,
  PER_GUEST_CATEGORIES,
  PLANNING_OVER_SHARE,
  resolveCustomIcon,
} from "../components/CostPlanningCard";
import { CurrencySelect } from "../components/CurrencySelect";
import { IncomeSection } from "../components/IncomeSection";

import { PaymentsDuePanel } from "../components/PaymentsDuePanel";
import { PaymentScheduleEditor } from "../components/DiyEntryModal";
import { Dialog, useConfirm, useEntryPrompt, useToast } from "../components/ui";
import { ApiError } from "../lib/api";
import {
  amountBody,
  budgetSubcategorySuggestions,
  commitLinePlan,
  createBudgetWriteQueue,
  guestCountBaseline,
  guestCountBounds,
  isCategoryHolderLine,
  isDefaultOtherLine,
  isNoopPlan,
  isSupplierManagedLine,
  mergeLines,
  planCategoryActual,
  planCategoryPaid,
  planCategoryPlanned,
} from "../lib/budget";
import {
  type CostPlanningSaveStatus,
  hydrateCostPlanningCount,
  readCostPlanningCount,
  readCostPlanningSaveStatus,
  subscribeCostPlanningCount,
  subscribeCostPlanningSaveStatus,
  writeCostPlanningCount,
} from "../lib/cost_planning";
import { fireConfetti } from "../lib/confetti";
import { useSubLineDrag } from "../lib/sub_line_drag";
import {
  budgetApi,
  budgetDocApi,
  budgetPaymentApi,
  coupleApi,
  coupleSupplierApi,
  guestApi,
} from "../lib/endpoints";
import {
  currencySymbol,
  formatDateMs,
  formatGroupedDigits,
  formatMoney,
  formatNumber,
  intlLocale,
  todayIso,
} from "../lib/format";
import { type Locale, useT } from "../lib/i18n";
import { useDocumentMeta } from "../lib/seo";
import { publish, subscribe } from "../lib/sync";

// Honeymoon is intentionally absent — its lines are managed on /app/honeymoon
// and shown as a single aggregated row in the table below.
// Same grouping as CostPlanningCard.CATEGORY_ORDER so the two pages stay
// aligned. Clusters: hosting/food → atmosphere & memories → couple appearance
// → guest experience → after-wedding, with clusters themselves ordered
// biggest-typical-spend first (see the full rationale on CATEGORY_ORDER).
const CATEGORIES: BudgetCategory[] = [
  "venue",
  "accommodation",
  "catering",
  "drinks",
  "cake_dessert",
  "photo_video",
  "music_dj",
  "decor_floral",
  "attire",
  "hair_makeup",
  "rings",
  "favours",
  "stationery",
  "transport",
  "honeymoon",
  "other",
];

/** Fall-back baseline if the couple hasn't picked a target headcount yet —
 *  the slider needs a denominator to do its scaling math. */
const DEFAULT_BASELINE = 100;

function baselineGuestCount(couple: Couple | null, totalGuests = 0): number {
  if (!couple) return DEFAULT_BASELINE;
  // Delegate to the shared helper so /app and /app/budget compute the
  // identical baseline — the user complained about divergence on the two
  // pages, and a single source of truth is the fix.
  return guestCountBaseline(couple, totalGuests);
}

function budgetCap(couple: Couple | null): number | null {
  if (!couple) return null;
  if (couple.budget_goal.kind === "exact") return couple.budget_goal.exact_huf;
  if (couple.budget_goal.kind === "range") return couple.budget_goal.max_huf;
  return null;
}

/** Strip every grouping separator our locales emit, so "350 000" (HU),
 *  "350,000" (EN) and "350.000" (ES) all parse to the same integer.
 *  Deliberately locale-AGNOSTIC rather than locale-aware: a couple who
 *  switches language mid-edit, or pastes an amount copied from elsewhere,
 *  still gets the number they meant. `\s` is what covers the non-breaking and
 *  narrow spaces `Intl` actually emits; a literal " " would not. */
function parseAmountInput(raw: string): number | null {
  const cleaned = raw.replace(/[\s. ]/g, "").replace(/,/g, "");
  if (cleaned === "") return 0;
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000_000) return null;
  return Math.round(n);
}

/** Filename-friendly slug. "Allie & Noah" → "Allie-Noah". Strips diacritics so
 *  HU names like "Réka & Márton" become "Reka-Marton". */
function slugifyName(raw: string): string {
  const cleaned = raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip combining diacritical marks
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "wedding";
}

export default function BudgetPage() {
  const { t, locale } = useT();
  useDocumentMeta("seo.budget_title", "seo.budget_description");
  const confirm = useConfirm();
  const promptEntry = useEntryPrompt();
  const toast = useToast();
  const location = useLocation();
  const [lines, setLines] = useState<BudgetLine[]>([]);
  const [snapshots, setSnapshots] = useState<BudgetSnapshot[]>([]);
  // Uploaded invoices / receipts, keyed by scope below. Loaded alongside the
  // lines so the bill icon can show its count badge without a per-row fetch.
  const [documents, setDocuments] = useState<BudgetDocument[]>([]);
  // Timestamped payment ledger behind the PAID column, keyed by scope below.
  // Loaded alongside the lines so the record-payment dialog can show history
  // without a per-row fetch.
  const [budgetPayments, setBudgetPayments] = useState<BudgetPayment[]>([]);
  const [couple, setCouple] = useState<Couple | null>(null);
  // Invitee count from the guest list (partner rows excluded, same rule as
  // /app/guests). Null until loaded or if the fetch fails — the budget page
  // must not depend on it.
  const [guestListCount, setGuestListCount] = useState<number | null>(null);
  // DIY/booked suppliers — only their payment schedules matter here, for the
  // "Payments due" roll-up band above the budget table.
  const [coupleSuppliers, setCoupleSuppliers] = useState<CoupleSupplier[]>([]);
  // Slider state lives here so saveSnapshot() can read the current scenario
  // headcount and seed the snapshot-name suggestion.
  const [count, setCount] = useState<number | null>(null);
  const [countSaveStatus, setCountSaveStatus] = useState<CostPlanningSaveStatus>("idle");
  const [countChanged, setCountChanged] = useState(false);
  const [countUndo, setCountUndo] = useState<{ from: number; to: number } | null>(null);
  // Height of the pinned "Költségsorok" title block, which is where the
  // table's sticky column row has to start.
  const linesHeadRef = useRef<HTMLDivElement>(null);
  const [linesHeadHeight, setLinesHeadHeight] = useState(0);
  useEffect(() => {
    const el = linesHeadRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setLinesHeadHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const countGestureStartRef = useRef<number | null>(null);
  const countGestureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Snapshot id currently being restored — disables both action buttons on
   *  the affected card and shows an inline spinner. Null when idle. */
  const [restoringId, setRestoringId] = useState<number | null>(null);

  /** Categories whose individual lines the couple has opened for inspection —
   *  same session-only, starts-empty state as CostPlanningCard's own
   *  `expandedCategories`, kept as a separate Set here since the table and
   *  the cost-planning panel above it are independent UIs a couple can
   *  collapse/expand without the other following. */
  const [expandedCategories, setExpandedCategories] = useState<Set<BudgetCategory>>(
    () => new Set(),
  );
  const toggleExpandedCategory = useCallback((category: BudgetCategory) => {
    setExpandedCategories((cur) => {
      const next = new Set(cur);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }, []);

  /** Serialises writes per row/category. Without it, two quick drags on the
   *  same slider PATCH concurrently and the server keeps whichever response
   *  happens to land last; it also tells us when a slow response has been
   *  superseded so it can't overwrite a newer optimistic value. */
  const writes = useRef(createBudgetWriteQueue()).current;
  /** Freshest `updated_at` per line, stamped synchronously as each response
   *  lands. `lines` state can't serve as the If-Match source: a queued
   *  follow-up write starts as soon as the previous response resolves, which
   *  is before React has re-rendered with it — reading the version off state
   *  would send the pre-edit value and 409 the user against their own edit. */
  const versionsRef = useRef(new Map<number, number>());
  function stampVersions(rows: BudgetLine[]) {
    for (const row of rows) versionsRef.current.set(row.id, row.updated_at);
  }
  /** Adopt server rows: record their version, and unless this response has
   *  already been superseded, merge them into `lines` by id. Merging by id
   *  (never a wholesale array replace built from a stale snapshot) is what
   *  stops one row's save from reverting another row's in-flight edit. */
  function adoptRows(rows: BudgetLine[], latest: boolean) {
    stampVersions(rows);
    if (latest) setLines((prev) => mergeLines(prev, rows));
  }
  const ifMatchFor = (line: BudgetLine) => versionsRef.current.get(line.id) ?? line.updated_at;

  async function refresh() {
    try {
      const [linesR, snapsR, coupleR, suppliersR, docsR, paymentsR, guestsR] = await Promise.all([
        budgetApi.listLines(),
        budgetApi.listSnapshots(),
        coupleApi.current(),
        coupleSupplierApi.list(),
        budgetDocApi.list(),
        budgetPaymentApi.list(),
        guestApi.list().catch(() => null),
      ]);
      setGuestListCount(
        guestsR ? (guestsR.guests ?? []).filter((g) => !g.partner_role).length : null,
      );
      // Every list is coerced to an array before it reaches state. These are
      // rendered with `for…of` / `.map`, so one malformed body (or a response
      // that 200s with the wrong shape) doesn't misrender a section — it throws
      // during render and takes the whole page down to a white screen. Only
      // `suppliers` was guarded; the other five had the same exposure.
      const rows = linesR.lines ?? [];
      setLines(rows);
      stampVersions(rows);
      setSnapshots(snapsR.snapshots ?? []);
      setCouple(coupleR.couple);
      setCoupleSuppliers(suppliersR.suppliers ?? []);
      setDocuments(docsR.documents ?? []);
      setBudgetPayments(paymentsR.payments ?? []);
      // Seed the slider with the shared cost-planning count if /app/suppliers
      // or a prior session has one stored. Otherwise stay at `null` so the
      // slider defaults to the couple's onboarding target. Hydration moved
      // server-side via `couple.planning_count` (one-way local→server
      // migration is fire-and-forget inside `hydrateCostPlanningCount`).
      if (coupleR.couple) {
        hydrateCostPlanningCount(coupleR.couple);
        const stored = readCostPlanningCount(coupleR.couple.id);
        if (stored !== null) setCount(stored);
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  // Re-pull just the documents after an upload / delete — cheaper than a full
  // refresh and keeps the user's in-flight amount edits untouched.
  const reloadDocuments = useCallback(async () => {
    try {
      const r = await budgetDocApi.list();
      setDocuments(r.documents ?? []);
    } catch {
      // Non-fatal — the next full refresh will reconcile.
    }
  }, []);

  // Group documents by their scope ('cat:<category>' | 'line:<id>') so each
  // PaidCell can hand its bill icon the matching subset in O(1).
  const docsByScope = useMemo(() => {
    const map = new Map<string, BudgetDocument[]>();
    for (const doc of documents) {
      const list = map.get(doc.scope);
      if (list) list.push(doc);
      else map.set(doc.scope, [doc]);
    }
    return map;
  }, [documents]);

  // Re-pull just the payment ledger after a record / edit / delete — cheaper
  // than a full refresh and keeps in-flight amount edits untouched.
  const reloadPayments = useCallback(async () => {
    try {
      const r = await budgetPaymentApi.list();
      setBudgetPayments(r.payments ?? []);
    } catch {
      // Non-fatal — the next full refresh will reconcile.
    }
  }, []);

  // Group payments by scope ('cat:<category>' | 'line:<id>') so each PaidCell
  // can hand its dialog the matching history in O(1).
  const paymentsByScope = useMemo(() => {
    const map = new Map<string, BudgetPayment[]>();
    for (const p of budgetPayments) {
      const list = map.get(p.scope);
      if (list) list.push(p);
      else map.set(p.scope, [p]);
    }
    return map;
  }, [budgetPayments]);

  useEffect(() => {
    refresh();
  }, []);

  // Subscribe to cross-tab budget updates so a partner's edit in tab B
  // refreshes our view in tab A without a hard reload.
  useEffect(() => {
    return subscribe("budget:changed", () => {
      refresh();
    });
  }, []);

  // Mirror cross-tab cost-planning slider changes — e.g. partner B types a
  // new headcount on /app/suppliers in another tab, the slider here follows.
  useEffect(() => {
    if (!couple) return;
    return subscribeCostPlanningCount(couple.id, (next) => {
      if (next !== null) setCount(next);
    });
  }, [couple]);

  useEffect(() => {
    if (!couple) return;
    setCountSaveStatus(readCostPlanningSaveStatus(couple.id));
    return subscribeCostPlanningSaveStatus(couple.id, setCountSaveStatus);
  }, [couple]);

  // Persist every slider commit so /app/suppliers' Vendégszám filter picks
  // it up on the next mount. Self-tab navigation reads on mount; other tabs
  // see the change via the `storage` event handled above.
  useEffect(() => {
    if (!couple || count === null) return;
    writeCostPlanningCount(couple.id, count);
  }, [couple, count]);

  useEffect(
    () => () => {
      if (countGestureTimerRef.current) clearTimeout(countGestureTimerRef.current);
      if (countHighlightTimerRef.current) clearTimeout(countHighlightTimerRef.current);
      if (countUndoTimerRef.current) clearTimeout(countUndoTimerRef.current);
    },
    [],
  );

  const cap = budgetCap(couple);
  const baseline = baselineGuestCount(couple);
  const effectiveCount = count ?? baseline;
  // Slider bounds — sourced from couple.guest_count_goal so the dashboard
  // (/app) and /app/budget show the exact same numbers. Editing the bounds
  // here persists back to the goal, so the two pages stay in lockstep.
  const bounds = couple ? guestCountBounds(couple, baseline) : { min: 50, max: 150 };

  // Mirror perf-critical state into refs so the callbacks below can be
  // identity-stable via `useCallback([])`. Without this, every headcount
  // slider tick would change the callbacks' identity (because they close
  // over `lines` / `effectiveCount` / etc.), defeating React.memo on the
  // CategoryRow / CustomRow components inside CostPlanningCard.
  const linesRef = useRef(lines);
  const coupleRef = useRef(couple);
  const baselineRef = useRef(baseline);
  const effectiveCountRef = useRef(effectiveCount);
  useEffect(() => {
    linesRef.current = lines;
    coupleRef.current = couple;
    baselineRef.current = baseline;
    effectiveCountRef.current = effectiveCount;
  });

  const handleCountChange = useCallback((next: number) => {
    const previous = effectiveCountRef.current;
    if (next === previous) return;
    if (countGestureStartRef.current === null) countGestureStartRef.current = previous;
    effectiveCountRef.current = next;
    setCount(next);
    setCountChanged(true);

    if (countHighlightTimerRef.current) clearTimeout(countHighlightTimerRef.current);
    countHighlightTimerRef.current = setTimeout(() => setCountChanged(false), 1_200);

    if (countGestureTimerRef.current) clearTimeout(countGestureTimerRef.current);
    countGestureTimerRef.current = setTimeout(() => {
      const from = countGestureStartRef.current;
      countGestureStartRef.current = null;
      countGestureTimerRef.current = null;
      if (from === null || from === next) return;
      setCountUndo({ from, to: next });
      if (countUndoTimerRef.current) clearTimeout(countUndoTimerRef.current);
      // Long enough to notice a slide or typo on a phone, short enough that
      // the undo doesn't outlive the moment it was for.
      countUndoTimerRef.current = setTimeout(() => setCountUndo(null), 12_000);
    }, 500);
  }, []);

  const undoCountChange = useCallback(() => {
    const undo = countUndo;
    if (!undo) return;
    if (countUndoTimerRef.current) clearTimeout(countUndoTimerRef.current);
    setCountUndo(null);
    countGestureStartRef.current = null;
    effectiveCountRef.current = undo.from;
    setCount(undo.from);
    setCountChanged(true);
    if (countHighlightTimerRef.current) clearTimeout(countHighlightTimerRef.current);
    countHighlightTimerRef.current = setTimeout(() => setCountChanged(false), 1_200);
  }, [countUndo]);

  /** Centralised error handler — turns a typed ApiError into the right
   *  toast and triggers a refresh ONLY for concurrency conflicts (so the
   *  user's other typed values stay put). Generic network failures keep
   *  the user's local edit and offer a Retry. */
  function handleSaveError(e: unknown, retry: () => void) {
    if (e instanceof ApiError && e.status === 409) {
      // Server attaches `{ code: "frozen" }` when a write hits a frozen
      // category — distinguish that from a generic stale-row collision so
      // the user understands what they need to do (unfreeze first) rather
      // than "someone else edited this".
      const detailCode =
        e.detail && typeof e.detail === "object"
          ? (e.detail as { code?: unknown }).code
          : undefined;
      if (detailCode === "frozen") {
        toast.error(t("budget.frozen_save_failed"));
      } else {
        toast.error(t("budget.save_conflict"));
      }
      refresh();
      return;
    }
    toast.push({
      message: t("budget.save_failed_retry"),
      kind: "error",
      duration: 6000,
    });
    // Best-effort visible retry — the toast itself is short-lived, but
    // exposing a second toast with action would clutter the rail. We
    // simply re-trigger on tap via the button below.
    // (Keeping the closure here so the inline catch can call it after a
    // user-driven retry. The toast lib doesn't support actions today.)
    void retry;
  }

  /** Returns whether the write landed. Callers that only fire-and-forget can
   *  ignore it; the inline amount fields use it to decide whether they earned
   *  their saved tick, since a failure here is reported by toast and must not
   *  also be acknowledged as a save. */
  async function save(
    line: BudgetLine,
    key: "planned_huf" | "actual_huf" | "paid_huf",
    val: number,
  ): Promise<boolean> {
    // Functional updater so stale-closure callers (e.g. the useCallback'd
    // setCustomRowPlanned) still see the latest lines.
    setLines((prev) => prev.map((l) => (l.id === line.id ? { ...l, [key]: val } : l)));
    try {
      // Only the changed field goes over the wire. A full-row body also
      // carries `label`, and the backend clears `preset_key` whenever a label
      // is present — so every amount edit used to drop the row's preset name.
      // The If-Match version is read at send time (see `versionsRef`), which
      // is what stops a quick second edit on the same line from tripping the
      // OCC guard with a phantom "valaki más is szerkesztette" on solo edits.
      const { result, latest } = await writes.run(`line:${line.id}`, () =>
        budgetApi.updateLine(line.id, amountBody(key, val), { ifMatch: ifMatchFor(line) }),
      );
      adoptRows([result.line], latest);
      publish("budget:changed");
      return true;
    } catch (e) {
      handleSaveError(e, () => save(line, key, val));
      return false;
    }
  }

  async function saveNotes(line: BudgetLine, notes: string) {
    const trimmed = notes.trim();
    const nextNotes: string | null = trimmed.length > 0 ? trimmed : null;
    if (nextNotes === line.notes) return;
    setLines((prev) => prev.map((l) => (l.id === line.id ? { ...l, notes: nextNotes } : l)));
    try {
      const { result, latest } = await writes.run(`line:${line.id}`, () =>
        budgetApi.updateLine(line.id, { notes: nextNotes }, { ifMatch: ifMatchFor(line) }),
      );
      adoptRows([result.line], latest);
      publish("budget:changed");
    } catch (e) {
      handleSaveError(e, () => saveNotes(line, notes));
    }
  }

  async function addLineForCategory(category: BudgetCategory) {
    const label = t(`budget.cat.${category}`);
    try {
      const r = await budgetApi.createLine({
        category,
        label,
        planned_huf: 0,
        actual_huf: 0,
      });
      adoptRows([r.line], true);
      publish("budget:changed");
    } catch (e) {
      handleSaveError(e, () => addLineForCategory(category));
    }
  }

  const addCustomRow = useCallback(async function addCustomRow(
    label: string,
    plannedHuf: number,
    options?: { perGuest?: boolean; icon?: string | null },
    // Defaults to "other" so the two pre-existing "Új sor" affordances
    // (bottom of the desktop table, bottom of the mobile card list) don't
    // need to change at all. A per-category sub-item drawer passes its own
    // category so the line lands in that bucket instead of Egyéb.
    category: BudgetCategory = "other",
  ) {
    try {
      const r = await budgetApi.createLine({
        category,
        label,
        planned_huf: plannedHuf,
        actual_huf: 0,
        per_guest: options?.perGuest ?? false,
        icon: options?.icon ?? null,
      });
      adoptRows([r.line], true);
      publish("budget:changed");
    } catch (e) {
      handleSaveError(e, () => addCustomRow(label, plannedHuf, options, category));
    }
  }, []);

  /** Adds a sub-item under a category. A category's own amount lives on its
   *  holder line; once the couple starts splitting it, that amount moves into
   *  a sub-item named after the category, so the category's figure is always
   *  the sum of its sub-items and nothing is counted twice. The holder is
   *  zeroed last, and a failed zero rolls the new sub-item back. */
  async function addSubItem(
    category: BudgetCategory,
    label: string,
    plannedHuf: number,
    options?: { perGuest?: boolean; icon?: string | null },
  ) {
    const holder = linesRef.current.find(
      (l) =>
        l.category === category &&
        isCategoryHolderLine(l, category) &&
        !isSupplierManagedLine(l) &&
        (l.planned_huf > 0 || l.actual_huf > 0 || l.paid_huf > 0),
    );
    if (holder) {
      let created: BudgetLine | null = null;
      try {
        const r = await budgetApi.createLine({
          category,
          label: t(`budget.cat.${category}`),
          planned_huf: holder.planned_huf,
          actual_huf: holder.actual_huf,
          paid_huf: holder.paid_huf,
        });
        created = r.line;
        adoptRows([r.line], true);
        const { result, latest } = await writes.run(`line:${holder.id}`, () =>
          budgetApi.updateLine(
            holder.id,
            { planned_huf: 0, actual_huf: 0, paid_huf: 0 },
            { ifMatch: ifMatchFor(holder) },
          ),
        );
        adoptRows([result.line], latest);
      } catch (e) {
        if (created) {
          const createdId = created.id;
          await budgetApi.removeLine(createdId).catch(() => undefined);
          setLines((prev) => prev.filter((l) => l.id !== createdId));
        }
        handleSaveError(e, () => void addSubItem(category, label, plannedHuf, options));
        return;
      }
    }
    await addCustomRow(label, plannedHuf, options, category);
  }

  const setCustomRowPlanned = useCallback(async function setCustomRowPlanned(
    lineId: number,
    plannedHuf: number,
  ) {
    const line = linesRef.current.find((l) => l.id === lineId);
    if (!line) return;
    await save(line, "planned_huf", plannedHuf);
  }, []);

  const removeCustomRow = useCallback(async function removeCustomRow(lineId: number) {
    await removeLine(lineId);
  }, []);

  /** Aggregated "Egyéb" needs the same scaling math as the widget slider, but
   *  without dragging the custom rows along — they share `category === "other"`
   *  but live as their own rows in the table and would jump every time the
   *  user tweaks the Egyéb aggregate otherwise. `isDefaultOtherLine` (shared
   *  with CostPlanningCard) tells them apart in every UI language. */

  /** Plan the write, land it locally, THEN send it. The old order (await the
   *  PATCH, then replace the whole `lines` array) is what made the panel feel
   *  slow and jumpy: until the response came back the new amount lived only
   *  in the panel's transient drag preview, so touching another row wiped it;
   *  and the replacement array was built from a snapshot captured before any
   *  concurrent edit, so a slow save could silently revert a fast one.
   *  Reads `linesRef` rather than `lines` so the callback identity survives a
   *  headcount drag and React.memo on the rows keeps working. */
  /** Same success contract as `save` above — see its comment. A no-op plan
   *  reports `true`: nothing needed writing, so nothing failed. */
  const commitCategoryPlan = useCallback(async function commitCategoryPlan(
    category: BudgetCategory,
    plan: ReturnType<typeof planCategoryPlanned>,
    retry: () => void,
  ): Promise<boolean> {
    if (isNoopPlan(plan)) return true;
    setLines((prev) => mergeLines(prev, plan.updates));
    try {
      const { result, latest } = await writes.run(`cat:${category}:${plan.field}`, () =>
        commitLinePlan(plan),
      );
      adoptRows(result, latest);
      publish("budget:changed");
      return true;
    } catch (e) {
      handleSaveError(e, retry);
      return false;
    }
  }, []);

  const setAggregatedPlanned = useCallback(
    async function setAggregatedPlanned(category: BudgetCategory, newTotal: number) {
      return commitCategoryPlan(
        category,
        planCategoryPlanned(
          category,
          newTotal,
          linesRef.current,
          t(`budget.cat.${category}`),
          category === "other" ? isDefaultOtherLine : undefined,
        ),
        () => setAggregatedPlanned(category, newTotal),
      );
    },
    [t, commitCategoryPlan],
  );

  const setAggregatedActual = useCallback(
    async function setAggregatedActual(category: BudgetCategory, newTotal: number) {
      return commitCategoryPlan(
        category,
        planCategoryActual(
          category,
          newTotal,
          linesRef.current,
          t(`budget.cat.${category}`),
          category === "other" ? isDefaultOtherLine : undefined,
        ),
        () => setAggregatedActual(category, newTotal),
      );
    },
    [t, commitCategoryPlan],
  );

  const setAggregatedPaid = useCallback(
    async function setAggregatedPaid(category: BudgetCategory, newTotal: number) {
      return commitCategoryPlan(
        category,
        planCategoryPaid(
          category,
          newTotal,
          linesRef.current,
          category === "other" ? isDefaultOtherLine : undefined,
        ),
        () => setAggregatedPaid(category, newTotal),
      );
    },
    [commitCategoryPlan],
  );

  async function removeAllInCategory(category: BudgetCategory) {
    const candidates =
      category === "other"
        ? lines.filter(
            (l) => l.category === "other" && isDefaultOtherLine(l) && l.couple_supplier_id === null,
          )
        : lines.filter((l) => l.category === category && l.couple_supplier_id === null);
    if (candidates.length === 0) return;
    const ok = await confirm({
      title: t("common.confirm_delete_title"),
      body: t("common.confirm_delete_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await Promise.all(candidates.map((l) => budgetApi.removeLine(l.id)));
      const removed = new Set(candidates.map((l) => l.id));
      setLines((prev) => prev.filter((l) => !removed.has(l.id)));
      publish("budget:changed");
    } catch {
      const r = await budgetApi.listLines();
      setLines(r.lines);
      stampVersions(r.lines);
    }
  }

  const saveCap = useCallback(async function saveCap(newCapHuf: number) {
    try {
      const r = await coupleApi.update({
        budget_goal: { kind: "exact", exact_huf: newCapHuf, min_huf: null, max_huf: null },
      });
      setCouple(r.couple);
      publish("budget:changed");
    } catch (e) {
      handleSaveError(e, () => saveCap(newCapHuf));
    }
  }, []);

  const saveBounds = useCallback(async function saveBounds(min: number, max: number) {
    try {
      const r = await coupleApi.update({
        // Editing the bounds promotes guest_count_goal to a range so
        // /app and /app/budget read identical values next time.
        guest_count_goal: { kind: "range", min, max, exact: null },
      });
      setCouple(r.couple);
      publish("budget:changed");
    } catch (e) {
      handleSaveError(e, () => saveBounds(min, max));
    }
  }, []);

  /** Toggle the cost-planning headcount lock. Persists alongside the live
   *  count so the next time the page mounts the slider stays where the
   *  user left it. We also pin the active drag-display count into
   *  `planning_count` on lock so a partner opening the page on a fresh
   *  device sees the same number rather than the legacy baseline. */
  /** Declares planning over (or reopens it). Persists on the couple so the
   *  partner sees the same state. Read-time only: no amount is changed. */
  const togglePlanningClosed = useCallback(async (next: boolean) => {
    try {
      const r = await coupleApi.update({ planning_closed: next });
      setCouple(r.couple);
      publish("budget:changed");
    } catch (e) {
      handleSaveError(e, () => togglePlanningClosed(next));
    }
  }, []);

  const toggleCountLock = useCallback(async () => {
    const c = coupleRef.current;
    if (!c) return;
    const next = !c.planning_count_locked;
    const liveCount = effectiveCountRef.current;
    try {
      const r = await coupleApi.update(
        next
          ? { planning_count_locked: true, planning_count: liveCount }
          : { planning_count_locked: false },
      );
      setCouple(r.couple);
      publish("budget:changed");
    } catch (e) {
      handleSaveError(e, () => toggleCountLock());
    }
  }, []);

  // Reads through refs so identity stays stable across headcount-slider
  // drags (where `effectiveCount` would otherwise change every tick).
  const toggleFreeze = useCallback(
    async function toggleFreeze(category: BudgetCategory) {
      const couple = coupleRef.current;
      if (!couple) return;
      const lines = linesRef.current;
      const baseline = baselineRef.current;
      const effectiveCount = effectiveCountRef.current;
      const current = couple.frozen_categories ?? [];
      const willFreeze = !current.includes(category);
      const next = willFreeze ? [...current, category] : current.filter((c) => c !== category);
      const factor = baseline > 0 ? effectiveCount / baseline : 1;
      const rewriteLines = PER_GUEST_CATEGORIES.has(category) && factor !== 1;
      const sumFor = (ls: BudgetLine[]) =>
        ls.filter((l) => l.category === category).reduce((s, l) => s + l.planned_huf, 0);
      try {
        // Freeze: pin the displayed total (scaled) into planned_huf so the
        // lock captures what the user sees. Must precede the flag flip —
        // PATCH on a frozen line is rejected when planned_huf changes.
        if (willFreeze && rewriteLines) {
          const displayed = Math.round(sumFor(lines) * factor);
          if (displayed > 0) {
            const plan = planCategoryPlanned(
              category,
              displayed,
              lines,
              t(`budget.cat.${category}`),
            );
            if (!isNoopPlan(plan)) adoptRows(await commitLinePlan(plan), true);
          }
        }
        const r = await coupleApi.update({ frozen_categories: next });
        setCouple(r.couple);
        // Unfreeze: planned_huf still holds the displayed total written on the
        // prior freeze. Scaling is about to resume, so divide by factor to
        // cancel it — otherwise the display jumps by × factor on unfreeze.
        // Has to run AFTER the flag flips for the same frozen-line guard.
        if (!willFreeze && rewriteLines) {
          const cur = sumFor(linesRef.current);
          if (cur > 0) {
            const perBaseline = Math.round(cur / factor);
            const plan = planCategoryPlanned(
              category,
              perBaseline,
              linesRef.current,
              t(`budget.cat.${category}`),
            );
            if (!isNoopPlan(plan)) adoptRows(await commitLinePlan(plan), true);
          }
        }
        publish("budget:changed");
      } catch (e) {
        handleSaveError(e, () => toggleFreeze(category));
      }
    },
    [t],
  );

  const frozenCategoriesSet = useMemo(
    () => new Set<BudgetCategory>(couple?.frozen_categories ?? []),
    [couple?.frozen_categories],
  );

  // Headcount scaling factor. Per-guest categories' planned cost scales with
  // the live headcount on the CostPlanningCard above — the stored `planned_huf`
  // is the per-baseline-headcount amount, and the card displays it × factor.
  // The table below MUST apply the same factor or its planned figures (rows and
  // footer total) drift away from the card's total whenever the slider sits off
  // the baseline. That divergence was the reported "two disagreeing planned
  // totals on one screen" bug.
  const factor = baseline > 0 ? effectiveCount / baseline : 1;

  /** Planned amount to DISPLAY for a category bucket — scaled to the live
   *  headcount for per-guest categories (unless frozen), matching
   *  CostPlanningCard. Rounded at the bucket level so the figure is byte-for-
   *  byte identical to the card's per-category display. */
  const scaledCategoryPlanned = useCallback(
    (category: BudgetCategory, rawPlanned: number) => {
      const scales = PER_GUEST_CATEGORIES.has(category) && !frozenCategoriesSet.has(category);
      return scales ? Math.round(rawPlanned * factor) : rawPlanned;
    },
    [factor, frozenCategoriesSet],
  );

  /** Inverse of `scaledCategoryPlanned` — turn a user-typed DISPLAY amount on
   *  one of a category's own sub-item rows (its expanded drawer) back into
   *  the per-baseline value we persist. Scaling here rides the CATEGORY's
   *  per-guest membership, not the line's own `per_guest` flag — a named
   *  sub-item lives inside a real category bucket, whose scaling is already
   *  category-driven everywhere else on this page. */
  const unscaleCategoryPlanned = useCallback(
    (category: BudgetCategory, displayValue: number) => {
      const scales = PER_GUEST_CATEGORIES.has(category) && !frozenCategoriesSet.has(category);
      return scales && factor > 0 ? Math.round(displayValue / factor) : displayValue;
    },
    [factor, frozenCategoriesSet],
  );

  /** Planned amount to DISPLAY for a custom "other" row — scaled only when the
   *  row carries the `per_guest` flag, mirroring the card's custom slider. */
  const scaledCustomPlanned = useCallback(
    (line: BudgetLine) =>
      line.per_guest ? Math.round(line.planned_huf * factor) : line.planned_huf,
    [factor],
  );

  /** Inverse of `scaledCustomPlanned` — turn a user-typed DISPLAY amount back
   *  into the per-baseline value we persist, so editing a per-guest custom row
   *  in the table behaves exactly like dragging its slider on the card. */
  const unscaleCustomPlanned = useCallback(
    (line: BudgetLine, displayValue: number) =>
      line.per_guest && factor > 0 ? Math.round(displayValue / factor) : displayValue,
    [factor],
  );

  /** Moves a sub-line to another category. The line's planned cost moves
   *  with it, so the totals above update through `lines` immediately. A
   *  refusal (frozen category, a stale copy) puts the line back, and success
   *  offers a one-tap undo for a drop that landed on the wrong category. */
  async function moveSubLine(lineId: number, fromCategory: string, toCategory: string) {
    const line = linesRef.current.find((l) => l.id === lineId);
    if (!line) return;
    const place = (category: string) =>
      setLines((prev) =>
        prev.map((l) => (l.id === lineId ? { ...l, category: category as BudgetCategory } : l)),
      );
    place(toCategory);
    try {
      const { result, latest } = await writes.run(`line:${lineId}`, () =>
        budgetApi.updateLine(
          lineId,
          { category: toCategory as BudgetCategory },
          { ifMatch: ifMatchFor(line) },
        ),
      );
      adoptRows([result.line], latest);
      publish("budget:changed");
      toast.undo(t("budget.line_moved", { category: t(`budget.cat.${toCategory}`) }), () => {
        void moveSubLine(lineId, toCategory, fromCategory);
      });
    } catch (e) {
      place(fromCategory);
      handleSaveError(e, () => moveSubLine(lineId, fromCategory, toCategory));
    }
  }

  const subLineDrag = useSubLineDrag(moveSubLine);

  async function removeLine(id: number) {
    const ok = await confirm({
      title: t("common.confirm_delete_title"),
      body: t("common.confirm_delete_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    await budgetApi.removeLine(id);
    setLines((prev) => prev.filter((l) => l.id !== id));
  }

  async function saveSnapshot() {
    const suggested = t("budget.snapshot_default_name", {
      names: slugifyName(couple?.display_name ?? "wedding"),
      count: effectiveCount,
      date: todayIso(),
    });
    const name = await promptEntry({
      title: t("budget.save_snapshot"),
      label: t("budget.snapshot_name_label"),
      helperText: t("budget.snapshot_name_help"),
      placeholder: t("budget.snapshot_name_prompt"),
      defaultValue: suggested,
      confirmLabel: t("common.save"),
      cancelLabel: t("common.cancel"),
      validate: (v) => (v.trim().length === 0 ? t("budget.snapshot_name_label") : null),
    });
    if (!name) return;
    try {
      await budgetApi.createSnapshot({ name });
      const r = await budgetApi.listSnapshots();
      setSnapshots(r.snapshots);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("budget.snapshot_save_failed"));
    }
  }

  async function removeSnapshot(id: number) {
    const ok = await confirm({
      title: t("common.confirm_delete_title"),
      body: t("common.confirm_delete_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    await budgetApi.removeSnapshot(id);
    setSnapshots(snapshots.filter((s) => s.id !== id));
  }

  /** Replay a saved snapshot over the live budget. DIY-mirrored supplier
   *  lines survive because the backend preserves them in transaction; we
   *  still `refresh()` afterwards to pick up the restored rows + bumped
   *  updated_at values, then publish so other tabs follow. */
  async function restoreSnapshot(id: number) {
    const ok = await confirm({
      title: t("budget.snapshot_restore_confirm_title"),
      body: t("budget.snapshot_restore_confirm_body"),
      confirmLabel: t("budget.snapshot_restore_confirm_yes"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setRestoringId(id);
    try {
      const r = await budgetApi.restoreSnapshot(id);
      toast.success(t("budget.snapshot_restored", { n: r.restored_count }));
      await refresh();
      publish("budget:changed");
    } catch {
      // Don't rethrow — the toast is the user-facing signal. Keeping the
      // snapshot list intact lets the user retry without scrolling.
      toast.error(t("budget.snapshot_restore_failed"));
    } finally {
      setRestoringId(null);
    }
  }

  // Aggregate the live lines once for snapshot diff comparisons. Cheap; lines
  // count is small.
  const livePlannedTotal = useMemo(() => lines.reduce((s, l) => s + l.planned_huf, 0), [lines]);

  /** Live planned per category, summed from the raw `planned_huf` column
   *  rather than the headcount-scaled display value — the snapshot payload
   *  stores the same baseline units, so this is the only way the breakdown
   *  compares like with like. Same reasoning as `livePlannedTotal` above. */
  const livePlannedByCategory = useMemo(() => {
    const map = new Map<BudgetCategory, number>();
    for (const l of lines) map.set(l.category, (map.get(l.category) ?? 0) + l.planned_huf);
    return map;
  }, [lines]);

  // Dashboard "tap the amount" deep-link → /app/budget#cat-<category>. Scroll
  // the first table row of that category into view and focus its planned-huf
  // input so the user lands ready to type. Falls back to the CostPlanningCard
  // anchor (same id on the slider row) when the table is empty.
  useEffect(() => {
    const m = location.hash.match(/^#cat-([a-z_]+)$/);
    if (!m) return;
    const category = m[1];
    if (lines.length === 0) return;
    // The table tr carries `data-category`; the first matching row wins.
    const row = document.querySelector<HTMLElement>(`tr[data-category="${category}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    const input = row.querySelector<HTMLInputElement>('input[data-budget-planned="true"]');
    input?.focus();
    input?.select?.();
  }, [location.hash, lines]);

  // Honeymoon rolls up into a single read-only row on the budget table — the
  // sub-category breakdown lives on /app/honeymoon. We still feed all lines
  // (including honeymoon) into CostPlanningCard above so the total/category
  // sliders behave the same.
  const { tableLines, honeymoonAgg } = useMemo(() => {
    const others: BudgetLine[] = [];
    let planned = 0;
    let actual = 0;
    let count = 0;
    for (const l of lines) {
      if (l.category === "honeymoon") {
        planned += l.planned_huf;
        actual += l.actual_huf;
        count += 1;
      } else {
        others.push(l);
      }
    }
    return {
      tableLines: others,
      honeymoonAgg: count > 0 ? { planned, actual, count } : null,
    };
  }, [lines]);

  // Pre-bucket lines per CATEGORIES entry so the table render is O(N) instead
  // of O(N × 15). Previously every row did its own `lines.filter(...)` pass.
  // `other` is special — only default-labeled "Egyéb" rows aggregate into
  // the "other" bucket; custom rows render as their own rows below.
  const categoryBuckets = useMemo(() => {
    type Bucket = {
      lines: BudgetLine[];
      planned: number;
      actual: number;
      paid: number;
      editable: boolean;
      /** The supplier-owned lines inside this bucket, kept apart so the row can
       *  NAME them. A category row shows one aggregated number, and until it
       *  did this there was no way to get from "Zene / DJ, 120 000 Ft paid" back
       *  to the vendor that produced the figure without leaving the page. The
       *  label of a mirrored line is already the supplier's own name, so this
       *  costs no extra request. */
      sources: BudgetLine[];
    };
    const map = new Map<BudgetCategory, Bucket>();
    for (const cat of CATEGORIES) {
      map.set(cat, { lines: [], planned: 0, actual: 0, paid: 0, editable: true, sources: [] });
    }
    for (const l of lines) {
      if (l.category === "honeymoon") continue;
      if (l.category === "other" && !isDefaultOtherLine(l)) continue;
      const b = map.get(l.category);
      if (!b) continue;
      b.lines.push(l);
      b.planned += l.planned_huf;
      b.actual += l.actual_huf;
      b.paid += l.paid_huf;
      if (isSupplierManagedLine(l)) {
        b.editable = false;
        b.sources.push(l);
      }
    }
    return map;
  }, [lines]);
  const hasAnyTableRow = tableLines.length > 0 || honeymoonAgg !== null;

  // Sum across every line for the table's footer totals row. Delta only counts
  // rows that have a real actual spend — `actual_huf === 0` means the couple
  // hasn't paid yet, so a "negative delta" there is just the full plan
  // pretending to be an overage. Rolling those into the sum would make the
  // total delta meaningless. Matches the per-row rule below.
  const tableTotals = useMemo(() => {
    let planned = 0;
    let actual = 0;
    let paid = 0;
    let delta = 0;
    // Planned is summed from the SAME scaled per-bucket displays the rows show
    // — category buckets (per-guest categories scaled to headcount), honeymoon
    // (never scales), then custom rows — so the footer equals the sum of the
    // visible rows AND matches the CostPlanningCard's headcount-scaled total.
    // Actual/paid never scale, so they still sum the raw stored amounts.
    for (const [cat, b] of categoryBuckets) {
      const disp = scaledCategoryPlanned(cat, b.planned);
      planned += disp;
      actual += b.actual;
      paid += b.paid;
      if (b.actual > 0) delta += b.actual - disp;
    }
    if (honeymoonAgg) {
      planned += honeymoonAgg.planned;
      actual += honeymoonAgg.actual;
      // honeymoon paid is not tracked in the aggregate — pull it from lines.
      if (honeymoonAgg.actual > 0) delta += honeymoonAgg.actual - honeymoonAgg.planned;
    }
    for (const l of lines) {
      if (l.category === "honeymoon") paid += l.paid_huf;
      if (l.category === "other" && !isDefaultOtherLine(l)) {
        const disp = scaledCustomPlanned(l);
        planned += disp;
        actual += l.actual_huf;
        paid += l.paid_huf;
        if (l.actual_huf > 0) delta += l.actual_huf - disp;
      }
    }
    // Outstanding = what's been priced but not yet settled. Never negative.
    return { planned, actual, paid, remaining: Math.max(0, actual - paid), delta };
  }, [lines, categoryBuckets, honeymoonAgg, scaledCategoryPlanned, scaledCustomPlanned]);

  // Pulled once near the top so every money render below — table, totals,
  // snapshot card, breakdown dialog — shares one source of truth and stays
  // in sync with whatever the couple picked on /app/profile.
  const currency: Currency = couple?.currency ?? "HUF";

  // Mirrors the picker on /app/profile so the couple can switch display
  // currency without leaving /app/budget. Stored amounts keep their integer
  // values — only the symbol re-skins, matching ProfilePage.saveCurrency.
  async function saveCurrency(next: Currency) {
    if (next === currency) return;
    const ok = await confirm({
      title: t("profile.budget_currency_confirm_title"),
      body: t("profile.budget_currency_confirm_body"),
      confirmLabel: t("profile.budget_currency_confirm_yes"),
      cancelLabel: t("common.cancel"),
    });
    if (!ok) return;
    try {
      const r = await coupleApi.update({ currency: next });
      setCouple(r.couple);
      publish("budget:changed");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  // Realized spend across the budget — the denominator for the income
  // "recovered vs spent" report.
  const totalSpentHuf = useMemo(() => lines.reduce((a, l) => a + l.actual_huf, 0), [lines]);

  // Row selection for the table. Keys are `cat:<category>` for a category row
  // and `line:<id>` for a custom row. Sub-items are deliberately not
  // selectable: their parent category's total already includes them, so
  // letting both be picked would count the same euro twice.
  const [selectedRows, setSelectedRows] = useState<ReadonlySet<string>>(() => new Set());

  function toggleRowSelected(key: string) {
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // A click on a control inside the row (input, button, the payment dialog
  // rendered through a portal) must keep doing its own job, not toggle.
  // React bubbles portal events up the component tree, so the DOM check
  // `contains` is what separates "the row was clicked" from "something that
  // lives in a dialog was clicked".
  function handleRowClick(e: ReactMouseEvent<HTMLTableRowElement>, key: string) {
    const target = e.target as HTMLElement;
    if (!e.currentTarget.contains(target)) return;
    if (target.closest("button,a,input,select,textarea,label,[role='dialog']")) return;
    toggleRowSelected(key);
  }

  // Sum of the selected rows, built from the SAME per-row numbers the table
  // draws (scaled planned, raw actual/paid), so the bar and the rows agree.
  const selectionTotals = useMemo(() => {
    let count = 0;
    let planned = 0;
    let actual = 0;
    let paid = 0;
    let delta = 0;
    const linesById = new Map(lines.map((l) => [l.id, l] as const));
    for (const key of selectedRows) {
      if (key.startsWith("cat:")) {
        const cat = key.slice(4) as BudgetCategory;
        const b = categoryBuckets.get(cat);
        if (!b) continue;
        const disp = scaledCategoryPlanned(cat, b.planned);
        count += 1;
        planned += disp;
        actual += b.actual;
        paid += b.paid;
        if (b.actual > 0) delta += b.actual - disp;
      } else if (key.startsWith("line:")) {
        const line = linesById.get(Number(key.slice(5)));
        if (!line) continue;
        const disp = scaledCustomPlanned(line);
        count += 1;
        planned += disp;
        actual += line.actual_huf;
        paid += line.paid_huf;
        if (line.actual_huf > 0) delta += line.actual_huf - disp;
      }
    }
    return { count, planned, actual, paid, delta };
  }, [selectedRows, lines, categoryBuckets, scaledCategoryPlanned, scaledCustomPlanned]);

  // Whether a single amount has been entered anywhere yet. Onboarding seeds no
  // budget lines on purpose, so a fresh couple lands on fifteen category rows
  // reading zero — which looks like a broken page rather than an empty one.
  // Drives the lines section's sub-line copy (see `lines_all_zero`).
  const hasAnyAmount = useMemo(
    () => lines.some((l) => l.planned_huf > 0 || l.actual_huf > 0 || l.paid_huf > 0),
    [lines],
  );
  const planningClosed = couple?.planning_closed ?? false;
  const reachedPlanningOver =
    tableTotals.planned > 0 && tableTotals.actual >= tableTotals.planned * PLANNING_OVER_SHARE;
  const actualPrimary = planningClosed || reachedPlanningOver;
  // Declared over, the categories with nothing planned and nothing spent fold
  // into one toggle row, so the table reads as the plan that is still live.
  // The toggle brings them back; a reopened plan shows them all again.
  const [showEmptyCategories, setShowEmptyCategories] = useState(false);
  const isEmptyCategory = useCallback(
    (cat: BudgetCategory) => {
      if (cat === "honeymoon") return false;
      const b = categoryBuckets.get(cat);
      return (b?.planned ?? 0) === 0 && (b?.actual ?? 0) === 0;
    },
    [categoryBuckets],
  );
  const emptyCategoryCount = useMemo(
    () => CATEGORIES.filter(isEmptyCategory).length,
    [isEmptyCategory],
  );
  const foldEmptyCategories = planningClosed && !showEmptyCategories;

  /** Record a supplier installment as paid straight from the payments panel.
   *  The server recomputes the mirrored budget line's actual amount from the
   *  paid installments, so this needs a full refresh rather than a local
   *  patch — the budget table above changes too. */
  async function markInstallmentPaid(supplierId: string, installmentId: number) {
    try {
      await coupleSupplierApi.updateInstallment(supplierId, installmentId, { paid: true });
      await refresh();
      publish("budget:changed");
      toast.success(t("budget.payments_marked_paid"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** The supplier whose payment schedule is open from a budget row. Null when
   *  the dialog is shut. */
  const [scheduleSupplierId, setScheduleSupplierId] = useState<string | null>(null);
  const scheduleSupplier = useMemo(
    () => coupleSuppliers.find((s) => s.id === scheduleSupplierId) ?? null,
    [coupleSuppliers, scheduleSupplierId],
  );

  /** A payment recorded or changed in the schedule. The server has already
   *  moved the mirrored budget line's paid figure, so the supplier list takes
   *  the returned copy and the budget is re-read in full. */
  async function onScheduleChanged(updated: CoupleSupplier) {
    setCoupleSuppliers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    await refresh();
    publish("budget:changed");
  }

  return (
    <>
      {/* The page name repeats what the nav already says; only a sr-only copy
          stays for screen readers and heading structure. */}
      <h1 className="sr-only font-grotesk">{t("budget.title")}</h1>

      {/* The line being dragged, following the pointer. transform, not
       *  top/left, so it moves on the compositor. pointer-events-none keeps it
       *  from catching the drop target underneath. */}
      {subLineDrag.drag && (
        <div
          aria-hidden
          className="pointer-events-none fixed left-0 top-0 z-50 max-w-[16rem] truncate rounded-md border border-paper-300 bg-white px-2.5 py-1 text-xs font-medium text-ink-800 shadow-md dark:border-umber-600 dark:bg-umber-800 dark:text-paper-100"
          style={{
            transform: `translate(${subLineDrag.drag.x + 14}px, ${subLineDrag.drag.y + 14}px)`,
          }}
        >
          {subLineDrag.drag.label}
        </div>
      )}

      <PaymentsDuePanel
        suppliers={coupleSuppliers}
        currency={currency}
        locale={locale}
        onMarkPaid={markInstallmentPaid}
      />

      {scheduleSupplier && (
        <Dialog
          open
          onClose={() => setScheduleSupplierId(null)}
          role="dialog"
          title={scheduleSupplier.name}
          closeOnBackdrop
        >
          <PaymentScheduleEditor
            supplier={scheduleSupplier}
            currency={currency}
            onChange={onScheduleChanged}
          />
        </Dialog>
      )}

      <CostPlanningCard
        lines={lines}
        baseline={baseline}
        boundsMin={bounds.min}
        boundsMax={bounds.max}
        cap={cap}
        count={effectiveCount}
        guestListCount={guestListCount}
        planningClosed={couple?.planning_closed ?? false}
        onPlanningClosedChange={togglePlanningClosed}
        countLocked={couple?.planning_count_locked ?? false}
        onCountLockToggle={toggleCountLock}
        currency={currency}
        onCountChange={handleCountChange}
        countSaveStatus={countSaveStatus}
        countUndoAvailable={countUndo !== null}
        onUndoCountChange={undoCountChange}
        headcountChanged={countChanged}
        onBoundsChange={saveBounds}
        onEditPlanned={setAggregatedPlanned}
        onCapChange={saveCap}
        frozenCategories={frozenCategoriesSet}
        onToggleFreeze={toggleFreeze}
        showActualToggle
        onAddCustomRow={addCustomRow}
        onEditCustomRowPlanned={setCustomRowPlanned}
        onRemoveCustomRow={removeCustomRow}
        currencySelector={
          <CurrencySelect
            value={currency}
            onChange={saveCurrency}
            label={t("profile.budget_currency_label")}
            size="icon"
          />
        }
      />

      <section data-tour-target="budget-lines" className="mt-8">
        {/* Title and column labels stay pinned under the app header (69px)
         *  until the last row scrolls past: sticky is bounded by its parent,
         *  so the title releases at the end of this section and the column
         *  row at the end of the table. The column row sits right under the
         *  title, whose height is measured because the subtitle can wrap. */}
        <div
          ref={linesHeadRef}
          className="sticky top-[69px] z-20 bg-paper-100 pb-3 pt-2 dark:bg-umber-900"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-grotesk tracking-tight leading-tight">{t("budget.lines_title")}</h2>
            {reachedPlanningOver && !planningClosed && (
              <button
                type="button"
                onClick={() => void togglePlanningClosed(true)}
                className="inline-flex min-h-11 items-center rounded-full border border-ink-300 px-3 text-xs font-medium text-ink-800 transition hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 sm:min-h-9 dark:border-umber-600 dark:text-paper-100 dark:hover:bg-umber-700 dark:focus-visible:ring-paper-50"
              >
                {t("budget.declare_planning_over")}
              </button>
            )}
            {planningClosed && (
              <button
                type="button"
                onClick={() => void togglePlanningClosed(false)}
                className="inline-flex min-h-11 items-center rounded-full px-3 text-xs font-medium text-ink-500 underline underline-offset-2 transition hover:text-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 sm:min-h-9 dark:text-umber-300 dark:hover:text-paper-100"
              >
                {t("budget.reopen_planning")}
              </button>
            )}
          </div>
          {/* Before a single amount exists, the table is fifteen zero rows and
              "edit each line" is advice about nothing. Say where the numbers
              come from instead — the sliders above are the only edit surface
              for planned amounts. */}
          <p className="mt-0.5 text-sm text-ink-500 dark:text-umber-300">
            {t(hasAnyAmount ? "budget.lines_sub" : "budget.lines_all_zero")}
          </p>
        </div>

        {/* Mobile: each line is a stacked card so the planned/actual inputs
            get full width and the delta hugs the category header. Reuses the
            same setter + state as the desktop table. */}
        <div className="space-y-2 md:hidden">
          {CATEGORIES.map((cat) => {
            if (foldEmptyCategories && isEmptyCategory(cat)) return null;
            if (cat === "honeymoon") {
              return (
                <HoneymoonAggregateCard
                  key={cat}
                  planned={honeymoonAgg?.planned ?? 0}
                  actual={honeymoonAgg?.actual ?? 0}
                  locale={locale}
                  currency={currency}
                />
              );
            }
            const bucket = categoryBuckets.get(cat);
            const linesForCat = bucket?.lines ?? [];
            const planned = scaledCategoryPlanned(cat, bucket?.planned ?? 0);
            const actual = bucket?.actual ?? 0;
            const isFrozen = frozenCategoriesSet.has(cat);
            const editable = bucket?.editable ?? true;
            const canDelete = !isFrozen && linesForCat.length > 0 && editable;
            const isExpanded = expandedCategories.has(cat);
            // Same split rule as the desktop row: two or more sub-items make the
            // category's own figures the sum, so only the sub-items are typed.
            const subLines = linesForCat.filter((l) => !isCategoryHolderLine(l, cat));
            const holderHasAmount = linesForCat.some(
              (l) =>
                isCategoryHolderLine(l, cat) &&
                (l.planned_huf > 0 || l.actual_huf > 0 || l.paid_huf > 0),
            );
            const splitIntoSubItems = subLines.length >= 2 && !holderHasAmount;
            return (
              <Fragment key={cat}>
                <BudgetMobileCard
                  id={`cat-${cat}-mobile`}
                  category={cat}
                  dropOver={subLineDrag.drag?.over === cat}
                  planned={planned}
                  actual={actual}
                  paid={bucket?.paid ?? 0}
                  currency={currency}
                  locale={locale}
                  readOnlyPlanned={!editable || splitIntoSubItems}
                  readOnlyActual={!editable || splitIntoSubItems}
                  split={splitIntoSubItems}
                  subCount={subLines.length}
                  plannedMuted={actualPrimary}
                  canDelete={canDelete}
                  sources={bucket?.sources ?? []}
                  scope={`cat:${cat}`}
                  documents={docsByScope.get(`cat:${cat}`) ?? []}
                  payments={paymentsByScope.get(`cat:${cat}`) ?? []}
                  onPlannedCommit={(v) => setAggregatedPlanned(cat, v)}
                  onActualCommit={(v) => setAggregatedActual(cat, v)}
                  onPaidCommit={(v) => setAggregatedPaid(cat, v)}
                  onDocsChanged={reloadDocuments}
                  onPaymentsChanged={reloadPayments}
                  onDelete={() => removeAllInCategory(cat)}
                  expanded={isExpanded}
                  onToggleExpand={() => toggleExpandedCategory(cat)}
                />
                {/* Sub-item drawer — reuses BudgetMobileCustomCard verbatim
                 *  (it only cares about a BudgetLine id, not its category),
                 *  same as the desktop table's BudgetSubLineTr reuse. */}
                {isExpanded &&
                  subLines.map((line) => (
                    <BudgetMobileCustomCard
                      key={line.id}
                      line={line}
                      grip={subLineDrag.gripFor(line)}
                      dragging={subLineDrag.drag?.lineId === line.id}
                      dropTarget={
                        subLineDrag.drag !== null &&
                        subLineDrag.drag.over === line.category &&
                        subLineDrag.drag.lineId !== line.id
                      }
                      planned={scaledCategoryPlanned(cat, line.planned_huf)}
                      currency={currency}
                      locale={locale}
                      scope={`line:${line.id}`}
                      documents={docsByScope.get(`line:${line.id}`) ?? []}
                      payments={paymentsByScope.get(`line:${line.id}`) ?? []}
                      onPlannedCommit={(v) =>
                        save(line, "planned_huf", unscaleCategoryPlanned(cat, v))
                      }
                      onActualCommit={(v) => save(line, "actual_huf", v)}
                      onPaidCommit={(v) => save(line, "paid_huf", v)}
                      onDocsChanged={reloadDocuments}
                      onPaymentsChanged={reloadPayments}
                      onOpenSchedule={setScheduleSupplierId}
                      onDelete={() => removeLine(line.id)}
                      nested
                    />
                  ))}
                {isExpanded &&
                  subLines.length === 0 &&
                  budgetSubcategorySuggestions(cat, t).length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 px-1 pt-1">
                      <span className="text-[11px] font-medium uppercase tracking-wider text-ink-400 dark:text-umber-400">
                        {t("budget.subcategory_quick_add")}
                      </span>
                      {budgetSubcategorySuggestions(cat, t).map((s) => (
                        <button
                          key={s.slug}
                          type="button"
                          onClick={() => addSubItem(cat, s.label, 0, {})}
                          aria-label={`${t("budget.subcategory_quick_add")} ${s.label}`}
                          className="touch-hit inline-flex items-center gap-1 rounded-md border border-dashed border-paper-300 px-2 py-0.5 text-xs text-ink-500 transition hover:border-blush-300 hover:text-blush-700 dark:border-umber-700 dark:text-umber-300 dark:hover:border-blush-500 dark:hover:text-blush-300"
                        >
                          <Plus size={12} aria-hidden /> {s.label}
                        </button>
                      ))}
                    </div>
                  )}
                {isExpanded && (
                  <AddCustomRowMobile
                    onAdd={(label, plannedHuf, options) =>
                      addSubItem(cat, label, plannedHuf, options)
                    }
                  />
                )}
              </Fragment>
            );
          })}
          {lines
            .filter((l) => l.category === "other" && !isDefaultOtherLine(l))
            .map((line) => (
              <BudgetMobileCustomCard
                key={line.id}
                line={line}
                grip={subLineDrag.gripFor(line)}
                dragging={subLineDrag.drag?.lineId === line.id}
                dropTarget={
                  subLineDrag.drag !== null &&
                  subLineDrag.drag.over === line.category &&
                  subLineDrag.drag.lineId !== line.id
                }
                planned={scaledCustomPlanned(line)}
                currency={currency}
                locale={locale}
                scope={`line:${line.id}`}
                documents={docsByScope.get(`line:${line.id}`) ?? []}
                payments={paymentsByScope.get(`line:${line.id}`) ?? []}
                onPlannedCommit={(v) => save(line, "planned_huf", unscaleCustomPlanned(line, v))}
                onActualCommit={(v) => save(line, "actual_huf", v)}
                onPaidCommit={(v) => save(line, "paid_huf", v)}
                onDocsChanged={reloadDocuments}
                onPaymentsChanged={reloadPayments}
                onOpenSchedule={setScheduleSupplierId}
                onDelete={() => removeLine(line.id)}
              />
            ))}
          {planningClosed && emptyCategoryCount > 0 && (
            <button
              type="button"
              onClick={() => setShowEmptyCategories((v) => !v)}
              aria-expanded={showEmptyCategories}
              className="inline-flex min-h-11 items-center rounded-full px-3 text-xs font-medium text-ink-500 underline underline-offset-2 transition hover:text-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 sm:min-h-9 dark:text-umber-300 dark:hover:text-paper-100"
              style={{ touchAction: "manipulation" }}
            >
              {t(
                showEmptyCategories
                  ? "budget.empty_categories_hide"
                  : "budget.empty_categories_show",
                { count: emptyCategoryCount },
              )}
            </button>
          )}
          <AddCustomRowMobile onAdd={addCustomRow} />
        </div>

        {selectionTotals.count > 0 && (
          <div
            role="status"
            aria-live="polite"
            className="mb-2 hidden flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-blush-200 bg-blush-50/60 px-4 py-2.5 text-sm md:flex dark:border-blush-500/30 dark:bg-umber-800"
          >
            <span className="font-medium text-ink-900 dark:text-paper-50">
              {t("budget.selection_count", { count: selectionTotals.count })}
            </span>
            <span className="tabular-nums text-ink-700 dark:text-paper-200">
              <span className="text-ink-500 dark:text-umber-300">{t("budget.planned")} </span>
              {formatMoney(selectionTotals.planned, currency, locale)}
            </span>
            <span className="tabular-nums text-ink-700 dark:text-paper-200">
              <span className="text-ink-500 dark:text-umber-300">{t("budget.actual")} </span>
              {formatMoney(selectionTotals.actual, currency, locale)}
            </span>
            <span className="tabular-nums text-ink-700 dark:text-paper-200">
              <span className="text-ink-500 dark:text-umber-300">{t("budget.paid")} </span>
              {formatMoney(selectionTotals.paid, currency, locale)}
            </span>
            {selectionTotals.delta !== 0 && (
              <span className="tabular-nums text-ink-700 dark:text-paper-200">
                <span className="text-ink-500 dark:text-umber-300">{t("budget.delta")} </span>
                <span
                  className={
                    selectionTotals.delta > 0
                      ? "font-medium text-red-600 dark:text-red-400"
                      : "font-medium text-emerald-600 dark:text-emerald-400"
                  }
                >
                  {formatMoney(selectionTotals.delta, currency, locale)}
                </span>
              </span>
            )}
            <button
              type="button"
              onClick={() => setSelectedRows(new Set())}
              className="btn-ghost btn-sm ml-auto text-ink-600 hover:text-blush-700 dark:text-umber-300 dark:hover:text-blush-300"
            >
              {t("budget.selection_clear")}
            </button>
          </div>
        )}

        {/* overflow-clip, not overflow-hidden: it still rounds the corners
         *  but is not a scroll container, which would pin the sticky header
         *  to the card instead of the page. */}
        <div data-tour-target="budget-table" className="card hidden overflow-clip p-0 md:block">
          <table className="min-w-full text-sm">
            {/* The rule is an inset shadow because a collapsed-border table
             *  drops a thead border the moment the row goes sticky. */}
            <thead
              style={{ top: 69 + linesHeadHeight }}
              className="sticky z-10 bg-white text-left text-xs uppercase tracking-wide text-ink-500 shadow-[inset_0_-1px_0_theme(colors.paper.200)] dark:bg-umber-800 dark:text-umber-300 dark:shadow-[inset_0_-1px_0_theme(colors.umber.700)]"
            >
              <tr>
                <th className="px-4 py-3 font-medium">{t("budget.category")}</th>
                <th className="px-4 py-3 text-center font-medium">{t("budget.planned")}</th>
                <th className="px-4 py-3 text-center font-medium">{t("budget.actual")}</th>
                <th className="px-4 py-3 text-center font-medium">{t("budget.paid")}</th>
                <th className="hidden px-4 py-3 text-center font-medium sm:table-cell">
                  {t("budget.delta")}
                </th>
                <th className="w-10 px-2 py-3" />
              </tr>
            </thead>
            <tbody>
              {CATEGORIES.map((cat) => {
                if (foldEmptyCategories && isEmptyCategory(cat)) return null;
                if (cat === "honeymoon") {
                  // Honeymoon row stays read-only — its breakdown lives on
                  // /app/honeymoon. Render it at the same slot as the widget
                  // even when no honeymoon lines exist (0/0) so the two views
                  // stay element-aligned.
                  return (
                    <HoneymoonAggregateRow
                      key={cat}
                      planned={honeymoonAgg?.planned ?? 0}
                      actual={honeymoonAgg?.actual ?? 0}
                      locale={locale}
                      currency={currency}
                    />
                  );
                }
                // Bucket is precomputed once per `lines` change — see
                // `categoryBuckets` useMemo above. Avoids 15× O(N) filter
                // passes on every BudgetPage re-render.
                const bucket = categoryBuckets.get(cat);
                const linesForCat = bucket?.lines ?? [];
                const planned = scaledCategoryPlanned(cat, bucket?.planned ?? 0);
                const actual = bucket?.actual ?? 0;
                const delta = actual - planned;
                const isFrozen = frozenCategoriesSet.has(cat);
                // Lines from DIY suppliers are read-only here; if a category
                // is entirely supplier-managed the aggregate edit would fail,
                // so disable the inputs in that case.
                const editable = bucket?.editable ?? true;
                const canDelete = !isFrozen && linesForCat.length > 0 && editable;
                const isExpanded = expandedCategories.has(cat);
                // The category's own localized name identifies its anonymous
                // storage row (auto-created by the aggregate edit when the
                // category owned no lines). That row IS the aggregate — showing
                // it in the drawer made the category read as one of its own
                // subcategories.
                const subLines = linesForCat.filter((l) => !isCategoryHolderLine(l, cat));
                // Split into two or more sub-items: the category's own inputs
                // become the sum, so only the sub-items are typed. A holder that
                // still carries an amount (a category split before this rule)
                // keeps the category editable so that amount can be moved.
                const holderHasAmount = linesForCat.some(
                  (l) =>
                    isCategoryHolderLine(l, cat) &&
                    (l.planned_huf > 0 || l.actual_huf > 0 || l.paid_huf > 0),
                );
                const splitIntoSubItems = subLines.length >= 2 && !holderHasAmount;
                // Offer the defined subcategories (Fotó/Videó, …) as quick-add
                // chips only while the drawer holds no real sub-items — once
                // the couple has split the category, the promise is spent.
                const subcategorySuggestions = budgetSubcategorySuggestions(cat, t);
                return (
                  <Fragment key={cat}>
                    <tr
                      id={`cat-${cat}`}
                      data-category={cat}
                      data-drop-category={cat}
                      aria-selected={selectedRows.has(`cat:${cat}`)}
                      onClick={(e) => handleRowClick(e, `cat:${cat}`)}
                      className={`scroll-mt-24 cursor-pointer border-t border-paper-200 transition dark:border-umber-700 ${rowSurface(selectedRows.has(`cat:${cat}`))} ${subLineDrag.drag?.over === cat ? "bg-paper-100 shadow-[inset_0_0_0_2px_theme(colors.ink.300)]" : ""}`}
                    >
                      <td className="px-4 py-2 align-middle">
                        <div className="flex items-start gap-1.5">
                          {/* Chevron — reveals the category's own lines below
                           *  it (see BudgetSubLineTr), collapsed by default so
                           *  a category nobody has split still looks exactly
                           *  like it did before this row grew a drawer. */}
                          <button
                            type="button"
                            onClick={() => toggleExpandedCategory(cat)}
                            aria-expanded={isExpanded}
                            aria-label={t(
                              isExpanded
                                ? "budget.collapse_category_aria"
                                : "budget.expand_category_aria",
                              { category: t(`budget.cat.${cat}`) },
                            )}
                            className="relative touch-hit -ml-1 mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-400 transition hover:bg-paper-100 hover:text-ink-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 dark:text-umber-400 dark:hover:bg-umber-700 dark:hover:text-paper-100"
                          >
                            <ChevronDown
                              size={13}
                              aria-hidden
                              className={`transition-transform ${isExpanded ? "" : "-rotate-90"}`}
                            />
                          </button>
                          <CategoryCell category={cat} sources={bucket?.sources ?? []} />
                        </div>
                        {splitIntoSubItems && (
                          <p className="mt-0.5 pl-6 text-[11px] text-ink-400 dark:text-umber-400">
                            {t("budget.split_hint", { count: subLines.length })}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2 align-middle">
                        <HufInput
                          value={planned}
                          onCommit={(v) => setAggregatedPlanned(cat, v)}
                          readOnly={!editable || splitIntoSubItems}
                          sum={splitIntoSubItems}
                          dataKey="planned"
                          ariaLabel={t("budget.planned")}
                          compact={actualPrimary}
                          muted={actualPrimary}
                        />
                      </td>
                      <td className="px-4 py-2 align-middle">
                        <HufInput
                          value={actual}
                          onCommit={(v) => setAggregatedActual(cat, v)}
                          readOnly={!editable || splitIntoSubItems}
                          sum={splitIntoSubItems}
                          dataKey="actual"
                          ariaLabel={t("budget.actual")}
                          copySource={planned}
                        />
                      </td>
                      <td className="px-4 py-2 align-middle">
                        <PaidCell
                          paid={bucket?.paid ?? 0}
                          actual={actual}
                          readOnly={!editable}
                          scope={`cat:${cat}`}
                          documents={docsByScope.get(`cat:${cat}`) ?? []}
                          payments={paymentsByScope.get(`cat:${cat}`) ?? []}
                          currency={currency}
                          locale={locale}
                          onCommitAmount={(v) => setAggregatedPaid(cat, v)}
                          onDocsChanged={reloadDocuments}
                          onPaymentsChanged={reloadPayments}
                        />
                      </td>
                      <td className="hidden px-4 py-2 text-center align-middle tabular-nums sm:table-cell">
                        {actual > 0 && delta !== 0 && (
                          <span
                            className={
                              delta > 0
                                ? "font-medium text-red-600 dark:text-red-400"
                                : "font-medium text-emerald-600 dark:text-emerald-400"
                            }
                          >
                            {formatMoney(delta, currency, locale)}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right align-middle">
                        <button
                          type="button"
                          className="relative touch-hit btn-ghost btn-sm text-ink-500 hover:text-blush-700 disabled:cursor-not-allowed disabled:opacity-40 dark:text-umber-300 dark:hover:text-blush-300"
                          onClick={() => removeAllInCategory(cat)}
                          disabled={!canDelete}
                          aria-label={t("budget.delete")}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                    {/* Sub-item drawer — this category's real sub-items, editable
                     *  individually, plus (while it holds none) the defined
                     *  subcategory quick-adds and an "add item" row scoped to
                     *  it. The category's own aggregate row is filtered out
                     *  (`subLines`). */}
                    {isExpanded &&
                      subLines.map((line, i) => (
                        <BudgetSubLineTr
                          key={line.id}
                          last={i === subLines.length - 1}
                          line={line}
                          scaledPlanned={scaledCategoryPlanned(cat, line.planned_huf)}
                          unscalePlanned={(v) => unscaleCategoryPlanned(cat, v)}
                          currency={currency}
                          locale={locale}
                          docsByScope={docsByScope}
                          paymentsByScope={paymentsByScope}
                          onSave={save}
                          onDocsChanged={reloadDocuments}
                          onPaymentsChanged={reloadPayments}
                          onOpenSchedule={setScheduleSupplierId}
                          onDelete={removeLine}
                          grip={subLineDrag.gripFor(line)}
                          dragging={subLineDrag.drag?.lineId === line.id}
                          dropTarget={
                            subLineDrag.drag !== null &&
                            subLineDrag.drag.over === line.category &&
                            subLineDrag.drag.lineId !== line.id
                          }
                        />
                      ))}
                    {isExpanded && subcategorySuggestions.length > 0 && subLines.length === 0 && (
                      <tr className="border-t border-paper-200 dark:border-umber-700">
                        <td colSpan={6} className="px-4 py-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[11px] font-medium uppercase tracking-wider text-ink-400 dark:text-umber-400">
                              {t("budget.subcategory_quick_add")}
                            </span>
                            {subcategorySuggestions.map((s) => (
                              <button
                                key={s.slug}
                                type="button"
                                onClick={() => addSubItem(cat, s.label, 0, {})}
                                aria-label={`${t("budget.subcategory_quick_add")} ${s.label}`}
                                className="inline-flex items-center gap-1 rounded-md border border-dashed border-paper-300 px-2 py-0.5 text-xs text-ink-500 transition hover:border-blush-300 hover:text-blush-700 dark:border-umber-700 dark:text-umber-300 dark:hover:border-blush-500 dark:hover:text-blush-300"
                              >
                                <Plus size={12} aria-hidden /> {s.label}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                    {isExpanded && (
                      <AddCustomRowTr
                        onAdd={(label, plannedHuf, options) =>
                          addSubItem(cat, label, plannedHuf, options)
                        }
                      />
                    )}
                  </Fragment>
                );
              })}
              {/* Custom rows — `category="other"` lines whose label diverges
               *  from the default. Each is 1:1 with a BudgetLine so the
               *  inputs commit per-line. */}
              {lines
                .filter((l) => l.category === "other" && !isDefaultOtherLine(l))
                .map((line) => {
                  const plannedDisplay = scaledCustomPlanned(line);
                  const delta = line.actual_huf - plannedDisplay;
                  // SUPPLIER_TO_BUDGET folds planner fees, celebrants, rentals,
                  // accommodation and dance lessons into "other", so a mirrored
                  // line for any of those lands here rather than in a category
                  // bucket, carrying the business name as its label. This branch
                  // used to hand it three editable inputs and a delete button,
                  // every one of which the server answers with 409 locked. The
                  // row reads the same as the category rows now: owned by the
                  // supplier, and linked to the card where it can be changed.
                  const owned = isSupplierManagedLine(line);
                  const dragging = subLineDrag.drag?.lineId === line.id;
                  const dropTargetRow =
                    subLineDrag.drag !== null &&
                    subLineDrag.drag.over === line.category &&
                    subLineDrag.drag.lineId !== line.id;
                  return (
                    <tr
                      key={line.id}
                      data-budget-line-id={line.id}
                      data-category="other-custom"
                      data-drop-category={line.category}
                      aria-selected={selectedRows.has(`line:${line.id}`)}
                      onClick={(e) => handleRowClick(e, `line:${line.id}`)}
                      className={`cursor-pointer border-t border-paper-200 transition dark:border-umber-700 ${rowSurface(selectedRows.has(`line:${line.id}`))} ${dragging ? "opacity-50" : ""} ${dropTargetRow ? "shadow-[inset_0_0_0_2px_theme(colors.ink.300)]" : ""}`}
                    >
                      <td className="px-4 py-2 align-middle">
                        <div className="flex items-center gap-1">
                          {/* Grip: drag this line onto another category. */}
                          <button
                            type="button"
                            aria-label={t("budget.move_line_aria")}
                            title={t("budget.move_line_aria")}
                            {...subLineDrag.gripFor(line)}
                            style={{ touchAction: "none" }}
                            className="-ml-1 inline-flex h-6 w-5 shrink-0 cursor-grab select-none items-center justify-center rounded text-ink-300 hover:text-ink-600 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 dark:text-umber-500 dark:hover:text-umber-200"
                          >
                            <GripVertical size={14} strokeWidth={1.5} aria-hidden />
                          </button>
                          <CustomRowLabel
                            icon={line.icon}
                            label={line.label}
                            href={
                              owned
                                ? `/app/suppliers/${line.couple_supplier_id ?? line.listing_id}`
                                : null
                            }
                          />
                        </div>
                      </td>
                      <td className="px-4 py-2 align-middle">
                        <HufInput
                          value={plannedDisplay}
                          onCommit={(v) => save(line, "planned_huf", unscaleCustomPlanned(line, v))}
                          readOnly={owned}
                          dataKey="planned"
                          ariaLabel={t("budget.planned")}
                        />
                      </td>
                      <td className="px-4 py-2 align-middle">
                        <HufInput
                          value={line.actual_huf}
                          onCommit={(v) => save(line, "actual_huf", v)}
                          readOnly={owned}
                          dataKey="actual"
                          ariaLabel={t("budget.actual")}
                          copySource={plannedDisplay}
                        />
                      </td>
                      <td className="px-4 py-2 align-middle">
                        <PaidCell
                          paid={line.paid_huf}
                          actual={owned ? line.planned_huf : line.actual_huf}
                          readOnly={owned}
                          scope={`line:${line.id}`}
                          documents={docsByScope.get(`line:${line.id}`) ?? []}
                          payments={paymentsByScope.get(`line:${line.id}`) ?? []}
                          currency={currency}
                          locale={locale}
                          onCommitAmount={(v) => save(line, "paid_huf", v)}
                          onDocsChanged={reloadDocuments}
                          onPaymentsChanged={reloadPayments}
                          onOpenSchedule={
                            owned && line.couple_supplier_id
                              ? () => setScheduleSupplierId(line.couple_supplier_id)
                              : undefined
                          }
                        />
                      </td>
                      <td className="hidden px-4 py-2 text-center align-middle tabular-nums sm:table-cell">
                        {line.actual_huf > 0 && delta !== 0 && (
                          <span
                            className={
                              delta > 0
                                ? "font-medium text-red-600 dark:text-red-400"
                                : "font-medium text-emerald-600 dark:text-emerald-400"
                            }
                          >
                            {formatMoney(delta, currency, locale)}
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right align-middle">
                        {!owned && (
                          <button
                            type="button"
                            className="relative touch-hit btn-ghost btn-sm text-ink-500 hover:text-blush-700 dark:text-umber-300 dark:hover:text-blush-300"
                            onClick={() => removeLine(line.id)}
                            aria-label={t("budget.delete")}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              {planningClosed && emptyCategoryCount > 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-2 align-middle">
                    <button
                      type="button"
                      onClick={() => setShowEmptyCategories((v) => !v)}
                      aria-expanded={showEmptyCategories}
                      className="inline-flex min-h-11 items-center rounded-full px-3 text-xs font-medium text-ink-500 underline underline-offset-2 transition hover:text-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 sm:min-h-9 dark:text-umber-300 dark:hover:text-paper-100"
                      style={{ touchAction: "manipulation" }}
                    >
                      {t(
                        showEmptyCategories
                          ? "budget.empty_categories_hide"
                          : "budget.empty_categories_show",
                        { count: emptyCategoryCount },
                      )}
                    </button>
                  </td>
                </tr>
              )}
              <AddCustomRowTr onAdd={addCustomRow} />
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-paper-300 bg-paper-50 font-medium dark:border-umber-600 dark:bg-umber-800/40">
                <td className="px-4 py-3 align-middle text-ink-900 dark:text-paper-50">
                  {t("budget.lines_totals_label")}
                </td>
                <td
                  className={`px-4 py-3 text-center align-middle tabular-nums ${tableTotals.planned === 0 ? "text-ink-400 dark:text-umber-400" : "text-ink-900 dark:text-paper-50"}`}
                >
                  {formatMoney(tableTotals.planned, currency, locale)}
                </td>
                <td className="px-4 py-3 text-center align-middle tabular-nums text-ink-900 dark:text-paper-50">
                  {formatMoney(tableTotals.actual, currency, locale)}
                </td>
                <td className="px-4 py-3 text-center align-middle tabular-nums text-ink-900 dark:text-paper-50">
                  {formatMoney(tableTotals.paid, currency, locale)}
                  {tableTotals.remaining > 0 && (
                    <span className="mt-0.5 block text-xs font-normal text-ink-500 dark:text-umber-300">
                      {t("budget.remaining_label", {
                        amount: formatMoney(tableTotals.remaining, currency, locale),
                      })}
                    </span>
                  )}
                </td>
                <td className="hidden px-4 py-3 text-center align-middle tabular-nums sm:table-cell">
                  {tableTotals.delta !== 0 && (
                    <span
                      className={
                        tableTotals.delta > 0
                          ? "text-red-600 dark:text-red-400"
                          : "text-emerald-600 dark:text-emerald-400"
                      }
                    >
                      {formatMoney(tableTotals.delta, currency, locale)}
                    </span>
                  )}
                </td>
                <td className="px-2 py-3" />
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <section className="mt-8">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-grotesk tracking-tight leading-tight">
              {t("budget.snapshots_title")}
            </h2>
            <p className="mt-0.5 text-sm text-ink-500 dark:text-umber-300">
              {t("budget.snapshots_sub")}
            </p>
          </div>
          <button type="button" className="btn-outline shrink-0" onClick={saveSnapshot}>
            <Save size={16} /> {t("budget.save_snapshot")}
          </button>
        </div>
        {snapshots.length === 0 ? (
          <p className="text-sm text-ink-500 dark:text-umber-300">{t("budget.no_snapshots")}</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {snapshots.map((s) => (
              <SnapshotCard
                key={s.id}
                snapshot={s}
                livePlannedTotal={livePlannedTotal}
                livePlannedByCategory={livePlannedByCategory}
                locale={locale}
                currency={currency}
                restoring={restoringId === s.id}
                disabled={restoringId !== null && restoringId !== s.id}
                onRestore={() => restoreSnapshot(s.id)}
                onRemove={() => removeSnapshot(s.id)}
              />
            ))}
          </div>
        )}
      </section>

      <IncomeSection currency={currency} totalSpentHuf={totalSpentHuf} />
    </>
  );
}

/** Background for a selectable table row. The hover wash only applies to an
 *  unselected row, so the selection tint is never flattened by hovering it. */
function rowSurface(selected: boolean): string {
  return selected
    ? "bg-blush-50/60 dark:bg-umber-700/50"
    : "hover:bg-paper-50 dark:hover:bg-umber-700/60";
}

/* ─── Per-category sub-item drawer ──────────────────────────────────── */

/** One line inside a category's expanded sub-item drawer — visually the
 *  same editable row shape as the standalone "other"/Egyéb custom rows
 *  below the table (label, planned/actual/paid, delete), just indented
 *  under its parent category so a category split into named items (e.g.
 *  "Fotós" / "Videós" under "Fotó & videó") reads as detail of the row
 *  above it rather than a peer category. `scaledPlanned`/`unscalePlanned`
 *  come from the CATEGORY's own per-guest scaling (`scaledCategoryPlanned`/
 *  `unscaleCategoryPlanned`) — a sub-item's `per_guest` column is unused
 *  here, since it lives inside a real category bucket whose scaling is
 *  already category-driven everywhere else on this page. */
function BudgetSubLineTr({
  last,
  line,
  scaledPlanned,
  unscalePlanned,
  currency,
  locale,
  docsByScope,
  paymentsByScope,
  onSave,
  onDocsChanged,
  onPaymentsChanged,
  onOpenSchedule,
  onDelete,
  grip,
  dragging,
  dropTarget,
}: {
  /** Opens the supplier's payment schedule for a supplier-owned row. */
  onOpenSchedule: (supplierId: string) => void;
  /** Last sub-item of its category: the tree connector ends here (└). */
  last: boolean;
  /** Pointer handlers for the drag grip (see lib/sub_line_drag). */
  grip: ReturnType<ReturnType<typeof useSubLineDrag>["gripFor"]>;
  dragging: boolean;
  /** The drag is hovering this line's category. */
  dropTarget: boolean;
  line: BudgetLine;
  scaledPlanned: number;
  unscalePlanned: (displayValue: number) => number;
  currency: Currency;
  locale: Locale;
  docsByScope: Map<string, BudgetDocument[]>;
  paymentsByScope: Map<string, BudgetPayment[]>;
  onSave: (
    line: BudgetLine,
    key: "planned_huf" | "actual_huf" | "paid_huf",
    val: number,
  ) => Promise<boolean>;
  onDocsChanged: () => void;
  onPaymentsChanged: () => void;
  onDelete: (id: number) => void;
}) {
  const { t } = useT();
  const delta = line.actual_huf - scaledPlanned;
  // Same rule as the "other" custom rows: a line mirroring a booked supplier
  // is owned by that supplier's card, so its inputs go read-only with a link
  // back rather than offering edits the server would 409.
  const owned = isSupplierManagedLine(line);
  return (
    <tr
      data-budget-line-id={line.id}
      data-category="sub-item"
      data-drop-category={line.category}
      className={`bg-paper-50/60 transition hover:bg-paper-100 dark:bg-umber-800/30 dark:hover:bg-umber-700/60 ${dragging ? "opacity-50" : ""} ${dropTarget ? "bg-paper-100 shadow-[inset_0_0_0_2px_theme(colors.ink.300)]" : ""}`}
    >
      {/* Tree connector out of the parent row's chevron (td px-4, chevron
       *  pulled -4 px, 20 px wide: centre at 22 px). No row border, so the
       *  trunk runs unbroken from one sub-item to the next. */}
      <td className="relative py-1.5 pl-[38px] pr-4 align-middle">
        {/* Grip: drag this line onto another category. Sits in the left gutter,
         *  clear of the tree connector at 22px. touch-action none so a touch
         *  drag on the grip does not scroll the page. */}
        <button
          type="button"
          aria-label={t("budget.move_line_aria")}
          title={t("budget.move_line_aria")}
          {...grip}
          style={{ touchAction: "none" }}
          className="absolute left-0 top-1/2 flex h-6 w-5 -translate-y-1/2 cursor-grab select-none items-center justify-center rounded text-ink-300 hover:text-ink-600 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 dark:text-umber-500 dark:hover:text-umber-200"
        >
          <GripVertical size={14} strokeWidth={1.5} aria-hidden />
        </button>
        <span
          aria-hidden
          className={`pointer-events-none absolute left-[22px] top-0 w-px bg-paper-300 dark:bg-umber-600 ${last ? "h-1/2" : "bottom-0"}`}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute left-[22px] top-1/2 h-px w-2.5 bg-paper-300 dark:bg-umber-600"
        />
        <CustomRowLabel
          icon={line.icon}
          label={line.label}
          href={owned ? `/app/suppliers/${line.couple_supplier_id ?? line.listing_id}` : null}
          nested
        />
      </td>
      <td className="px-4 py-2 align-middle">
        <HufInput
          value={scaledPlanned}
          onCommit={(v) => onSave(line, "planned_huf", unscalePlanned(v))}
          readOnly={owned}
          dataKey="planned"
          ariaLabel={t("budget.planned")}
          compact
          flat
        />
      </td>
      <td className="px-4 py-2 align-middle">
        <HufInput
          value={line.actual_huf}
          onCommit={(v) => onSave(line, "actual_huf", v)}
          readOnly={owned}
          dataKey="actual"
          ariaLabel={t("budget.actual")}
          copySource={scaledPlanned}
          compact
          flat
        />
      </td>
      <td className="px-4 py-2 align-middle">
        <PaidCell
          paid={line.paid_huf}
          actual={owned ? line.planned_huf : line.actual_huf}
          readOnly={owned}
          scope={`line:${line.id}`}
          documents={docsByScope.get(`line:${line.id}`) ?? []}
          payments={paymentsByScope.get(`line:${line.id}`) ?? []}
          currency={currency}
          locale={locale}
          onCommitAmount={(v) => onSave(line, "paid_huf", v)}
          onDocsChanged={onDocsChanged}
          onPaymentsChanged={onPaymentsChanged}
          onOpenSchedule={
            owned && line.couple_supplier_id
              ? () => onOpenSchedule(line.couple_supplier_id as string)
              : undefined
          }
        />
      </td>
      <td className="hidden px-4 py-2 text-center align-middle tabular-nums sm:table-cell">
        {line.actual_huf > 0 && delta !== 0 && (
          <span
            className={`text-xs ${
              delta > 0
                ? "font-medium text-red-600 dark:text-red-400"
                : "font-medium text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {formatMoney(delta, currency, locale)}
          </span>
        )}
      </td>
      <td className="px-2 py-2 text-right align-middle">
        {!owned && (
          <button
            type="button"
            className="relative touch-hit btn-ghost btn-sm text-ink-500 hover:text-blush-700 dark:text-umber-300 dark:hover:text-blush-300"
            onClick={() => onDelete(line.id)}
            aria-label={t("budget.delete")}
          >
            <Trash2 size={14} />
          </button>
        )}
      </td>
    </tr>
  );
}

/* ─── Inline "Új sor" form rendered as the final tbody row ────────── */

/** Custom-row category cell — resolves the stored icon slug via the shared
 *  helper so a row picked an icon in the widget shows up with the same
 *  glyph here. */
/** `href` is set only for a supplier-owned row, whose label already IS the
 *  business name, so it doubles as the way back to the card that owns the
 *  amount. Same treatment CategoryCell gives its sources. */
function CustomRowLabel({
  icon,
  label,
  href,
  nested = false,
}: {
  icon: string | null;
  label: string;
  href?: string | null;
  /** A category's sub-item: a size smaller and muted, and no generic "…"
   *  glyph when the couple picked no icon (it read as a second category). */
  nested?: boolean;
}) {
  const Icon = resolveCustomIcon(icon);
  return (
    <span
      className={`inline-flex items-center gap-2 ${nested ? "text-xs text-ink-600 dark:text-umber-200" : "text-sm text-ink-800 dark:text-paper-100"}`}
    >
      {(!nested || icon) && (
        <Icon size={nested ? 12 : 14} className="text-ink-500 dark:text-umber-300" aria-hidden />
      )}
      {href ? (
        <Link
          to={href}
          className="underline decoration-dotted underline-offset-2 transition hover:text-blush-700 dark:hover:text-blush-300"
        >
          {label}
        </Link>
      ) : (
        label
      )}
    </span>
  );
}

/** Mirrors the AddCustomRow affordance in CostPlanningCard but expressed as
 *  a table row so the column structure stays intact. Collapsed by default,
 *  expands inline to a label + amount form when clicked. Carries the same
 *  icon picker the widget exposes so an icon picked here renders both in
 *  this table and in the Élő költségvetés widget above. */
function AddCustomRowTr({
  onAdd,
}: {
  onAdd: (
    label: string,
    plannedHuf: number,
    options?: { perGuest?: boolean; icon?: string | null },
  ) => Promise<void> | void;
}) {
  const { t, locale } = useT();
  const [expanded, setExpanded] = useState(false);
  const [label, setLabel] = useState("");
  const [amountDraft, setAmountDraft] = useState("");
  const [iconSlug, setIconSlug] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setLabel("");
    setAmountDraft("");
    setIconSlug(null);
    setError(null);
    setExpanded(false);
  }

  async function commit() {
    const trimmed = label.trim();
    if (trimmed.length === 0) {
      setError(t("budget.custom_row_label_required"));
      return;
    }
    const digits = amountDraft.replace(/\D/g, "");
    const amount = digits === "" ? 0 : Number(digits);
    if (!Number.isFinite(amount) || amount < 0) {
      setError(t("budget.custom_row_label_required"));
      return;
    }
    setSaving(true);
    try {
      await onAdd(trimmed, Math.round(amount), { icon: iconSlug });
      reset();
    } finally {
      setSaving(false);
    }
  }

  if (!expanded) {
    return (
      <tr className="border-t border-paper-200 dark:border-umber-700">
        <td colSpan={6} className="px-4 py-2">
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-paper-300 px-2.5 py-1 text-xs text-ink-500 transition hover:border-paper-400 hover:text-ink-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 dark:border-umber-700 dark:text-umber-300 dark:hover:border-umber-600 dark:hover:text-paper-100"
          >
            <Plus size={12} aria-hidden />
            {t("budget.add_custom_row")}
          </button>
        </td>
      </tr>
    );
  }

  return (
    <tr className="border-t border-paper-200 dark:border-umber-700">
      <td colSpan={6} className="px-4 py-2">
        <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
          <input
            type="text"
            autoFocus
            maxLength={80}
            value={label}
            disabled={saving}
            placeholder={t("budget.custom_row_label_placeholder")}
            onChange={(e) => {
              setLabel(e.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit();
              else if (e.key === "Escape") reset();
            }}
            aria-label={t("budget.custom_row_label_placeholder")}
            className="input h-11 min-h-0 flex-1 py-1 text-base sm:h-9 sm:flex-none sm:basis-56 sm:text-sm"
          />
          <input
            type="text"
            inputMode="numeric"
            maxLength={14}
            value={amountDraft}
            disabled={saving}
            placeholder={t("budget.custom_row_amount_placeholder")}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, "");
              setAmountDraft(digits === "" ? "" : formatNumber(Number(digits), locale));
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit();
              else if (e.key === "Escape") reset();
            }}
            aria-label={t("budget.custom_row_amount_placeholder")}
            className="input h-11 min-h-0 flex-1 py-1 text-right text-base tabular-nums sm:h-9 sm:flex-none sm:basis-32 sm:text-sm"
          />
          <button
            type="button"
            onClick={commit}
            disabled={saving}
            className="btn-primary btn-sm whitespace-nowrap"
          >
            {t("budget.custom_row_save")}
          </button>
          <button
            type="button"
            onClick={reset}
            disabled={saving}
            className="btn-ghost btn-sm whitespace-nowrap text-ink-500 dark:text-umber-300"
          >
            {t("budget.custom_row_cancel")}
          </button>
        </div>
        {/* Icon picker — matches the same six-glyph strip the widget's add
         *  form exposes so a row picks the same icon regardless of where
         *  the user opened the form. */}
        <div
          role="radiogroup"
          aria-label={t("budget.custom_row_icon_label")}
          className="mt-2 flex flex-wrap items-center gap-1"
        >
          <span className="mr-1 text-[11px] uppercase tracking-wide text-ink-400 dark:text-umber-300">
            {t("budget.custom_row_icon_label")}
          </span>
          {CUSTOM_ICON_CHOICES.map(({ slug, Icon }) => {
            const selected = iconSlug === slug;
            return (
              <button
                key={slug}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={saving}
                onClick={() => setIconSlug(selected ? null : slug)}
                title={t(`budget.custom_row_icon_choice.${slug}` as const)}
                aria-label={t(`budget.custom_row_icon_choice.${slug}` as const)}
                className={`inline-flex h-9 w-9 items-center justify-center rounded-md border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 sm:h-7 sm:w-7 ${
                  selected
                    ? "border-blush-500 bg-blush-50 text-blush-700 dark:border-blush-400/60 dark:bg-blush-400/15 dark:text-blush-300"
                    : "border-paper-300 text-ink-500 hover:border-paper-400 hover:text-ink-700 dark:border-umber-700 dark:text-umber-300 dark:hover:border-umber-600 dark:hover:text-paper-100"
                }`}
              >
                <Icon size={14} aria-hidden />
              </button>
            );
          })}
        </div>
        {error && (
          <p className="mt-1 text-[11px] text-blush-700 dark:text-blush-300" role="alert">
            {error}
          </p>
        )}
      </td>
    </tr>
  );
}

/* ─── "Add line" category template picker ───────────────────────────── */

function AddLinePicker({ onPick }: { onPick: (cat: BudgetCategory) => Promise<void> }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handler(e: MouseEvent) {
      if (!wrapperRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <div ref={wrapperRef} className="relative">
      <button
        type="button"
        className="btn-primary"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Plus size={16} /> {t("budget.add_line")}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-20 mt-2 w-56 rounded-xl border border-paper-300 bg-white p-2 shadow-pop dark:border-umber-700 dark:bg-umber-800"
        >
          <p className="px-2 pb-1 pt-0.5 text-xs uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.add_template_help")}
          </p>
          <ul className="max-h-72 overflow-y-auto">
            {CATEGORIES.map((cat) => {
              const Icon = CATEGORY_ICONS[cat];
              return (
                <li key={cat}>
                  <button
                    type="button"
                    role="menuitem"
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-ink-800 transition hover:bg-paper-100 dark:text-paper-100 dark:hover:bg-umber-700"
                    onClick={async () => {
                      setOpen(false);
                      await onPick(cat);
                    }}
                  >
                    <Icon size={14} className="text-ink-500 dark:text-umber-300" />
                    {t(`budget.cat.${cat}`)}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Static category badge — icon + localized name. Replaces the old
 *  <select> dropdown so categories are fixed at line-creation time. */
/** `sources` are the supplier-owned lines folded into this category. A category
 *  row is one aggregated number, so without naming them there is no way back
 *  from the figure to the vendor that produced it, which is the whole reason
 *  the amount is read-only here. The label of a mirrored line already IS the
 *  supplier's name, and its id addresses the same card the directory uses, so
 *  each name is a one-click link to the place the number can actually be
 *  edited. No amount is printed beside the name on purpose: per-guest
 *  categories scale the planned figure to headcount, and a raw per-line
 *  amount would not add up to the scaled total sitting in the next column. */
function CategoryCell({
  category,
  sources = [],
}: {
  category: BudgetCategory;
  sources?: BudgetLine[];
}) {
  const { t } = useT();
  const Icon = CATEGORY_ICONS[category];
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span className="inline-flex items-center gap-2 text-sm text-ink-800 dark:text-paper-100">
        <Icon size={14} className="text-ink-500 dark:text-umber-300" aria-hidden />
        {t(`budget.cat.${category}`)}
      </span>
      {sources.length > 0 && (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-6 text-xs text-ink-500 dark:text-umber-300">
          {sources.map((l) => (
            <Link
              key={l.id}
              to={`/app/suppliers/${l.couple_supplier_id ?? l.listing_id}`}
              className="underline decoration-dotted underline-offset-2 transition hover:text-blush-700 dark:hover:text-blush-300"
            >
              {l.label}
            </Link>
          ))}
        </span>
      )}
    </span>
  );
}

/** Read-only row that rolls every honeymoon-category line into one entry.
 *  The actual edits happen on /app/honeymoon — the chevron link in the
 *  action cell sends the user there. */
// `over` is its own state, not a flavour of `paid`. Recorded payments summing
// past the actual cost is never a finished line: either a payment was entered
// wrong, or the actual is stale and the real cost is higher. Both need the
// couple's attention, and both used to render as the same green check as a line
// settled to the forint.
type PaidState = "paid" | "over" | "partial" | "unpaid";

/** Small circular gauge that fills clockwise to `pct`. Renders a solid check
 *  glyph once fully settled. Tone follows the paid state: grey = nothing,
 *  amber = partial, green = settled. */
function PercentRing({ pct, state }: { pct: number; state: PaidState }) {
  const tone =
    state === "paid"
      ? "text-emerald-600 dark:text-emerald-400"
      : state === "over"
        ? "text-blush-600 dark:text-blush-400"
        : state === "partial"
          ? "text-amber-600 dark:text-amber-400"
          : "text-ink-300 dark:text-umber-500";
  // Overpaid gets a warning glyph, not a check: a full ring would say "done"
  // about the one case that isn't.
  if (state === "over") return <TriangleAlert size={18} aria-hidden className={tone} />;
  if (state === "paid") return <CircleCheck size={18} aria-hidden className={tone} />;
  const size = 18;
  const cx = size / 2;
  const r = 7;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const dash = (clamped / 100) * circ;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className={tone} aria-hidden>
      <circle
        cx={cx}
        cy={cx}
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        opacity={0.25}
      />
      {clamped > 0 && (
        <circle
          cx={cx}
          cy={cx}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circ - dash}`}
          transform={`rotate(-90 ${cx} ${cx})`}
        />
      )}
    </svg>
  );
}

/** Paid cell: two icons, no inline number. The percentage check opens a dialog
 *  to record payments over time (each entry is one payment with a date); the
 *  ring fills to the cumulative fraction. The bill icon attaches invoices /
 *  receipts and shows a count badge. `align` centres the pair under the
 *  centred column header on desktop, or keeps it left-aligned in mobile cards. */
function PaidCell({
  paid,
  actual,
  readOnly,
  align = "center",
  scope,
  documents,
  payments,
  currency,
  locale,
  onCommitAmount,
  onDocsChanged,
  onPaymentsChanged,
  onOpenSchedule,
}: {
  paid: number;
  actual: number;
  readOnly: boolean;
  align?: "center" | "start";
  scope: string;
  documents: BudgetDocument[];
  payments: BudgetPayment[];
  currency: Currency;
  locale: Locale;
  onCommitAmount: (v: number) => void;
  onDocsChanged: () => void;
  onPaymentsChanged: () => void;
  /** A supplier-owned row keeps its payments in the supplier's schedule, not
   *  in the budget ledger. When set, the ring opens that schedule instead of
   *  the entry dialog, and `actual` is the contracted price the ring reads
   *  against. */
  onOpenSchedule?: () => void;
}) {
  const { t } = useT();
  const [entryOpen, setEntryOpen] = useState(false);
  const [docsOpen, setDocsOpen] = useState(false);
  // The TRUE ratio, uncapped. The ring still draws clamped to 100 (it can't
  // show more), but every number the user reads has to be the real one: the old
  // code capped this and then listed the uncapped per-payment shares beside it,
  // producing tooltips like "300% + 150% + 30% + 120% = 100%".
  const pct = actual > 0 ? Math.round((paid / actual) * 100) : 0;
  const overpaid = actual > 0 && paid > actual;
  const state: PaidState = overpaid
    ? "over"
    : actual > 0 && paid >= actual
      ? "paid"
      : paid > 0
        ? "partial"
        : "unpaid";
  const docCount = documents.length;
  // "20% + 80%" breakdown for the hover tooltip when there's a recorded history.
  const breakdown =
    !onOpenSchedule && actual > 0 && payments.length > 0
      ? payments.map((p) => `${Math.round((p.amount_huf / actual) * 100)}%`).join(" + ")
      : null;
  const ringTitle =
    actual === 0
      ? onOpenSchedule
        ? t("diy.schedule_needs_price")
        : t("budget.paid_needs_actual")
      : overpaid
        ? t("budget.paid_overpaid_by", {
            amount: formatMoney(paid - actual, currency, locale),
          })
        : breakdown
          ? `${t("budget.paid")}: ${breakdown} = ${pct}%`
          : `${t("budget.paid")}: ${pct}%`;
  return (
    <div className={`flex items-center gap-1 ${align === "center" ? "justify-center" : ""}`}>
      <button
        type="button"
        disabled={onOpenSchedule ? false : readOnly || actual === 0}
        onClick={() => (onOpenSchedule ? onOpenSchedule() : setEntryOpen(true))}
        aria-label={t("budget.paid_record")}
        title={ringTitle}
        className="relative touch-hit inline-flex items-center gap-1 rounded-md px-1 py-1 transition hover:bg-paper-100 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-umber-700"
      >
        <PercentRing pct={pct} state={state} />
        {state === "partial" && (
          <span className="text-xs font-medium tabular-nums text-amber-600 dark:text-amber-400">
            {pct}%
          </span>
        )}
        {/* The number is the point here: a bare warning glyph tells the couple
            something is off but not how far off, and this is the one state
            where the row can't be read at a glance without it. */}
        {state === "over" && (
          <span className="text-xs font-medium tabular-nums text-blush-600 dark:text-blush-400">
            {pct}%
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => setDocsOpen(true)}
        aria-label={t("budget.docs_title")}
        title={t("budget.docs_title")}
        className="touch-hit relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-400 transition hover:bg-paper-100 hover:text-ink-700 dark:text-umber-300 dark:hover:bg-umber-700 dark:hover:text-paper-100"
      >
        <Receipt size={16} aria-hidden />
        {docCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-emerald-600 px-0.5 text-[9px] font-semibold leading-none text-white">
            {docCount}
          </span>
        )}
      </button>
      {entryOpen && (
        <PaidEntryDialog
          open={entryOpen}
          onClose={() => setEntryOpen(false)}
          paid={paid}
          actual={actual}
          scope={scope}
          payments={payments}
          currency={currency}
          locale={locale}
          onCommitTotal={onCommitAmount}
          onPaymentsChanged={onPaymentsChanged}
        />
      )}
      {docsOpen && (
        <DocumentsDialog
          open={docsOpen}
          onClose={() => setDocsOpen(false)}
          scope={scope}
          documents={documents}
          readOnly={readOnly}
          onChanged={onDocsChanged}
        />
      )}
    </div>
  );
}

/** Convert a `YYYY-MM-DD` date-input value to epoch ms, anchored at local noon
 *  so a timezone shift can never roll the stored day backwards. */
function dateInputToMs(iso: string): number {
  return new Date(`${iso}T12:00:00`).getTime();
}

/** Epoch ms → `YYYY-MM-DD` for a date input's value (local calendar day). */
function msToDateInput(ms: number): string {
  const d = new Date(ms);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Modal that records payments against a budget row over time. Each entry is one
 *  payment with its own date ("20% paid today"); the list shows the running
 *  breakdown (e.g. 20% + 80% = 100%). The cumulative total is committed back to
 *  the row's `paid_huf` through `onCommitTotal`, so the ring and all budget
 *  maths stay driven by that single value. A read-only "opening balance" row
 *  reconciles any pre-existing paid amount that has no ledger entry. */
function PaidEntryDialog({
  open,
  onClose,
  paid,
  actual,
  scope,
  payments,
  currency,
  locale,
  onCommitTotal,
  onPaymentsChanged,
}: {
  open: boolean;
  onClose: () => void;
  paid: number;
  actual: number;
  scope: string;
  payments: BudgetPayment[];
  currency: Currency;
  locale: Locale;
  onCommitTotal: (paidHuf: number) => void;
  onPaymentsChanged: () => Promise<void> | void;
}) {
  const { t } = useT();
  const toast = useToast();
  const confirm = useConfirm();
  // Percent only means something against an agreed amount; without one the
  // dialog opens straight on the currency side.
  const [mode, setMode] = useState<"pct" | "amount">(actual > 0 ? "pct" : "amount");
  const [draft, setDraft] = useState<string>("");
  const [date, setDate] = useState<string>(() => todayIso());
  const [busy, setBusy] = useState(false);

  const totalCardRef = useRef<HTMLDivElement>(null);

  const ledgerSum = payments.reduce((s, p) => s + p.amount_huf, 0);
  // Captured once at mount: any paid amount that predates the ledger (legacy
  // data, or a value set elsewhere) shows as a read-only opening balance so the
  // history always reconciles to the ring.
  const [opening] = useState(() =>
    Math.max(0, paid - payments.reduce((s, p) => s + p.amount_huf, 0)),
  );
  const total = opening + ledgerSum;
  const share = (amt: number) => (actual > 0 ? Math.round((amt / actual) * 100) : 0);
  // Uncapped, so the figure and the "a% + b% = c%" line below it agree. Capping
  // this while the per-payment shares stayed uncapped is what produced
  // "300% + 150% + 30% + 120% = 100%".
  const totalPct = actual > 0 ? Math.round((total / actual) * 100) : 0;
  // With no agreed amount there is nothing to be "fully paid" against, so the
  // outstanding balance is unbounded and the entry stays open (capping it at 0
  // would make such a row impossible to pay).
  const hasActual = actual > 0;
  const remaining = hasActual ? Math.max(0, actual - total) : Number.POSITIVE_INFINITY;
  // Overpaid is its own state: `remaining` bottoms out at 0, so without this a
  // line paid past its actual would claim to be settled. It is reachable
  // without any bad input — record deposits, then correct the actual downwards,
  // and the recorded history now exceeds it.
  const overpaid = hasActual && total > actual;
  const settled = hasActual && remaining === 0 && !overpaid;

  const num = Number(draft.replace(/[^\d]/g, ""));
  const safeNum = Number.isFinite(num) ? num : 0;
  // The entered value is a NEW payment to add, expressed as a % of the row's
  // actual or as a plain amount. It is capped at the outstanding balance so a
  // second payment can never push the row past 100% (e.g. 50% paid → at most
  // another 50% on offer).
  const rawIncrement =
    mode === "pct" ? Math.round((Math.max(0, safeNum) / 100) * actual) : Math.max(0, safeNum);
  const increment = Math.min(rawIncrement, remaining);
  const incrementPct = actual > 0 ? Math.round((increment / actual) * 100) : 0;
  // Largest whole-percent the user can still add — gates the quick-pick chips.
  const remainingPct = hasActual ? Math.floor((remaining / actual) * 100) : 0;
  const sym = currencySymbol(currency, locale);

  // Clamp typed input to the outstanding balance so the big number itself never
  // shows an over-100% value (mirrors the increment cap above).
  function setDraftClamped(raw: string) {
    const n = Number(raw.replace(/[^\d]/g, "")) || 0;
    const max = mode === "pct" ? remainingPct : remaining;
    setDraft(String(Math.min(n, max)));
  }

  // Flip the active unit, carrying the current value across so the number stays
  // meaningful (50% becomes the matching amount, and vice versa).
  function switchMode(m: "pct" | "amount") {
    if (m === mode) return;
    if (m === "amount") setDraft(increment > 0 ? String(increment) : "");
    else setDraft(incrementPct > 0 ? String(incrementPct) : "");
    setMode(m);
  }

  const breakdown = payments.map((p) => `${share(p.amount_huf)}%`);
  if (opening > 0) breakdown.unshift(`${share(opening)}%`);

  async function addPayment() {
    if (busy) return;
    if (increment <= 0) {
      toast.error(t("budget.payment_amount_required"));
      return;
    }
    setBusy(true);
    try {
      await budgetPaymentApi.create({ scope, amount_huf: increment, paid_at: dateInputToMs(date) });
      onCommitTotal(total + increment);
      await onPaymentsChanged();
      setDraft("");
      // The payment that closes the balance is the only one worth celebrating.
      if (hasActual && total + increment >= actual) {
        const box = totalCardRef.current?.getBoundingClientRect();
        fireConfetti(box ? { x: box.left + box.width / 2, y: box.bottom } : undefined);
      } else {
        toast.success(t("budget.payment_added"));
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setBusy(false);
    }
  }

  async function deletePayment(p: BudgetPayment) {
    if (busy) return;
    // A recorded payment is a financial fact with a date attached, and it
    // moves the row's paid total the moment it goes. Deleting a budget line
    // and deleting an attached document both ask first; this was the one
    // destructive action on the page that just did it.
    const ok = await confirm({
      title: t("budget.payment_delete_confirm_title"),
      body: t("budget.payment_delete_confirm_body", {
        amount: formatMoney(p.amount_huf, currency, locale),
        date: formatUnixDate(p.paid_at, locale),
      }),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await budgetPaymentApi.remove(p.id);
      onCommitTotal(Math.max(0, total - p.amount_huf));
      await onPaymentsChanged();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setBusy(false);
    }
  }

  // Edit an existing payment's date (backend already supports paid_at edits).
  async function editDate(p: BudgetPayment, iso: string) {
    if (busy || !iso) return;
    setBusy(true);
    try {
      await budgetPaymentApi.update(p.id, { paid_at: dateInputToMs(iso) });
      await onPaymentsChanged();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setBusy(false);
    }
  }

  async function attachPdf(p: BudgetPayment, file: File) {
    if (busy) return;
    setBusy(true);
    try {
      await budgetPaymentApi.uploadPdf(p.id, file);
      await onPaymentsChanged();
      toast.success(t("budget.payment_pdf_attached"));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("budget.payment_pdf_failed"));
    } finally {
      setBusy(false);
    }
  }

  async function removePdf(p: BudgetPayment) {
    if (busy) return;
    setBusy(true);
    try {
      await budgetPaymentApi.removePdf(p.id);
      await onPaymentsChanged();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setBusy(false);
    }
  }

  // Private PDF: fetch the authed blob and open it in a new tab (mirrors the
  // budget-documents viewer — no public URL). Open the tab BEFORE the await so
  // a popup blocker doesn't kill it.
  async function viewPdf(p: BudgetPayment) {
    const win = window.open("about:blank", "_blank");
    try {
      const blob = await budgetPaymentApi.fetchPdfBlob(p.id);
      const url = URL.createObjectURL(blob);
      if (win) win.location.href = url;
      else window.location.href = url;
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      win?.close();
      toast.error(t("common.error_generic"));
    }
  }

  const groupedDraft = formatGroupedDigits(draft, locale);
  return (
    <Dialog
      open={open}
      role="dialog"
      closeOnBackdrop
      title={t("budget.paid_record")}
      onClose={onClose}
    >
      <div className="space-y-5">
        {/* Running total: the "20% + 80% = 100%" the user asked for. Flips to
            green the moment the balance closes — the card IS the status, so no
            separate "settled" label is needed. */}
        <div
          ref={totalCardRef}
          className={`rounded-2xl border px-4 py-3.5 text-center transition-colors ${overpaid ? "border-blush-300 bg-blush-50 dark:border-blush-500/40 dark:bg-blush-500/10" : settled ? "border-sage-300 bg-sage-50 dark:border-sage-500/40 dark:bg-sage-500/10" : "border-paper-200 bg-paper-50 dark:border-umber-700 dark:bg-umber-800/50"}`}
        >
          <p
            className={`text-[11px] font-semibold uppercase tracking-[0.1em] ${overpaid ? "text-blush-700 dark:text-blush-300" : settled ? "text-sage-700 dark:text-sage-300" : "text-umber-500 dark:text-umber-300"}`}
          >
            {overpaid
              ? t("budget.payment_overpaid", {
                  amount: formatMoney(total - actual, currency, locale),
                })
              : settled
                ? t("budget.payment_settled")
                : t("budget.payment_total")}
          </p>
          <p
            className={`mt-1 flex items-center justify-center gap-2 text-xl font-semibold tabular-nums ${overpaid ? "text-blush-700 dark:text-blush-300" : settled ? "text-sage-700 dark:text-sage-300" : "text-ink-900 dark:text-paper-50"}`}
          >
            {overpaid && <TriangleAlert size={18} aria-hidden />}
            {settled && <CircleCheck size={18} aria-hidden />}
            {formatMoney(total, currency, locale)}
            <span
              className={`text-sm font-semibold ${overpaid ? "text-blush-600 dark:text-blush-400" : settled ? "text-sage-600 dark:text-sage-400" : "text-amber-600 dark:text-amber-400"}`}
            >
              {totalPct}%
            </span>
          </p>
          {breakdown.length > 1 && (
            <p
              className={`mt-1 text-xs tabular-nums ${overpaid ? "text-blush-600/80 dark:text-blush-300/80" : settled ? "text-sage-600/80 dark:text-sage-300/80" : "text-umber-500 dark:text-umber-300"}`}
            >
              {breakdown.join(" + ")} = {totalPct}%
            </p>
          )}
        </div>

        {/* Payment history */}
        <div className="space-y-1.5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-umber-500 dark:text-umber-300">
            {t("budget.payment_history")}
          </p>
          {opening === 0 && payments.length === 0 ? (
            <p className="py-2 text-center text-sm text-umber-400 dark:text-umber-400">
              {t("budget.payment_empty")}
            </p>
          ) : (
            <ul className="divide-y divide-paper-200 dark:divide-umber-700">
              {opening > 0 && (
                <li className="flex items-center justify-between gap-2 py-1.5 text-sm">
                  <span className="flex items-center gap-2 text-ink-800 dark:text-paper-200">
                    <span className="inline-flex h-6 min-w-[2.75rem] items-center justify-center rounded-full bg-paper-200 px-2 text-xs font-semibold tabular-nums text-umber-700 dark:bg-umber-700 dark:text-umber-100">
                      {share(opening)}%
                    </span>
                    <span className="tabular-nums">{formatMoney(opening, currency, locale)}</span>
                  </span>
                  <span className="text-xs text-umber-400 dark:text-umber-400">
                    {t("budget.payment_opening")}
                  </span>
                </li>
              )}
              {payments.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                  <span className="flex min-w-0 items-center gap-2 text-ink-800 dark:text-paper-200">
                    <span className="inline-flex h-6 min-w-[2.75rem] items-center justify-center rounded-full bg-amber-50 px-2 text-xs font-semibold tabular-nums text-amber-700 ring-1 ring-inset ring-amber-600/15 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-0">
                      {share(p.amount_huf)}%
                    </span>
                    <span className="tabular-nums">
                      {formatMoney(p.amount_huf, currency, locale)}
                    </span>
                    {/* Editable payment date — writes paid_at on change. */}
                    <input
                      type="date"
                      value={msToDateInput(p.paid_at)}
                      max={todayIso()}
                      disabled={busy}
                      onChange={(e) => editDate(p, e.target.value)}
                      aria-label={t("budget.payment_date")}
                      title={t("budget.payment_date")}
                      className="rounded-md border border-transparent bg-transparent px-1 py-0.5 text-xs tabular-nums text-umber-500 outline-none transition hover:border-umber-300 focus:border-umber-500 disabled:opacity-40 dark:text-umber-400 dark:hover:border-umber-600"
                    />
                  </span>
                  <span className="flex shrink-0 items-center gap-0.5">
                    {/* Attached PDF invoice/receipt: view + remove, else attach. */}
                    {p.pdf_url ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => viewPdf(p)}
                          aria-label={t("budget.payment_pdf_view")}
                          title={p.pdf_name ?? t("budget.payment_pdf_view")}
                          className="relative touch-hit inline-flex h-7 w-7 items-center justify-center rounded-md text-amber-600 transition hover:bg-amber-50 hover:text-amber-700 disabled:opacity-40 dark:text-amber-400 dark:hover:bg-amber-400/15"
                        >
                          <FileText size={14} aria-hidden />
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => removePdf(p)}
                          aria-label={t("budget.payment_pdf_remove")}
                          title={t("budget.payment_pdf_remove")}
                          className="relative touch-hit inline-flex h-7 w-7 items-center justify-center rounded-md text-umber-400 transition hover:bg-blush-50 hover:text-blush-700 disabled:opacity-40 dark:text-umber-300 dark:hover:bg-blush-400/15 dark:hover:text-blush-300"
                        >
                          <X size={14} aria-hidden />
                        </button>
                      </>
                    ) : (
                      <label
                        aria-label={t("budget.payment_pdf_attach")}
                        title={t("budget.payment_pdf_attach")}
                        className={`relative touch-hit inline-flex h-7 w-7 items-center justify-center rounded-md text-umber-400 transition hover:bg-paper-100 hover:text-umber-700 dark:text-umber-300 dark:hover:bg-umber-700 ${busy ? "pointer-events-none opacity-40" : "cursor-pointer"}`}
                      >
                        <Paperclip size={14} aria-hidden />
                        <input
                          type="file"
                          accept="application/pdf,.pdf"
                          className="hidden"
                          disabled={busy}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (f) void attachPdf(p, f);
                          }}
                        />
                      </label>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => deletePayment(p)}
                      aria-label={t("budget.payment_delete")}
                      title={t("budget.payment_delete")}
                      className="relative touch-hit inline-flex h-7 w-7 items-center justify-center rounded-md text-umber-400 transition hover:bg-blush-50 hover:text-blush-700 disabled:opacity-40 dark:text-umber-300 dark:hover:bg-blush-400/15 dark:hover:text-blush-300"
                    >
                      <Trash2 size={14} aria-hidden />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Add a payment. One Uber-style cell holds both units side by side:
            % on the left, the currency on the right. Tapping a side makes it the
            active input — bigger and bolder — while the other shows the live
            conversion. */}
        {!settled && (
          <div className="space-y-3 rounded-2xl border border-paper-200 p-3.5 dark:border-umber-700">
            <div className="flex items-center justify-end">
              <label className="flex items-center gap-1.5 text-xs text-umber-500 dark:text-umber-300">
                {t("budget.payment_date")}
                <input
                  type="date"
                  value={date}
                  max={todayIso()}
                  onChange={(e) => setDate(e.target.value)}
                  className="rounded-lg border border-paper-300 bg-white px-2 py-1 text-sm tabular-nums text-ink-900 outline-none focus:border-umber-500 dark:border-umber-600 dark:bg-umber-800 dark:text-paper-100"
                  aria-label={t("budget.payment_date")}
                />
              </label>
            </div>
            <div className="flex items-stretch overflow-hidden rounded-2xl border border-paper-300 dark:border-umber-600">
              {/* Percent side (left) */}
              {mode === "pct" ? (
                <div className="flex flex-1 flex-col items-center justify-center bg-paper-50 px-3 py-3 dark:bg-umber-800/60">
                  <input
                    type="text"
                    inputMode="numeric"
                    autoFocus
                    value={groupedDraft}
                    placeholder="0"
                    onChange={(e) => setDraftClamped(e.target.value)}
                    className="w-full bg-transparent text-center text-4xl font-bold tabular-nums text-ink-900 outline-none dark:text-paper-50"
                    aria-label={t("budget.paid_unit_pct")}
                  />
                  <span className="mt-0.5 text-xs font-semibold uppercase tracking-wide text-umber-600 dark:text-umber-300">
                    %
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => switchMode("pct")}
                  className="flex flex-1 flex-col items-center justify-center px-3 py-3 transition hover:bg-paper-50 dark:hover:bg-umber-800/40"
                >
                  <span className="text-lg font-medium tabular-nums text-umber-500 dark:text-umber-400">
                    {incrementPct}
                  </span>
                  <span className="mt-0.5 text-xs font-semibold uppercase tracking-wide text-umber-500 dark:text-umber-400">
                    %
                  </span>
                </button>
              )}
              <div className="w-px bg-paper-200 dark:bg-umber-600" aria-hidden />
              {/* Currency side (right) */}
              {mode === "amount" ? (
                <div className="flex flex-1 flex-col items-center justify-center bg-paper-50 px-3 py-3 dark:bg-umber-800/60">
                  <input
                    type="text"
                    inputMode="numeric"
                    autoFocus
                    value={groupedDraft}
                    placeholder="0"
                    onChange={(e) => setDraftClamped(e.target.value)}
                    className="w-full bg-transparent text-center text-4xl font-bold tabular-nums text-ink-900 outline-none dark:text-paper-50"
                    aria-label={t("budget.paid_unit_amount")}
                  />
                  <span className="mt-0.5 text-xs font-semibold uppercase tracking-wide text-umber-600 dark:text-umber-300">
                    {sym}
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => switchMode("amount")}
                  className="flex flex-1 flex-col items-center justify-center px-3 py-3 transition hover:bg-paper-50 dark:hover:bg-umber-800/40"
                >
                  <span className="text-lg font-medium tabular-nums text-umber-500 dark:text-umber-400">
                    {formatNumber(increment, locale)}
                  </span>
                  <span className="mt-0.5 text-xs font-semibold uppercase tracking-wide text-umber-500 dark:text-umber-400">
                    {sym}
                  </span>
                </button>
              )}
            </div>
            {hasActual && (
              <div className="flex flex-wrap justify-center gap-2">
                {[25, 50, 75, 100].map((p) => {
                  const over = p > remainingPct;
                  return (
                    <button
                      key={p}
                      type="button"
                      disabled={over}
                      onClick={() => {
                        setMode("pct");
                        setDraftClamped(String(p));
                      }}
                      className="rounded-full border border-paper-300 px-3 py-1.5 text-xs font-medium text-ink-700 transition hover:border-amber-400 hover:bg-amber-50 hover:text-amber-700 disabled:cursor-not-allowed disabled:opacity-30 dark:border-umber-600 dark:text-umber-200 dark:hover:border-amber-400/50 dark:hover:bg-amber-400/10 dark:hover:text-amber-200"
                    >
                      {p}%
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    setMode("amount");
                    setDraft(String(remaining));
                  }}
                  className="rounded-full border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-700 transition hover:border-amber-400 hover:bg-amber-100/70 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200 dark:hover:bg-amber-400/20"
                >
                  {t("budget.payment_remaining")}
                </button>
              </div>
            )}
            <button
              type="button"
              className="btn-primary w-full justify-center"
              disabled={busy || increment <= 0}
              onClick={addPayment}
            >
              <Plus size={16} aria-hidden />
              {t("budget.payment_add")}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** Modal listing the invoices / receipts attached to one budget row, with an
 *  upload control and per-document open / delete. PDFs + images, ≤8 MB each. */
function DocumentsDialog({
  open,
  onClose,
  scope,
  documents,
  readOnly,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  scope: string;
  documents: BudgetDocument[];
  readOnly: boolean;
  onChanged: () => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [openingId, setOpeningId] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file after a delete
    if (!file) return;
    setBusy(true);
    try {
      await budgetDocApi.upload(scope, file);
      onChanged();
      toast.success(t("budget.docs_uploaded"));
    } catch (err) {
      const code =
        err instanceof ApiError && err.detail && typeof err.detail === "object"
          ? (err.detail as { code?: unknown }).code
          : undefined;
      toast.error(
        code === "file_too_large"
          ? t("budget.docs_too_large")
          : code === "unsupported_type"
            ? t("budget.docs_bad_type")
            : code === "upload_limit"
              ? t("budget.docs_limit")
              : t("budget.docs_upload_failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function onOpen(doc: BudgetDocument) {
    // These are private documents: no public URL anymore, so fetch the bytes
    // with the auth token and open the resulting blob. Open the tab BEFORE the
    // await (without noopener so we keep the handle) so popup blockers don't
    // kill it, then point it at the blob.
    const win = window.open("about:blank", "_blank");
    setOpeningId(doc.id);
    try {
      const blob = await budgetDocApi.fetchBlob(doc.id);
      const url = URL.createObjectURL(blob);
      if (win) win.location.href = url;
      else window.location.href = url; // popup blocked — same-tab fallback
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      win?.close();
      toast.error(t("budget.docs_upload_failed"));
    } finally {
      setOpeningId(null);
    }
  }

  async function onDelete(doc: BudgetDocument) {
    const ok = await confirm({
      title: t("budget.docs_delete_confirm_title"),
      body: doc.file_name,
      confirmLabel: t("budget.delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await budgetDocApi.remove(doc.id);
      onChanged();
    } catch {
      toast.error(t("budget.docs_upload_failed"));
    }
  }

  return (
    <Dialog
      open={open}
      role="dialog"
      closeOnBackdrop
      title={t("budget.docs_title")}
      onClose={onClose}
      footer={
        <button type="button" className="btn-ghost" onClick={onClose}>
          {t("common.dismiss")}
        </button>
      }
    >
      <div className="space-y-4">
        {documents.length === 0 ? (
          <p className="text-sm text-ink-500 dark:text-umber-300">{t("budget.docs_empty")}</p>
        ) : (
          <ul className="space-y-1.5">
            {documents.map((doc) => {
              const isPdf = doc.mime === "application/pdf";
              return (
                <li
                  key={doc.id}
                  className="flex items-center gap-2 rounded-lg border border-paper-200 px-2.5 py-2 dark:border-umber-700"
                >
                  {isPdf ? (
                    <FileText
                      size={16}
                      className="shrink-0 text-ink-400 dark:text-umber-300"
                      aria-hidden
                    />
                  ) : (
                    <ImageIcon
                      size={16}
                      className="shrink-0 text-ink-400 dark:text-umber-300"
                      aria-hidden
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onOpen(doc)}
                    disabled={openingId === doc.id}
                    className="flex min-w-0 flex-1 items-center gap-1 truncate text-left text-sm text-ink-800 hover:text-blush-700 disabled:opacity-60 dark:text-paper-100 dark:hover:text-blush-300"
                  >
                    <span className="truncate">{doc.file_name}</span>
                    <ExternalLink size={12} className="shrink-0 opacity-60" aria-hidden />
                  </button>
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => onDelete(doc)}
                      aria-label={t("budget.delete")}
                      className="relative touch-hit shrink-0 text-ink-400 transition hover:text-blush-700 dark:text-umber-300 dark:hover:text-blush-300"
                    >
                      <Trash2 size={14} aria-hidden />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!readOnly && (
          <div>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={onPick}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-dashed border-paper-300 px-3 py-2 text-sm font-medium text-ink-600 transition hover:border-blush-300 hover:text-blush-700 disabled:cursor-not-allowed disabled:opacity-50 dark:border-umber-600 dark:text-umber-200 dark:hover:text-blush-300"
            >
              {busy ? (
                <Loader2 size={16} className="animate-spin" aria-hidden />
              ) : (
                <Upload size={16} aria-hidden />
              )}
              {t("budget.docs_upload")}
            </button>
            <p className="mt-1.5 text-xs text-ink-400 dark:text-umber-300">
              {t("budget.docs_hint")}
            </p>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function HoneymoonAggregateRow({
  planned,
  actual,
  locale,
  currency,
}: {
  planned: number;
  actual: number;
  locale: Locale;
  currency: Currency;
}) {
  const { t } = useT();
  const Icon = CATEGORY_ICONS.honeymoon;
  const delta = actual - planned;
  return (
    <tr className="border-t border-paper-200 transition hover:bg-paper-50 dark:border-umber-700 dark:hover:bg-umber-700/60">
      <td className="px-4 py-2 align-middle">
        <Link
          to="/app/honeymoon"
          className="inline-flex items-center gap-2 text-sm text-ink-800 hover:text-blush-700 dark:text-paper-100 dark:hover:text-blush-300"
        >
          <Icon size={14} className="text-ink-500 dark:text-umber-300" aria-hidden />
          {t("budget.cat.honeymoon")}
        </Link>
      </td>
      <td
        className={`px-4 py-2 text-center align-middle text-sm tabular-nums ${planned === 0 ? "text-ink-400 dark:text-umber-400" : "text-ink-900 dark:text-paper-50"}`}
      >
        {formatMoney(planned, currency, locale)}
      </td>
      <td className="px-4 py-2 text-center align-middle text-sm tabular-nums text-ink-900 dark:text-paper-50">
        {formatMoney(actual, currency, locale)}
      </td>
      <td className="px-4 py-2 text-center align-middle text-sm text-ink-400 dark:text-umber-300">
        —
      </td>
      <td className="hidden px-4 py-2 text-center align-middle tabular-nums sm:table-cell">
        {actual > 0 && delta !== 0 && (
          <span
            className={
              delta > 0
                ? "font-medium text-red-600 dark:text-red-400"
                : "font-medium text-emerald-600 dark:text-emerald-400"
            }
          >
            {formatMoney(delta, currency, locale)}
          </span>
        )}
      </td>
      <td className="px-2 py-2 text-right align-middle">
        <Link
          to="/app/honeymoon"
          className="btn-ghost btn-sm text-ink-500 hover:text-blush-700 dark:text-umber-300 dark:hover:text-blush-300"
          aria-label={t("budget.honeymoon_open_aria")}
          title={t("budget.honeymoon_breakdown_hint")}
        >
          <ArrowUpRight size={14} />
        </Link>
      </td>
    </tr>
  );
}

/* ─── Mobile card variants ────────────────────────────────────────── */

/** Mobile card for a regular category row. Renders the same HufInputs as the
 *  desktop table but stacked vertically so the inputs get full width on a
 *  360 px viewport. Diff lives in the header next to the category name. */
function BudgetMobileCard({
  id,
  category,
  dropOver = false,
  planned,
  actual,
  currency,
  locale,
  paid,
  readOnlyPlanned,
  readOnlyActual,
  canDelete,
  scope,
  documents,
  payments,
  onPlannedCommit,
  onActualCommit,
  onPaidCommit,
  onDocsChanged,
  onPaymentsChanged,
  onDelete,
  sources = [],
  expanded = false,
  onToggleExpand,
  split = false,
  subCount = 0,
  plannedMuted = false,
}: {
  id: string;
  category: BudgetCategory;
  /** The drag is hovering this category. */
  dropOver?: boolean;
  planned: number;
  actual: number;
  paid: number;
  currency: Currency;
  locale: Locale;
  readOnlyPlanned: boolean;
  readOnlyActual: boolean;
  canDelete: boolean;
  /** Supplier-owned lines folded into this category, named under the heading
   *  for the same reason as the desktop row: the amount is read-only here and
   *  the couple needs a way back to whoever owns it. */
  sources?: BudgetLine[];
  scope: string;
  documents: BudgetDocument[];
  payments: BudgetPayment[];
  onPlannedCommit: (v: number) => void | Promise<unknown>;
  onActualCommit: (v: number) => void | Promise<unknown>;
  onPaidCommit: (v: number) => void | Promise<unknown>;
  onDocsChanged: () => void;
  onPaymentsChanged: () => void;
  onDelete: () => void;
  /** Whether this category's own lines (see the sibling
   *  BudgetMobileCustomCard cards rendered right after this one) are shown.
   *  Mirrors the desktop table's per-category drawer — same collapsed-by-
   *  default, session-only state. */
  expanded?: boolean;
  onToggleExpand?: () => void;
  /** The category is the sum of two or more sub-items: its figures are shown
   *  as underlined totals and a caption says where to edit them. */
  split?: boolean;
  subCount?: number;
  /** Actual has reached the planning-over share: planned steps back. */
  plannedMuted?: boolean;
}) {
  const { t } = useT();
  const delta = actual - planned;
  return (
    <article
      id={id}
      data-category={category}
      data-drop-category={category}
      className={`card scroll-mt-24 p-2.5 ${dropOver ? "shadow-[inset_0_0_0_2px_theme(colors.ink.300)]" : ""}`}
    >
      <header className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-1.5">
          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-expanded={expanded}
              aria-label={t(
                expanded ? "budget.collapse_category_aria" : "budget.expand_category_aria",
                { category: t(`budget.cat.${category}`) },
              )}
              className="relative -ml-1 mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded text-ink-400 before:absolute before:-inset-2 before:content-[''] transition hover:bg-paper-100 hover:text-ink-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 dark:text-umber-400 dark:hover:bg-umber-700 dark:hover:text-paper-100"
            >
              <ChevronDown
                size={14}
                aria-hidden
                className={`transition-transform ${expanded ? "" : "-rotate-90"}`}
              />
            </button>
          )}
          <CategoryCell category={category} sources={sources} />
        </div>
        {/* Delta + bin sit together on the header row so the bin never
         *  earns its own line at the bottom of the card — saving ~36 px
         *  of vertical per category × 13 categories. Icon-only on mobile
         *  per the explicit "icon alone enough" instruction. */}
        <div className="flex shrink-0 items-center gap-1.5">
          {actual > 0 && <DeltaPill delta={delta} currency={currency} locale={locale} />}
          {canDelete && (
            <button
              type="button"
              className="touch-hit relative inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-400 transition hover:bg-blush-50 hover:text-blush-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 dark:text-umber-300 dark:hover:bg-blush-400/15 dark:hover:text-blush-300 before:absolute before:-inset-1.5 before:content-['']"
              onClick={onDelete}
              aria-label={t("budget.delete")}
              title={t("budget.delete")}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>
      {split && (
        <p className="mt-0.5 pl-6 text-[11px] text-ink-400 dark:text-umber-400">
          {t("budget.split_hint", { count: subCount })}
        </p>
      )}
      {/* Planned + Actual in a 2-col grid on mobile — the prior stacked
          layout had each label+input on its own row, so a 13-category list
          racked up an extra ~200px of vertical scroll. Tightened gaps
          (`mt-2 gap-2 mb-0.5`) cut another ~12 px per card × 13 cards. */}
      <dl className="mt-2 grid grid-cols-[1fr_1fr_auto] gap-2">
        <div className="min-w-0">
          <dt className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.planned")}
          </dt>
          <dd>
            <HufInput
              value={planned}
              onCommit={onPlannedCommit}
              readOnly={readOnlyPlanned}
              dataKey="planned"
              ariaLabel={t("budget.planned")}
              sum={split}
              compact={plannedMuted}
              muted={plannedMuted}
            />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.actual")}
          </dt>
          <dd>
            <HufInput
              value={actual}
              onCommit={onActualCommit}
              readOnly={readOnlyActual}
              dataKey="actual"
              ariaLabel={t("budget.actual")}
              copySource={planned}
              sum={split}
            />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.paid")}
          </dt>
          <dd>
            <PaidCell
              paid={paid}
              actual={actual}
              readOnly={readOnlyActual}
              align="start"
              scope={scope}
              documents={documents}
              payments={payments}
              currency={currency}
              locale={locale}
              onCommitAmount={onPaidCommit}
              onDocsChanged={onDocsChanged}
              onPaymentsChanged={onPaymentsChanged}
            />
          </dd>
        </div>
      </dl>
    </article>
  );
}

/** Mobile card for a user-added custom line. Same layout as the category
 *  card but with the user's icon + label and an always-on delete button. */
function BudgetMobileCustomCard({
  line,
  planned,
  currency,
  locale,
  scope,
  documents,
  payments,
  onPlannedCommit,
  onActualCommit,
  onPaidCommit,
  onDocsChanged,
  onPaymentsChanged,
  onOpenSchedule,
  onDelete,
  nested = false,
  grip,
  dragging = false,
  dropTarget = false,
}: {
  line: BudgetLine;
  /** Pointer handlers for the drag grip (see lib/sub_line_drag). */
  grip?: ReturnType<ReturnType<typeof useSubLineDrag>["gripFor"]>;
  dragging?: boolean;
  /** The drag is hovering this line's category. */
  dropTarget?: boolean;
  /** Headcount-scaled planned amount to display — matches the desktop table
   *  and the CostPlanningCard. The raw per-baseline value stays in `line`. */
  planned: number;
  currency: Currency;
  locale: Locale;
  scope: string;
  documents: BudgetDocument[];
  payments: BudgetPayment[];
  onPlannedCommit: (v: number) => void | Promise<unknown>;
  onActualCommit: (v: number) => void | Promise<unknown>;
  onPaidCommit: (v: number) => void | Promise<unknown>;
  onDocsChanged: () => void;
  onPaymentsChanged: () => void;
  /** Opens a supplier-owned row's payment schedule (see PaidCell). */
  onOpenSchedule?: (supplierId: string) => void;
  onDelete: () => void;
  /** True when this card sits inside an expanded category's own drawer
   *  (as opposed to a standalone "other" line at the bottom of the list) —
   *  the small left offset is what reads as "detail of the card above it"
   *  on mobile, matching the desktop table's indented BudgetSubLineTr. */
  nested?: boolean;
}) {
  const { t } = useT();
  const delta = line.actual_huf - planned;
  // Same rule as the desktop custom row: a supplier-mirrored line folded into
  // "other" is owned elsewhere and the server refuses every write to it.
  const owned = isSupplierManagedLine(line);
  // Reused for a named sub-item inside any real category's drawer, not just
  // Egyéb — the marker reflects the line's actual category rather than
  // always claiming "other-custom".
  const categoryMarker = line.category === "other" ? "other-custom" : `${line.category}-item`;
  return (
    <article
      data-budget-line-id={line.id}
      data-category={categoryMarker}
      data-drop-category={line.category}
      className={`card p-2.5 ${nested ? "ml-2" : ""} ${dragging ? "opacity-50" : ""} ${dropTarget ? "shadow-[inset_0_0_0_2px_theme(colors.ink.300)]" : ""}`}
    >
      <header className="flex items-start justify-between gap-2">
        {grip && (
          // Phone-sized grip: 32px wide and 44px tall, the full touch height.
          // touch-action none so a touch drag on it does not scroll the page.
          <button
            type="button"
            aria-label={t("budget.move_line_aria")}
            title={t("budget.move_line_aria")}
            {...grip}
            style={{ touchAction: "none" }}
            className="-ml-1.5 -my-2 inline-flex h-11 w-8 shrink-0 cursor-grab select-none items-center justify-center rounded text-ink-300 active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 dark:text-umber-500"
          >
            <GripVertical size={16} strokeWidth={1.5} aria-hidden />
          </button>
        )}
        <CustomRowLabel
          icon={line.icon}
          label={line.label}
          href={owned ? `/app/suppliers/${line.couple_supplier_id ?? line.listing_id}` : null}
        />
        {/* Bin lives inline with the delta pill — see BudgetMobileCard
         *  for the rationale. A custom line the couple typed is always
         *  deletable; one mirroring a booked supplier is not, because
         *  DELETE answers 409 locked. */}
        <div className="flex shrink-0 items-center gap-1.5">
          {line.actual_huf > 0 && <DeltaPill delta={delta} currency={currency} locale={locale} />}
          {!owned && (
            <button
              type="button"
              className="relative touch-hit inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-400 transition hover:bg-blush-50 hover:text-blush-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 dark:text-umber-300 dark:hover:bg-blush-400/15 dark:hover:text-blush-300"
              onClick={onDelete}
              aria-label={t("budget.delete")}
              title={t("budget.delete")}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>
      <dl className="mt-2 grid grid-cols-[1fr_1fr_auto] gap-2">
        <div className="min-w-0">
          <dt className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.planned")}
          </dt>
          <dd>
            <HufInput
              value={planned}
              onCommit={onPlannedCommit}
              readOnly={owned}
              dataKey="planned"
              ariaLabel={t("budget.planned")}
            />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.actual")}
          </dt>
          <dd>
            <HufInput
              value={line.actual_huf}
              onCommit={onActualCommit}
              readOnly={owned}
              dataKey="actual"
              ariaLabel={t("budget.actual")}
              copySource={planned}
            />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.paid")}
          </dt>
          <dd>
            <PaidCell
              paid={line.paid_huf}
              actual={owned ? line.planned_huf : line.actual_huf}
              readOnly={owned}
              align="start"
              scope={scope}
              documents={documents}
              payments={payments}
              currency={currency}
              locale={locale}
              onCommitAmount={onPaidCommit}
              onDocsChanged={onDocsChanged}
              onPaymentsChanged={onPaymentsChanged}
              onOpenSchedule={
                owned && line.couple_supplier_id && onOpenSchedule
                  ? () => onOpenSchedule(line.couple_supplier_id as string)
                  : undefined
              }
            />
          </dd>
        </div>
      </dl>
    </article>
  );
}

/** Read-only mobile card mirror of HoneymoonAggregateRow. Tapping anywhere
 *  on it routes to /app/honeymoon where the breakdown actually lives. */
function HoneymoonAggregateCard({
  planned,
  actual,
  locale,
  currency,
}: {
  planned: number;
  actual: number;
  locale: Locale;
  currency: Currency;
}) {
  const { t } = useT();
  const Icon = CATEGORY_ICONS.honeymoon;
  const delta = actual - planned;
  return (
    <Link
      to="/app/honeymoon"
      className="card flex flex-col gap-2 p-3 transition hover:border-blush-300 dark:hover:border-blush-400/60"
      aria-label={t("budget.honeymoon_open_aria")}
    >
      <header className="flex items-start justify-between gap-3">
        <span className="inline-flex items-center gap-2 text-sm text-ink-800 dark:text-paper-100">
          <Icon size={14} className="text-ink-500 dark:text-umber-300" aria-hidden />
          {t("budget.cat.honeymoon")}
        </span>
        <ArrowUpRight size={14} className="shrink-0 text-ink-400 dark:text-umber-300" aria-hidden />
      </header>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className="text-xs uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.planned")}
          </dt>
          <dd
            className={`tabular-nums ${planned === 0 ? "text-ink-400 dark:text-umber-400" : "text-ink-900 dark:text-paper-50"}`}
          >
            {formatMoney(planned, currency, locale)}
          </dd>
        </div>
        <div>
          <dt className="text-xs uppercase tracking-wide text-ink-500 dark:text-umber-300">
            {t("budget.actual")}
          </dt>
          <dd className="tabular-nums text-ink-900 dark:text-paper-50">
            {formatMoney(actual, currency, locale)}
          </dd>
        </div>
      </dl>
      {actual > 0 && delta !== 0 && (
        <DeltaPill delta={delta} currency={currency} locale={locale} className="self-end" />
      )}
    </Link>
  );
}

/** Inline "add custom line" affordance for mobile — `<button>` that toggles
 *  into a stacked form. Mirrors the desktop AddCustomRowTr's contract so the
 *  same `onAdd` callback feeds both. */
function AddCustomRowMobile({
  onAdd,
}: {
  onAdd: (
    label: string,
    plannedHuf: number,
    options?: { perGuest?: boolean; icon?: string | null },
  ) => Promise<void>;
}) {
  const { t, locale } = useT();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [amountDraft, setAmountDraft] = useState("");
  const [iconSlug, setIconSlug] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setOpen(false);
    setLabel("");
    setAmountDraft("");
    setIconSlug(null);
    setError(null);
    setSaving(false);
  }

  async function commit() {
    const trimmed = label.trim();
    const amount = Number(amountDraft.replace(/\D/g, "") || "0");
    if (!trimmed) {
      setError(t("budget.custom_row_label_placeholder"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onAdd(trimmed, amount, { icon: iconSlug });
      reset();
    } catch {
      setError(t("common.error_generic"));
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-2xl border border-dashed border-paper-300 px-3 py-3 text-sm text-ink-500 transition hover:border-ink-400 hover:text-ink-700 dark:border-umber-700 dark:text-umber-300 dark:hover:border-umber-600 dark:hover:text-paper-100"
      >
        + {t("budget.custom_row_add")}
      </button>
    );
  }

  return (
    <article className="card p-3">
      <label className="block">
        <span className="field-label">{t("budget.custom_row_label_placeholder")}</span>
        <input
          autoFocus
          type="text"
          maxLength={80}
          value={label}
          disabled={saving}
          onChange={(e) => {
            setLabel(e.target.value);
            if (error) setError(null);
          }}
          className="input"
        />
      </label>
      <label className="mt-2 block">
        <span className="field-label">{t("budget.custom_row_amount_placeholder")}</span>
        <input
          type="text"
          inputMode="numeric"
          maxLength={14}
          value={amountDraft}
          disabled={saving}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, "");
            setAmountDraft(digits === "" ? "" : formatNumber(Number(digits), locale));
          }}
          className="input text-right tabular-nums"
        />
      </label>
      <div
        role="radiogroup"
        aria-label={t("budget.custom_row_icon_label")}
        className="mt-3 flex flex-wrap items-center gap-1"
      >
        <span className="mr-1 text-[11px] uppercase tracking-wide text-ink-400 dark:text-umber-300">
          {t("budget.custom_row_icon_label")}
        </span>
        {CUSTOM_ICON_CHOICES.map(({ slug, Icon }) => {
          const selected = iconSlug === slug;
          return (
            <button
              key={slug}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={saving}
              onClick={() => setIconSlug(selected ? null : slug)}
              aria-label={t(`budget.custom_row_icon_choice.${slug}` as const)}
              className={`inline-flex h-9 w-9 items-center justify-center rounded-md border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 ${
                selected
                  ? "border-blush-500 bg-blush-50 text-blush-700 dark:border-blush-400/60 dark:bg-blush-400/15 dark:text-blush-300"
                  : "border-paper-300 text-ink-500 hover:border-paper-400 hover:text-ink-700 dark:border-umber-700 dark:text-umber-300 dark:hover:border-umber-600 dark:hover:text-paper-100"
              }`}
            >
              <Icon size={14} aria-hidden />
            </button>
          );
        })}
      </div>
      {error && (
        <p className="mt-2 text-[11px] text-blush-700 dark:text-blush-300" role="alert">
          {error}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className="btn-ghost btn-sm" onClick={reset} disabled={saving}>
          {t("budget.custom_row_cancel")}
        </button>
        <button type="button" className="btn-primary btn-sm" onClick={commit} disabled={saving}>
          {t("budget.custom_row_save")}
        </button>
      </div>
    </article>
  );
}

/** Compact diff chip — colored by sign, hidden when zero. Shared by all
 *  mobile budget cards so the visual treatment is consistent. */
function DeltaPill({
  delta,
  currency,
  locale,
  className = "",
}: {
  delta: number;
  currency: Currency;
  locale: Locale;
  className?: string;
}) {
  if (delta === 0) return null;
  const positive = delta > 0;
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${
        positive
          ? "bg-red-50 text-red-700 dark:bg-red-400/15 dark:text-red-300"
          : "bg-emerald-50 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300"
      } ${className}`}
    >
      {formatMoney(delta, currency, locale)}
    </span>
  );
}

/* ─── Snapshots ────────────────────────────────────────────────────── */

function SnapshotCard({
  snapshot,
  livePlannedTotal,
  livePlannedByCategory,
  locale,
  currency,
  restoring,
  disabled,
  onRestore,
  onRemove,
}: {
  snapshot: BudgetSnapshot;
  livePlannedTotal: number;
  /** Per-category live planned, for the breakdown's "what has moved since"
   *  column. Baseline units, matching the snapshot payload. */
  livePlannedByCategory: ReadonlyMap<BudgetCategory, number>;
  locale: Locale;
  currency: Currency;
  /** This card is the one currently being restored — show a spinner. */
  restoring: boolean;
  /** Another card is being restored — soft-disable both actions here so the
   *  user can't pile up parallel restores while one is in-flight. */
  disabled: boolean;
  onRestore: () => void;
  onRemove: () => void;
}) {
  const { t } = useT();
  const [breakdownOpen, setBreakdownOpen] = useState(false);
  let planned = 0;
  let actual = 0;
  try {
    const arr = JSON.parse(snapshot.payload_json) as {
      planned_huf?: unknown;
      actual_huf?: unknown;
    }[];
    for (const l of arr) {
      planned += Number(l.planned_huf) || 0;
      actual += Number(l.actual_huf) || 0;
    }
  } catch {
    // ignore — bad payload still shows zeros, not a crash.
  }
  const diff = livePlannedTotal - planned;
  const created = formatUnixDate(snapshot.created_at, locale);
  const diffStr = (diff >= 0 ? "+" : "") + formatMoney(diff, currency, locale);

  return (
    <div className="card-hover">
      <h3 className="text-base font-semibold">{snapshot.name}</h3>
      <p className="mt-0.5 text-xs uppercase tracking-wide text-ink-400 dark:text-umber-300">
        {created}
      </p>
      <dl className="mt-3 space-y-1 text-xs text-ink-700 dark:text-paper-100">
        <div className="flex items-baseline justify-between gap-2">
          <dt className="text-ink-500 dark:text-umber-300">{t("budget.snapshot_planned_label")}</dt>
          <dd className="tabular-nums">{formatMoney(planned, currency, locale)}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <dt className="text-ink-500 dark:text-umber-300">{t("budget.snapshot_actual_label")}</dt>
          <dd className="tabular-nums">{formatMoney(actual, currency, locale)}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <dt className="text-ink-500 dark:text-umber-300">{t("budget.snapshot_diff_label")}</dt>
          <dd
            className={`tabular-nums ${diff > 0 ? "text-blush-700 dark:text-blush-300" : diff < 0 ? "text-ink-500 dark:text-umber-300" : "text-ink-400 dark:text-umber-300"}`}
          >
            {diffStr}
          </dd>
        </div>
      </dl>
      {/* Three actions on a tight card — flex-wrap so they spill to a second
       *  row on the narrowest layouts instead of overflowing horizontally. */}
      <div className="mt-3 flex flex-wrap items-center gap-1">
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={onRestore}
          disabled={restoring || disabled}
          aria-label={t("budget.snapshot_restore_label")}
        >
          {restoring ? (
            <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcw size={14} />
          )}{" "}
          {t("budget.snapshot_restore_label")}
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={() => setBreakdownOpen(true)}
          disabled={restoring || disabled}
          aria-label={t("budget.snapshot_breakdown_label")}
        >
          <BarChart3 size={14} /> {t("budget.snapshot_breakdown_label")}
        </button>
        <button
          type="button"
          className="btn-ghost btn-sm text-blush-700 dark:text-blush-300"
          onClick={onRemove}
          disabled={restoring || disabled}
        >
          <Trash2 size={14} /> {t("budget.delete")}
        </button>
      </div>
      {breakdownOpen && (
        <SnapshotBreakdownDialog
          snapshot={snapshot}
          livePlannedByCategory={livePlannedByCategory}
          locale={locale}
          currency={currency}
          onClose={() => setBreakdownOpen(false)}
        />
      )}
    </div>
  );
}

/** Modal showing the per-category planned/actual totals captured inside one
 *  saved snapshot, each set against what that category plans TODAY. A saved
 *  scenario that can only be read back on its own terms answers "what did I
 *  say in March"; the question a couple actually has weeks later is "what has
 *  moved since", and that one needs both numbers side by side. Reading it is
 *  also what makes Restore a decision rather than a leap. */
function SnapshotBreakdownDialog({
  snapshot,
  livePlannedByCategory,
  locale,
  currency,
  onClose,
}: {
  snapshot: BudgetSnapshot;
  livePlannedByCategory: ReadonlyMap<BudgetCategory, number>;
  locale: Locale;
  currency: Currency;
  onClose: () => void;
}) {
  const { t } = useT();

  // Parse + aggregate by category. Defensive: a malformed payload yields an
  // empty breakdown rather than a crash (matches `SnapshotCard`'s inline
  // parse).
  const { rows, totalPlanned, totalActual, totalLive } = useMemo(() => {
    const agg = new Map<BudgetCategory, { planned: number; actual: number }>();
    try {
      const arr = JSON.parse(snapshot.payload_json) as {
        category?: unknown;
        planned_huf?: unknown;
        actual_huf?: unknown;
      }[];
      for (const l of arr) {
        // Only trust strings that match the closed BudgetCategory set. The
        // mapper-side guard already validates server-issued categories, but
        // payload_json is opaque JSON so we re-check here.
        const cat = l.category as BudgetCategory;
        if (typeof cat !== "string") continue;
        const planned = Number(l.planned_huf) || 0;
        const actual = Number(l.actual_huf) || 0;
        const entry = agg.get(cat) ?? { planned: 0, actual: 0 };
        entry.planned += planned;
        entry.actual += actual;
        agg.set(cat, entry);
      }
    } catch {
      // ignore — empty breakdown table is the graceful fallback.
    }
    // A category the couple has added SINCE the snapshot exists only on the
    // live side, and it is often the most interesting line in the table. Union
    // the two key sets rather than walking the payload alone, or the per-row
    // deltas silently fail to add up to the total delta.
    const categories = new Set<BudgetCategory>([...agg.keys(), ...livePlannedByCategory.keys()]);
    const rows = Array.from(categories)
      .map((category) => {
        const saved = agg.get(category) ?? { planned: 0, actual: 0 };
        return {
          category,
          planned: saved.planned,
          actual: saved.actual,
          live: livePlannedByCategory.get(category) ?? 0,
        };
      })
      // Hide rows that are zero on BOTH sides so the table stays scannable.
      .filter((r) => r.planned !== 0 || r.actual !== 0 || r.live !== 0)
      // Heaviest planned spend first, falling back to the live figure so a
      // category added since the snapshot still sorts sensibly.
      .sort((a, b) => b.planned - a.planned || b.live - a.live);
    let totalPlanned = 0;
    let totalActual = 0;
    let totalLive = 0;
    for (const r of rows) {
      totalPlanned += r.planned;
      totalActual += r.actual;
      totalLive += r.live;
    }
    return { rows, totalPlanned, totalActual, totalLive };
  }, [snapshot.payload_json, livePlannedByCategory]);

  /** The "since you saved this" figure. Rendered under the saved planned
   *  amount rather than as its own column: five columns do not fit a modal on
   *  a phone, and the delta only means anything next to the number it is a
   *  delta from. Suppressed at zero, which is the common case and reads as
   *  noise repeated down every row. */
  function deltaCell(saved: number, live: number) {
    const delta = live - saved;
    if (delta === 0) return null;
    return (
      <span
        className={`block text-[10px] font-medium tabular-nums ${
          delta > 0 ? "text-blush-700 dark:text-blush-300" : "text-ink-500 dark:text-umber-300"
        }`}
        title={t("budget.snapshot_delta_title")}
      >
        {/* One text node: split across two, the sign and the amount can't be
         *  matched (or read aloud) as a single figure. */}
        {`${delta > 0 ? "+" : ""}${formatMoney(delta, currency, locale)}`}
      </span>
    );
  }

  return (
    <Dialog
      open
      title={t("budget.snapshot_breakdown_title")}
      role="dialog"
      closeOnBackdrop
      onClose={onClose}
      footer={
        <button type="button" className="btn-primary" onClick={onClose}>
          {t("a11y.close")}
        </button>
      }
    >
      <div className="space-y-3">
        <p className="text-xs uppercase tracking-wide text-ink-400 dark:text-umber-300">
          {snapshot.name}
        </p>
        {/* Names the small second figure once, at the top, instead of
         *  repeating a label on every row. */}
        {rows.length > 0 && totalLive !== totalPlanned && (
          <p className="text-xs text-ink-500 dark:text-umber-300">
            {t("budget.snapshot_breakdown_vs_now")}
          </p>
        )}
        {rows.length === 0 ? (
          <p className="text-ink-500 dark:text-umber-300">{t("budget.lines_empty")}</p>
        ) : (
          <div className="-mx-2 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-ink-500 dark:text-umber-300">
                <tr>
                  <th className="px-2 py-2 font-medium">{t("budget.category")}</th>
                  <th className="px-2 py-2 text-right font-medium">{t("budget.planned")}</th>
                  <th className="px-2 py-2 text-right font-medium">{t("budget.actual")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  // `payload_json` is opaque JSON that can outlive a category
                  // rename, so this lookup can miss. An undefined component
                  // is not a blank cell, it is a React "Element type is
                  // invalid" throw that takes the whole dialog down.
                  const Icon = CATEGORY_ICONS[row.category] ?? MoreHorizontal;
                  return (
                    <tr
                      key={row.category}
                      className="border-t border-paper-200 dark:border-umber-700"
                    >
                      <td className="px-2 py-2 align-middle">
                        <span className="inline-flex items-center gap-2 text-ink-800 dark:text-paper-100">
                          <Icon
                            size={14}
                            className="text-ink-500 dark:text-umber-300"
                            aria-hidden
                          />
                          {t(`budget.cat.${row.category}`)}
                        </span>
                      </td>
                      <td className="px-2 py-2 text-right align-middle tabular-nums text-ink-900 dark:text-paper-50">
                        {formatMoney(row.planned, currency, locale)}
                        {deltaCell(row.planned, row.live)}
                      </td>
                      <td className="px-2 py-2 text-right align-middle tabular-nums text-ink-900 dark:text-paper-50">
                        {formatMoney(row.actual, currency, locale)}
                      </td>
                    </tr>
                  );
                })}
                <tr className="border-t border-paper-300 font-medium dark:border-umber-700">
                  <td className="px-2 py-2 align-middle text-ink-900 dark:text-paper-50">
                    {t("budget.snapshot_breakdown_total_label")}
                  </td>
                  <td className="px-2 py-2 text-right align-middle tabular-nums text-ink-900 dark:text-paper-50">
                    {formatMoney(totalPlanned, currency, locale)}
                    {deltaCell(totalPlanned, totalLive)}
                  </td>
                  <td className="px-2 py-2 text-right align-middle tabular-nums text-ink-900 dark:text-paper-50">
                    {formatMoney(totalActual, currency, locale)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function formatUnixDate(unixMs: number, locale: Locale): string {
  // Stored as ms (UnixMs). Be defensive: if the value looks like seconds (small
  // 10-digit), upscale.
  const ms = unixMs > 1e12 ? unixMs : unixMs * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(intlLocale(locale), {
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(d);
}

/* ─── HUF mask input ────────────────────────────────────────────────── */

/** How long the post-save tick stays on an amount field. Long enough to catch
 *  out of the corner of the eye while tabbing to the next cell, short enough
 *  that a column of ticks never accumulates. */
const SAVED_TICK_MS = 1600;

/** Numeric HUF input that accepts space- and dot-separated thousands. Stores
 *  the canonical integer Forint via `onCommit`. Live-formats on blur for
 *  legibility. Rejects negatives and bogus chars.
 *
 *  `readOnly` flips the input to non-editable (used by frozen budget rows so
 *  the planned amount stays pinned). `dataKey` (e.g. `"planned"`) emits a
 *  `data-budget-<key>="true"` attribute so the dashboard-→-table deep-link
 *  effect can focus the right cell on arrival. */
function HufInput({
  value,
  onCommit,
  readOnly = false,
  dataKey,
  ariaLabel,
  copySource,
  compact = false,
  muted = false,
  flat = false,
  sum = false,
}: {
  value: number;
  /** Resolving to `false` means the write failed and the caller has already
   *  surfaced its own error — the saved tick stays away. Anything else
   *  (including `undefined`, for handlers that can't fail) counts as saved. */
  onCommit: (v: number) => void | Promise<unknown>;
  readOnly?: boolean;
  dataKey?: "planned" | "actual" | "paid";
  ariaLabel?: string;
  /** Planned amount this field may borrow with one tap instead of the couple
   *  retyping a number they already entered above. Offered only on an
   *  untouched "actual" field (`value === 0`) — once there's a real figure
   *  in it, offering to overwrite it is more risk than the tap saves. */
  copySource?: number;
  /** Sub-item rows: a smaller field so the nested amounts read as detail
   *  under their category. The mobile 16px floor in index.css still applies. */
  compact?: boolean;
  /** Secondary figure: drawn in the quiet ink, so the primary one reads first. */
  muted?: boolean;
  /** Sub-item rows: no box at rest, so the amount reads as part of its line
   *  under the category's tree connector. The outline returns on hover/focus. */
  flat?: boolean;
  /** A category total that is the sum of its sub-items: no box, only an
   *  underline once the figure holds a number, so it reads as a total. */
  sum?: boolean;
}) {
  // Amounts group in the READER's locale ("1,500,000" in EN, "1.500.000" in ES,
  // "1 500 000" in HU). This was pinned to "hu" while the card around it was
  // already locale-aware, so an English workspace read its own money in
  // Hungarian. Parsing stays locale-agnostic (`parseAmountInput`), so a
  // switch mid-edit can't turn a valid figure into an error.
  const { t, locale } = useT();
  const [draft, setDraft] = useState<string>(formatNumber(value, locale));
  const [error, setError] = useState(false);
  // Transient "saved" tick. A toast per amount edit would be unbearable on a
  // page whose whole point is typing 13 numbers in a row, but with no
  // acknowledgement at all the couple has no way to tell a committed edit
  // from one that never left the field.
  const [saved, setSaved] = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Gates the copy-from-planned button: hidden while the field is actively
  // being typed into, so it never sits under a number the couple is mid-way
  // through entering themselves.
  const [isFocused, setIsFocused] = useState(false);
  // A planned amount of nothing reads as a placeholder, not a figure: greyed
  // until focused, so the rows that carry real money stand out.
  const zeroPlanned =
    dataKey === "planned" && !isFocused && !error && /^[-\s.,\u00a0\u202f0]*$/.test(draft);
  const draftHasNumber = /[1-9]/.test(draft);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set while a pointer-initiated focus is still waiting for its mouseup —
  // see `onFocus` / `onMouseUp` below.
  const selectingRef = useRef(false);
  // Where to drop the caret after the next render — measured in *digits*
  // before the cursor in the raw input, so reformatting (which changes the
  // space positions) can put it back at the equivalent spot in the grouped
  // output. Null means "leave the caret alone" (initial mount / blur).
  const caretDigitsRef = useRef<number | null>(null);

  // Reset when the upstream value changes (e.g. snapshot reload, refresh), or
  // when the reader switches language and the grouping has to be redrawn.
  useEffect(() => {
    setDraft(formatNumber(value, locale));
    setError(false);
  }, [value, locale]);

  useEffect(
    () => () => {
      if (savedTimer.current !== null) clearTimeout(savedTimer.current);
    },
    [],
  );

  // Restore caret to the digit-equivalent position after a reformat.
  useEffect(() => {
    const wantDigits = caretDigitsRef.current;
    if (wantDigits === null) return;
    caretDigitsRef.current = null;
    const el = inputRef.current;
    if (!el) return;
    let pos = 0;
    let seen = 0;
    while (pos < draft.length && seen < wantDigits) {
      if (/[\d-]/.test(draft[pos] ?? "")) seen++;
      pos++;
    }
    el.setSelectionRange(pos, pos);
  }, [draft]);

  function onChange(e: ChangeEvent<HTMLInputElement>) {
    if (readOnly) return;
    const raw = e.target.value;
    // Count digit-like chars before the caret in the *raw* input — that's
    // the anchor we want to preserve across the reformat.
    const selStart = e.target.selectionStart ?? raw.length;
    const digitsBeforeCaret = raw.slice(0, selStart).replace(/[^\d-]/g, "").length;

    // Strip everything except digits and a leading minus so the grouping
    // re-applies cleanly. A bare "-" while typing is left as-is so the
    // user can type a negative number digit-by-digit.
    const stripped = raw.replace(/[^\d-]/g, "");
    if (stripped === "" || stripped === "-") {
      caretDigitsRef.current = digitsBeforeCaret;
      setDraft(stripped);
      if (error) setError(false);
      return;
    }
    const n = Number(stripped);
    if (!Number.isFinite(n)) {
      // Fall back to whatever the user typed if Number choked (shouldn't
      // happen given the strip, but covers edge cases like "--"). We don't
      // reformat in this branch, so no caret restore needed.
      setDraft(raw);
      if (error) setError(false);
      return;
    }
    caretDigitsRef.current = digitsBeforeCaret;
    setDraft(formatNumber(n, locale));
    if (error) setError(false);
  }

  // Select the whole amount on focus, so typing REPLACES it. Without this,
  // clicking into "200 000" drops a caret wherever the pointer happened to
  // land and the next keystroke types into the middle of the number: the
  // couple entered a new figure and got a mangled one, with no error and no
  // way to notice beyond re-reading the cell.
  function onFocus(e: FocusEvent<HTMLInputElement>) {
    setIsFocused(true);
    if (readOnly) return;
    selectingRef.current = true;
    e.currentTarget.select();
  }

  // The guard that makes the select-all stick on a desktop click. Focus fires
  // first and selects; the default mouseup would then collapse the selection
  // back to the click point. An intentional drag-select is unaffected — by
  // the time mouseup runs the drag has already set its own range, and this
  // only suppresses the collapse.
  function onMouseUp(e: ReactMouseEvent<HTMLInputElement>) {
    if (!selectingRef.current) return;
    selectingRef.current = false;
    e.preventDefault();
  }

  // Shared by the normal blur-commit and the copy-from-planned button, so
  // both paths get the same re-format, no-op-on-unchanged, and saved-tick
  // behaviour instead of the button needing its own copy of it.
  async function commitValue(parsed: number) {
    setDraft(formatNumber(parsed, locale));
    if (parsed === value) return;
    const outcome = await onCommit(parsed);
    if (outcome === false) return;
    setSaved(true);
    if (savedTimer.current !== null) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => {
      savedTimer.current = null;
      setSaved(false);
    }, SAVED_TICK_MS);
  }

  async function onBlur() {
    selectingRef.current = false;
    setIsFocused(false);
    if (readOnly) return;
    const parsed = parseAmountInput(draft);
    if (parsed === null) {
      setError(true);
      return;
    }
    await commitValue(parsed);
  }

  function onCopyPlanned() {
    if (readOnly || !copySource) return;
    void commitValue(copySource);
  }

  // Only ever offered on an empty "actual" field with a real planned amount
  // to borrow, and hidden mid-typing so it never sits under a number the
  // couple is entering themselves — see the `copySource` prop doc above.
  const showCopyButton =
    !readOnly && !isFocused && dataKey === "actual" && !!copySource && value === 0;

  return (
    <span className="relative block">
      <input
        ref={inputRef}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        readOnly={readOnly}
        data-budget-planned={dataKey === "planned" ? "true" : undefined}
        data-budget-actual={dataKey === "actual" ? "true" : undefined}
        aria-label={ariaLabel}
        className={`input ${compact ? "h-7 text-xs" : "h-9 text-sm"} min-h-0 py-1 tabular-nums ${flat || sum ? "text-right" : "text-center"} ${
          error ? "input-invalid" : ""
        } ${showCopyButton ? "pr-7" : ""} ${readOnly && !sum ? "cursor-not-allowed bg-paper-100 text-ink-500 dark:bg-umber-700/60 dark:text-umber-300" : ""} ${zeroPlanned ? "text-ink-400 dark:text-umber-400" : ""} ${muted ? "text-ink-500 dark:text-umber-300" : ""} ${flat ? "border-transparent bg-transparent shadow-none hover:border-paper-300 focus:border-ink-300 dark:hover:border-umber-600 dark:focus:border-umber-500" : ""} ${sum ? `cursor-default rounded-none border-x-0 border-t-0 bg-transparent px-0 shadow-none text-ink-900 dark:text-paper-50 ${draftHasNumber ? "border-b border-paper-400 dark:border-umber-500" : "border-b-0"}` : ""}`}
        value={draft}
        onChange={onChange}
        onFocus={onFocus}
        onMouseUp={onMouseUp}
        onBlur={onBlur}
        aria-invalid={error || undefined}
      />
      {saved && (
        <Check
          size={12}
          aria-hidden
          className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-emerald-600 dark:text-emerald-400"
        />
      )}
      {showCopyButton && (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onCopyPlanned}
          aria-label={t("budget.copy_planned_to_actual")}
          title={t("budget.copy_planned_to_actual")}
          className="touch-hit absolute right-0.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-ink-400 transition hover:bg-blush-50 hover:text-blush-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blush-200 dark:text-umber-300 dark:hover:bg-blush-400/15 dark:hover:text-blush-300"
        >
          <Equal size={13} aria-hidden="true" />
        </button>
      )}
      {/* Announced once per commit; the tick alone says nothing to a screen
       *  reader, and this is the only confirmation the edit produces. */}
      <span role="status" className="sr-only">
        {saved ? t("budget.saved") : ""}
      </span>
    </span>
  );
}
