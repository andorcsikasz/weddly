// Guest list manager, grouped by household. Each household carries the
// 8-character RSVP check-in code and a copy-link button for the airport-style
// "couple slug + code" credential. The guest drawer assigns or creates
// households so couples can pre-link plus-ones, families, etc.

import type {
  Couple,
  Guest,
  GuestCertainty,
  GuestGroupTag,
  GuestKind,
  Household,
  CustomMealKey,
  MealChoice,
  MealSlotKey,
  MealMenu,
  RsvpStatus,
} from "@shared/types";
import { familyHouseholdLabel } from "@shared/household_label";
import { ExpandingSearch } from "../components/ExpandingSearch";
import { GuestsFirstRun, type MealIntent } from "../components/GuestsFirstRun";
import { intlLocale } from "../lib/format";
import {
  MEAL_LABEL_MAX,
  isCustomMealKey,
  MEAL_ORDER,
  customMealCount,
  isCustomMealMenu,
  MEAL_MAX_CUSTOM,
  nextCustomMealKey,
  mealItemLabel,
  normalizeMealMenuInput,
} from "@shared/meals";
import {
  ArrowDownAZ,
  ArrowUpDown,
  Atom,
  Baby,
  Ban,
  Bed,
  Beef,
  Briefcase,
  ArrowRight,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  CheckCircle2,
  ChevronDown,
  ClipboardCopy,
  Clock,
  Columns3,
  Cookie,
  Crown,
  Download,
  Egg,
  Eye,
  Filter,
  Fish,
  Gauge,
  Gem,
  GripVertical,
  Heart,
  Home,
  HousePlus,
  LayoutGrid,
  Leaf,
  Link2,
  Lock,
  Mail,
  MessageSquareQuote,
  Milk,
  Minus,
  MoreHorizontal,
  Nut,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Printer,
  RotateCcw,
  Send,
  CircleHelp,
  Hourglass,
  Shell,
  Sprout,
  Table as TableIcon,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  UserPlus,
  Users,
  UsersRound,
  Utensils,
  Wheat,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useSearchParams } from "react-router-dom";
import { Dialog, Skeleton, useConfirm, useToast, ViewSelect } from "../components/ui";
import { ApiError } from "../lib/api";
import { GuestInvitesCenter } from "./GuestInvitesPage";
import {
  type GuestUpsert,
  coupleApi,
  fetchPdfBlob,
  guestApi,
  householdApi,
  placeCardsUrl,
} from "../lib/endpoints";
import { type Locale, useT } from "../lib/i18n";
import { useDocumentMeta } from "../lib/seo";
import {
  type SongEntry,
  parseSongRequests,
  serializeSongRequests,
  SongRequestList,
} from "../components/SongRequestList";

interface ImportResult {
  created_count: number;
  errors: { row: number; reason: string }[];
}

const GROUPS: GuestGroupTag[] = [
  "his_family",
  "her_family",
  "his_friends",
  "her_friends",
  "shared_friends",
  "work",
  "other",
];

/** One hue per side/group tag, reused everywhere the tag appears (the
 *  household's own chip, the filter panel, the grouped-view section
 *  headers) so the colour is a stable identity for that group rather than
 *  something the couple has to re-learn per surface. "His" tags sit in the
 *  blue family, "her" tags in the magenta family (paired but distinct
 *  within each side), and the three tags with no side get their own
 *  unrelated hues. Deliberately avoids emerald (the RSVP "yes" signal),
 *  blush (delete/danger throughout this page) and sky/amber/orange/yellow/
 *  cyan (already the dietary-allergen tones a few hundred lines down) so no
 *  colour on this page means two different things. */
const GROUP_TAG_TONE: Record<GuestGroupTag, string> = {
  his_family:
    "border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-400/40 dark:bg-indigo-400/15 dark:text-indigo-300",
  his_friends:
    "border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-400/40 dark:bg-blue-400/15 dark:text-blue-300",
  her_family:
    "border-fuchsia-300 bg-fuchsia-50 text-fuchsia-800 dark:border-fuchsia-400/40 dark:bg-fuchsia-400/15 dark:text-fuchsia-300",
  her_friends:
    "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-400/40 dark:bg-violet-400/15 dark:text-violet-300",
  shared_friends:
    "border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-400/40 dark:bg-teal-400/15 dark:text-teal-300",
  work: "border-slate-300 bg-slate-50 text-slate-800 dark:border-slate-400/40 dark:bg-slate-400/15 dark:text-slate-300",
  other:
    "border-stone-300 bg-stone-50 text-stone-800 dark:border-stone-400/40 dark:bg-stone-400/15 dark:text-stone-300",
};
/** Louder variant of the same hue for a PRESSED/active chip — solid fill
 *  instead of a tint, mirroring how the generic filter chip already goes
 *  dark-solid when active. */
const GROUP_TAG_TONE_ACTIVE: Record<GuestGroupTag, string> = {
  his_family:
    "border-indigo-600 bg-indigo-600 text-white dark:border-indigo-500 dark:bg-indigo-500",
  his_friends: "border-blue-600 bg-blue-600 text-white dark:border-blue-500 dark:bg-blue-500",
  her_family:
    "border-fuchsia-600 bg-fuchsia-600 text-white dark:border-fuchsia-500 dark:bg-fuchsia-500",
  her_friends:
    "border-violet-600 bg-violet-600 text-white dark:border-violet-500 dark:bg-violet-500",
  shared_friends: "border-teal-600 bg-teal-600 text-white dark:border-teal-500 dark:bg-teal-500",
  work: "border-slate-600 bg-slate-600 text-white dark:border-slate-500 dark:bg-slate-500",
  other: "border-stone-600 bg-stone-600 text-white dark:border-stone-500 dark:bg-stone-500",
};
/** Solid dot/accent-bar colour per tag — used where text-on-tint isn't the
 *  shape (a small swatch, a left accent border). */
const GROUP_TAG_DOT: Record<GuestGroupTag, string> = {
  his_family: "bg-indigo-500",
  his_friends: "bg-blue-500",
  her_family: "bg-fuchsia-500",
  her_friends: "bg-violet-500",
  shared_friends: "bg-teal-500",
  work: "bg-slate-500",
  other: "bg-stone-500",
};

/** RSVP chip tones, the table's twin of the card view's `RsvpBadge`: "yes"
 *  pops in emerald, "maybe" is amber (a declared answer, unlike pending), and
 *  "pending" stays a dashed neutral. Kept away from the group tones above the
 *  same way emerald/blush/amber already are, so one colour never means a group
 *  and a status at once. */
const RSVP_TONE: Record<RsvpStatus, string> = {
  yes: "border-emerald-300 bg-emerald-100 text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-400/15 dark:text-emerald-300",
  no: "border-blush-200 bg-blush-50 text-blush-700 dark:border-blush-400/40 dark:bg-blush-400/15 dark:text-blush-300",
  maybe:
    "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-300",
  pending:
    "border-dashed border-paper-300 bg-paper-100 text-umber-500 dark:border-umber-600 dark:bg-umber-800 dark:text-umber-400",
};

/** Solid fills for the icon-only RSVP cell (table view). With no word
 *  beside it the colour carries the whole answer, so it runs at full
 *  strength: green / yellow / red / grey, white glyph (black on the yellow). */
const RSVP_SOLID: Record<RsvpStatus, string> = {
  yes: "border-emerald-500 bg-emerald-500 text-white",
  maybe: "border-amber-400 bg-amber-400 text-ink-900",
  no: "border-red-500 bg-red-500 text-white",
  pending: "border-stone-400 bg-stone-400 text-white dark:border-stone-500 dark:bg-stone-500",
};

/** One lucide glyph per status for the RSVP chip + menu. The same icons as the
 *  couple-facing RSVP vocabulary: check = coming, ban = declined, minus =
 *  tentative, clock = still waiting. */
const RSVP_GLYPH: Record<RsvpStatus, ReactNode> = {
  yes: <Check size={13} aria-hidden />,
  no: <Ban size={13} aria-hidden />,
  maybe: <Minus size={13} aria-hidden />,
  pending: <Clock size={13} aria-hidden />,
};

/** Most-sure to least-sure, and also the picker's option order. Kept out of
 *  `RSVP_TONE`'s emerald/blush/amber palette on purpose — certainty is the
 *  COUPLE's own read on a guest, never the guest's own answer, and the two
 *  chips sit in adjacent columns; a shared hue would read as one signal. This
 *  one runs its own green→red gradient instead, so the tone itself carries
 *  "how sure" independent of the label. */
const CERTAINTY_ORDER: GuestCertainty[] = ["definite", "likely", "unsure", "unlikely"];
/** 4 → 1: how many of the meter's dots are filled. */
const CERTAINTY_LEVEL: Record<GuestCertainty, number> = {
  definite: 4,
  likely: 3,
  unsure: 2,
  unlikely: 1,
};
const CERTAINTY_DOT: Record<GuestCertainty, string> = {
  definite: "bg-emerald-500",
  likely: "bg-lime-500",
  unsure: "bg-amber-500",
  unlikely: "bg-rose-500",
};

/** Every slot this couple offers, in render order: the six canonical ones and
 *  then their own. Replaces a hardcoded six-item array that could not show a
 *  couple-defined option however many they added. */
function mealSlots(menu: MealMenu | null | undefined): MealSlotKey[] {
  const custom = (menu ?? [])
    .map((m) => m.choice)
    .filter((c): c is CustomMealKey => isCustomMealKey(c));
  return [...MEAL_ORDER, ...custom];
}

/** The visible label for any slot: the couple's own text, else the localised
 *  default. A custom slot has no default, so its label is all there is and an
 *  unlabelled one is skipped by the callers that build lists. */
function slotLabel(
  menu: MealMenu | null | undefined,
  choice: MealSlotKey,
  t: (key: string) => string,
): string {
  const own = menu?.find((m) => m.choice === choice)?.label?.trim();
  if (own) return own;
  return isCustomMealKey(choice) ? "" : t(`guests.meal_${choice}`);
}

// Guest-list sort axes. "default" preserves the server/household order (the
// historic behavior); the rest are explicit user picks from the sort control.
type SortKey = "default" | "name" | "added" | "rsvp" | "group" | "certainty";
// One glyph per axis so the toolbar's sort control can collapse to an icon on
// phones (ViewSelect's `compact` mode) and still say what "sorted by" means.
const SORT_ICON: Record<SortKey, ReactNode> = {
  default: <ArrowUpDown size={14} aria-hidden />,
  name: <ArrowDownAZ size={14} aria-hidden />,
  added: <Clock size={14} aria-hidden />,
  rsvp: <CheckCircle2 size={14} aria-hidden />,
  group: <UsersRound size={14} aria-hidden />,
  certainty: <Gauge size={14} aria-hidden />,
};
// RSVP sort surfaces the actionable states first (pending, maybe) ahead of the
// settled ones (yes, no) so "who do I still need to chase" floats to the top.
const RSVP_SORT_ORDER: Record<RsvpStatus, number> = { pending: 0, maybe: 1, yes: 2, no: 3 };
// Certainty sort surfaces the shakiest guests first (the opposite direction
// from CERTAINTY_LEVEL's 4-to-1 dot count) — those are the cut candidates, so
// they're what a couple sorting this column actually wants to see on top.
const CERTAINTY_SORT_ORDER: Record<GuestCertainty, number> = {
  unlikely: 0,
  unsure: 1,
  likely: 2,
  definite: 3,
};
function sortGuests(list: Guest[], sort: SortKey): Guest[] {
  if (sort === "default") return list;
  const arr = [...list];
  if (sort === "name") arr.sort((a, b) => a.full_name.localeCompare(b.full_name));
  else if (sort === "added") arr.sort((a, b) => b.id - a.id);
  else if (sort === "rsvp")
    arr.sort(
      (a, b) =>
        RSVP_SORT_ORDER[a.rsvp_status] - RSVP_SORT_ORDER[b.rsvp_status] ||
        a.full_name.localeCompare(b.full_name),
    );
  else if (sort === "certainty")
    arr.sort(
      (a, b) =>
        CERTAINTY_SORT_ORDER[a.certainty] - CERTAINTY_SORT_ORDER[b.certainty] ||
        a.full_name.localeCompare(b.full_name),
    );
  else
    arr.sort(
      (a, b) =>
        GROUPS.indexOf(a.group_tag) - GROUPS.indexOf(b.group_tag) ||
        a.full_name.localeCompare(b.full_name),
    );
  return keepPlusOnesWithHost(arr);
}

/** A +1 rides directly under their host whatever the sort, so "Anna" and
 *  "Anna's +1" stay one pair instead of landing at opposite ends of an A-Z
 *  list. The host's position decides; a +1 whose host is filtered out keeps
 *  its own sorted place. */
function keepPlusOnesWithHost(list: Guest[]): Guest[] {
  const present = new Set(list.map((g) => g.id));
  const byHost = new Map<number, Guest[]>();
  for (const g of list) {
    if (g.plus_one_of != null && present.has(g.plus_one_of)) {
      const arr = byHost.get(g.plus_one_of) ?? [];
      arr.push(g);
      byHost.set(g.plus_one_of, arr);
    }
  }
  if (byHost.size === 0) return list;
  const out: Guest[] = [];
  for (const g of list) {
    if (g.plus_one_of != null && present.has(g.plus_one_of)) continue;
    out.push(g);
    for (const p of byHost.get(g.id) ?? []) out.push(p);
  }
  return out;
}
/** Default (unsorted) table order: a child or baby rides directly after the
 *  last adult of their own household instead of wherever they were created.
 *  Kids are usually added after their parents, so the natural order parked
 *  them at the bottom of the list. A kid whose household has no adult on
 *  screen keeps its natural place, so a filter never makes one vanish. */
function keepKidsWithFamily(list: Guest[]): Guest[] {
  const isKid = (g: Guest) => g.kind === "child" || g.kind === "baby";
  const adultsInHousehold = new Set<number>();
  for (const g of list) {
    if (!isKid(g) && g.household_id != null) adultsInHousehold.add(g.household_id);
  }
  const kidsByHousehold = new Map<number, Guest[]>();
  for (const g of list) {
    if (isKid(g) && g.household_id != null && adultsInHousehold.has(g.household_id)) {
      const arr = kidsByHousehold.get(g.household_id) ?? [];
      arr.push(g);
      kidsByHousehold.set(g.household_id, arr);
    }
  }
  // The last adult of each household is where its kids are inserted.
  const lastAdultIndex = new Map<number, number>();
  list.forEach((g, i) => {
    if (!isKid(g) && g.household_id != null) lastAdultIndex.set(g.household_id, i);
  });
  const out: Guest[] = [];
  list.forEach((g, i) => {
    if (isKid(g) && g.household_id != null && adultsInHousehold.has(g.household_id)) return;
    out.push(g);
    if (g.household_id != null && lastAdultIndex.get(g.household_id) === i) {
      for (const kid of kidsByHousehold.get(g.household_id) ?? []) out.push(kid);
    }
  });
  return out;
}

/** Households are listed A–Z by default. The manual drag order (stored in
 *  `households.sort_order`) is switched off while this is false, because a
 *  drag would otherwise change a stored order that the screen no longer shows. */
const MANUAL_HOUSEHOLD_ORDER = false;

function byHouseholdLabel(a: Household, b: Household): number {
  return a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" });
}

function sortHouseholds(list: Household[], sort: SortKey): Household[] {
  if (sort === "name" || sort === "default") return [...list].sort(byHouseholdLabel);
  if (sort === "added") return [...list].sort((a, b) => b.id - a.id);
  if (sort === "group")
    return [...list].sort((a, b) => GROUPS.indexOf(a.group_tag) - GROUPS.indexOf(b.group_tag));
  // "rsvp" and "certainty" are guest-level axes that don't map cleanly onto a
  // whole household, so they keep the A–Z order too.
  return [...list].sort(byHouseholdLabel);
}

// Collapsed icon-tool group (Sablon / CSV / Étkezés / Meghívók). Each segment
// shows only its icon until hovered, when its label slides open (max-width +
// opacity) and the native `title` tooltip appears. Below sm: each segment is
// a 44px square (icon + aria-label), since there is no hover to reveal the
// label on a phone. Literal class strings so Tailwind's JIT picks them up.
const GUEST_TOOL_BTN =
  "group flex min-h-tap min-w-tap items-center justify-center px-3 py-2 text-sm sm:min-h-0 sm:min-w-0 font-medium text-ink-700 transition-colors hover:bg-ink-700/5 disabled:cursor-not-allowed disabled:opacity-40 dark:text-paper-100 dark:hover:bg-paper-100/10";
const GUEST_TOOL_LABEL =
  "max-w-0 overflow-hidden whitespace-nowrap opacity-0 transition-all duration-200 group-hover:ml-1.5 group-hover:max-w-[14rem] group-hover:opacity-100";
// Meal segment keeps a distinct warm caramel/espresso fill (coffee palette),
// with its own hover shade so it doesn't collide with the default segment's
// hover overlay.
const GUEST_TOOL_BTN_MEAL =
  "group flex min-h-tap min-w-tap items-center justify-center px-3 py-2 text-sm sm:min-h-0 sm:min-w-0 font-medium text-umber-900 transition-colors bg-umber-300 hover:bg-umber-400 disabled:cursor-not-allowed disabled:opacity-40 dark:text-paper-50 dark:bg-umber-600 dark:hover:bg-umber-500";

interface DrawerInit {
  guest: Guest | null;
  /** When opening "add another to existing household", we pre-select it. */
  defaultHouseholdId: number | null;
  /** The side/group filter active when "Add guest" was pressed. One tag is
   *  pre-picked; several narrow the picker to just those (with a way out). */
  filterGroups?: GuestGroupTag[];
}

export default function GuestsPage() {
  const { t, locale } = useT();
  useDocumentMeta("seo.guests_title", "seo.guests_description");
  const confirm = useConfirm();
  const toast = useToast();
  // ── Stackable guest filters (all URL-backed) ─────────────────────────
  // Every filter axis lives in the query string so a filtered view is
  // bookmarkable and shareable. `rsvp` and `group` are comma-separated
  // multi-selects; `invited`/`accom` are flags; `q` mirrors the search box;
  // `household=closed` is the grouped-household browse lens; `sort` orders the
  // list. Nothing is mutually exclusive any more; every axis stacks (AND).
  // Dashboard links still arrive as a single `?rsvp=yes` and parse cleanly as
  // a one-element set.
  const [params, setParams] = useSearchParams();
  const rsvpSet = useMemo(() => {
    const valid: readonly string[] = ["pending", "yes", "no", "maybe"];
    const raw = params.get("rsvp");
    return new Set((raw ? raw.split(",") : []).filter((v): v is RsvpStatus => valid.includes(v)));
  }, [params]);
  // How sure the couple is about each guest (`?certainty=unsure,likely`). Same
  // comma-set shape as `rsvp`, so several answers stack as OR within the axis.
  const certaintySet = useMemo(() => {
    const valid: readonly string[] = ["definite", "likely", "unsure", "unlikely"];
    const raw = params.get("certainty");
    return new Set(
      (raw ? raw.split(",") : []).filter((v): v is GuestCertainty => valid.includes(v)),
    );
  }, [params]);
  const groupSet = useMemo(() => {
    const valid: readonly string[] = GROUPS;
    const raw = params.get("group");
    return new Set(
      (raw ? raw.split(",") : []).filter((v): v is GuestGroupTag => valid.includes(v)),
    );
  }, [params]);
  const invitedFilter = params.get("invited") === "1";
  const kidsFilter = params.get("kids") === "1";
  const invitesRef = useRef<HTMLDivElement>(null);
  const accommodationFilter = params.get("accom") === "1";
  const householdFilter = params.get("household") === "closed";
  // Spreadsheet-style flat table lens. Orthogonal to the filter axes (they all
  // still apply); it only swaps the presentation from cards to one big table
  // with inline dropdown editing.
  const tableView = params.get("view") === "table";
  const sortKey: SortKey = ((): SortKey => {
    const v = params.get("sort");
    return v === "name" || v === "added" || v === "rsvp" || v === "group" || v === "certainty"
      ? v
      : "default";
  })();
  // Anchor for the "households" header stat — clicking it clears any filter and
  // smooth-scrolls down to the household list.
  const listRef = useRef<HTMLDivElement>(null);
  const [couple, setCouple] = useState<Couple | null>(null);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [households, setHouseholds] = useState<Household[]>([]);
  // Which household cards are collapsed, lifted out of `HouseholdCard` itself
  // (it used to own this as private per-card state) so a page-level "collapse
  // all" control can act on every visible card at once. Same localStorage key
  // as before, so an existing per-browser preference survives the refactor.
  const [collapsedHouseholds, setCollapsedHouseholds] = useState<Set<number>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = window.localStorage.getItem("weddly.guests.collapsed_households");
      const ids = raw ? (JSON.parse(raw) as unknown) : [];
      return new Set(Array.isArray(ids) ? (ids as number[]) : []);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(
        "weddly.guests.collapsed_households",
        JSON.stringify([...collapsedHouseholds]),
      );
    } catch {}
  }, [collapsedHouseholds]);
  function toggleHouseholdCollapsed(id: number) {
    setCollapsedHouseholds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function setHouseholdsCollapsed(ids: number[], collapsed: boolean) {
    setCollapsedHouseholds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (collapsed) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  // Drag-to-reorder state for the default household list. `armedId` gates
  // native draggability to a press on the grip handle (so the inline rename
  // input and action buttons stay interactive); `dragId`/`dragOverId` drive
  // the lifted-card + drop-target affordances.
  const [armedId, setArmedId] = useState<number | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [dragOverId, setDragOverId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<DrawerInit | null>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [mealsOpen, setMealsOpen] = useState(false);
  const [checkinExpanded, setCheckinExpanded] = useState(false);
  const [orphanFixing, setOrphanFixing] = useState(false);
  const [copyFallback, setCopyFallback] = useState<string | null>(null);
  // ── Search state ────────────────────────────────────────────────────
  // `query` is the raw text in the input; `debouncedQuery` is what we
  // actually search on (200ms after the user stops typing).
  const [query, setQuery] = useState(() => params.get("q") ?? "");
  const [debouncedQuery, setDebouncedQuery] = useState(() => (params.get("q") ?? "").trim());
  // Results are STAMPED with the query they answer. A bare `Guest[]` couldn't
  // say which search it belonged to, and the separate `searching` boolean it
  // used to pair with was set inside the fetch effect — one commit LATER than
  // the render where `debouncedQuery` changed. In that one render the page had
  // a live query, no results yet, and searching still false, so it painted
  // "0 results" for a frame. Usually invisible; right after a filter clear
  // (which also refetches guests + households) the main thread is busy enough
  // for that frame to sit on screen and read as "no such guest". Stamping lets
  // `searching` be DERIVED, so there is no window where the two disagree.
  const [searchResults, setSearchResults] = useState<{ q: string; guests: Guest[] } | null>(null);
  /** Apply an optimistic edit to the search results without disturbing the
   *  query stamp — the results still answer the same search, they just carry
   *  the newer row. No-op when nothing has been searched. */
  const patchSearchResults = useCallback((fn: (list: Guest[]) => Guest[]) => {
    setSearchResults((prev) => (prev ? { q: prev.q, guests: fn(prev.guests) } : prev));
  }, []);
  // ── Virtualization knob ─────────────────────────────────────────────
  // Long lists (>100 guests) render the first chunk synchronously and
  // reveal the rest after the first idle frame so the initial paint isn't
  // dominated by household-card layout. No external library — just a
  // setTimeout + flag.
  const [virtualReveal, setVirtualReveal] = useState(false);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Debounce the query → debouncedQuery transition.
  useEffect(() => {
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => setDebouncedQuery(query.trim()), 200);
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current);
    };
  }, [query]);

  // Mirror the debounced query into the URL (`?q=`) so a search is
  // bookmarkable and shareable. Intentionally keyed on `debouncedQuery` only:
  // depending on `params` would loop. That makes the captured `params` stale by
  // construction, so the write goes through the updater form — it reads the
  // params as they are at commit time, and a filter the user removed 150ms ago
  // stays removed instead of riding back in on the search.
  useEffect(() => {
    setParams(
      (prev) => {
        const cur = prev.get("q") ?? "";
        if (cur === debouncedQuery) return prev;
        const next = new URLSearchParams(prev);
        if (debouncedQuery) next.set("q", debouncedQuery);
        else next.delete("q");
        return next;
      },
      { replace: true },
    );
  }, [debouncedQuery]);

  // Fire the server-side search whenever the debounced query changes.
  // Empty query → clear results and fall back to the grouped household view.
  useEffect(() => {
    if (!debouncedQuery) {
      setSearchResults(null);
      return;
    }
    const q = debouncedQuery;
    let cancelled = false;
    guestApi
      .search({ q, limit: 200 })
      .then((r) => {
        if (cancelled) return;
        setSearchResults({ q, guests: r.guests });
      })
      .catch(() => {
        if (cancelled) return;
        // A failed search must not read as "this guest doesn't exist". The list
        // still empties (there is nothing truthful to show), but the toast says
        // why, so a network blip is never mistaken for a missing guest.
        setSearchResults({ q, guests: [] });
        toast.error(t("common.error_generic"));
      });
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery]);

  // Once the page has painted with the initial 100 guests, reveal the rest
  // on the next macrotask. We re-arm whenever the household count crosses
  // the threshold so an import that doubles the list re-stages the reveal.
  useEffect(() => {
    if (households.length > 100) {
      setVirtualReveal(false);
      const handle = setTimeout(() => setVirtualReveal(true), 0);
      return () => clearTimeout(handle);
    }
    setVirtualReveal(true);
    return undefined;
  }, [households.length]);

  // Bumped after the guest list writes or reloads, so the invites center above
  // it re-reads the same rows: the two show one invite state and must not
  // drift until a page reload. The center's own changes come back through
  // `fromInvites`, which skips the bump so they don't echo.
  const [inviteSync, setInviteSync] = useState(0);
  const loadedOnceRef = useRef(false);
  async function refresh({ fromInvites = false }: { fromInvites?: boolean } = {}) {
    try {
      const [c, g, h] = await Promise.all([
        coupleApi.current(),
        guestApi.list(),
        householdApi.list(),
      ]);
      setCouple(c.couple);
      setGuests(g.guests);
      setHouseholds(h.households);
      if (loadedOnceRef.current && !fromInvites) setInviteSync((n) => n + 1);
      loadedOnceRef.current = true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function onDeleteGuest(id: number): Promise<boolean> {
    const ok = await confirm({
      title: t("guests.confirm_delete"),
      body: t("common.confirm_delete_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return false;
    await guestApi.remove(id);
    refresh();
    return true;
  }

  async function onDeleteHousehold(hh: Household) {
    if (hh.member_ids.length > 0) {
      toast.error(t("guests.household_remove_confirm_body"));
      return;
    }
    const ok = await confirm({
      title: t("guests.household_remove_confirm_title"),
      body: t("guests.household_remove_confirm_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    await householdApi.remove(hh.id);
    refresh();
  }

  // Drag-to-reorder: move `fromId` to sit where `toId` currently is, within
  // the visible (host-excluded) default list. Optimistically reshuffle local
  // state — host households stay pinned on top since the server orders them
  // first — then persist and reconcile against the canonical response.
  async function onReorderHouseholds(fromId: number, toId: number) {
    if (fromId === toId) return;
    const vis = sortedListableHouseholds;
    const from = vis.findIndex((h) => h.id === fromId);
    const to = vis.findIndex((h) => h.id === toId);
    if (from < 0 || to < 0) return;
    const next = [...vis];
    const [moved] = next.splice(from, 1);
    if (!moved) return;
    next.splice(to, 0, moved);
    const coupleHH = households.filter((h) => h.is_couple_household);
    setHouseholds([...coupleHH, ...next]);
    try {
      const r = await householdApi.reorder(next.map((h) => h.id));
      setHouseholds(r.households);
    } catch {
      toast.error(t("guests.reorder_failed"));
      refresh();
    }
  }

  // Mass invite send breakdown, computed from the loaded data so the confirm
  // dialog shows exactly who gets a letter before anything goes out. The
  // backend re-derives and re-checks `invited_at`, so this is a preview, not
  // the source of truth. Three buckets:
  //   • eligible        — has a contact email AND not yet invited → will send
  //   • alreadyInvited  — invited_at set → skipped (no double send)
  //   • noEmail         — no member has an email → can't send, surfaced so the
  //                       couple can add an address (no silent 0x)
  // Suppliers and the hosts' own household are never invitees.
  const inviteBreakdown = useMemo(() => {
    const membersByHh = new Map<number, Guest[]>();
    for (const g of guests) {
      if (g.household_id == null) continue;
      const arr = membersByHh.get(g.household_id);
      if (arr) arr.push(g);
      else membersByHh.set(g.household_id, [g]);
    }
    const eligible: Household[] = [];
    const eligibleContacts: Guest[] = [];
    const alreadyInvited: Household[] = [];
    const noEmail: Household[] = [];
    for (const hh of households) {
      if (hh.is_supplier_household || hh.is_couple_household) continue;
      const contact = (membersByHh.get(hh.id) ?? [])
        .filter((m) => !m.is_supplier && m.email && m.email.trim().length > 0)
        .sort((a, b) => a.id - b.id)[0];
      if (!contact) noEmail.push(hh);
      else if (hh.invited_at != null) alreadyInvited.push(hh);
      else {
        eligible.push(hh);
        eligibleContacts.push(contact);
      }
    }
    return { eligible, eligibleContacts, alreadyInvited, noEmail };
  }, [households, guests]);

  async function onRenameHousehold(id: number, label: string) {
    const trimmed = label.trim();
    if (!trimmed) return;
    try {
      await householdApi.update(id, { label: trimmed });
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  async function onChangeHouseholdGroup(id: number, groupTag: GuestGroupTag) {
    try {
      await householdApi.update(id, { group_tag: groupTag });
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  async function onToggleHouseholdAccommodation(id: number, next: boolean) {
    try {
      await householdApi.update(id, { rsvp_offers_accommodation: next });
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Bulk meal-collection switcher used by the meals dialog. Fans out one
   *  PATCH per household so per-field audit-log entries stay clean. The
   *  accommodation flag intentionally has no bulk variant — couples opt in
   *  per-household via the Bed icon on each card (or at +guest creation
   *  time on the AddGuestDrawer), so the meals dialog stays focused on the
   *  meal-collection question. */
  async function onBulkRsvpToggle(field: "rsvp_collects_meal", next: boolean) {
    try {
      await Promise.all(households.map((h) => householdApi.update(h.id, { [field]: next })));
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Inline cell edit from the table view (group / RSVP / meal / dietary /
   *  accommodation). Optimistic: the row updates instantly, the PATCH ships
   *  the full guest (the backend revalidates the whole row), and a failure
   *  rolls back to the pre-edit snapshot. */
  async function onInlineUpdateGuest(g: Guest, patch: Partial<Guest>) {
    const prevGuests = guests;
    const prevSearch = searchResults;
    const apply = (list: Guest[]) =>
      list.map((row) => (row.id === g.id ? { ...row, ...patch } : row));
    setGuests(apply);
    patchSearchResults(apply);
    try {
      const r = await guestApi.update(g.id, { ...g, ...patch });
      const reconcile = (list: Guest[]) => list.map((row) => (row.id === g.id ? r.guest : row));
      setGuests(reconcile);
      patchSearchResults(reconcile);
    } catch (e) {
      setGuests(prevGuests);
      setSearchResults(prevSearch);
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Group edit from the table view. The household is the source of truth for
   *  group_tag (the backend overrides per-guest values with the household's
   *  tag on every PATCH), so a housed guest's change goes through the
   *  household (propagating to every member) and only orphans get a direct
   *  guest-level update. Optimistic on both stores, rolled back on failure. */
  async function onTableChangeGroup(g: Guest, tag: GuestGroupTag) {
    if (g.household_id == null) {
      await onInlineUpdateGuest(g, { group_tag: tag });
      return;
    }
    const hhId = g.household_id;
    const prevGuests = guests;
    const prevHouseholds = households;
    const prevSearch = searchResults;
    // Partner-role rows keep their fixed her_family / his_family tags; mirror
    // the backend's exemption so the optimistic state matches the reconcile.
    const applyGuests = (list: Guest[]) =>
      list.map((row) =>
        row.household_id === hhId && row.partner_role === null ? { ...row, group_tag: tag } : row,
      );
    setGuests(applyGuests);
    patchSearchResults(applyGuests);
    setHouseholds((list) => list.map((hh) => (hh.id === hhId ? { ...hh, group_tag: tag } : hh)));
    try {
      await householdApi.update(hhId, { group_tag: tag });
    } catch (e) {
      setGuests(prevGuests);
      setHouseholds(prevHouseholds);
      setSearchResults(prevSearch);
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Certainty edit from the table view. Certainty is household-canonical (the
   *  backend spreads a change to every member, see db.ts), so the optimistic
   *  state flips the whole household at once rather than one row and letting
   *  its siblings jump on the next refresh. */
  async function onTableChangeCertainty(g: Guest, certainty: GuestCertainty) {
    const prevGuests = guests;
    const prevSearch = searchResults;
    const hhId = g.household_id;
    const apply = (list: Guest[]) =>
      list.map((row) =>
        row.id === g.id || (hhId != null && row.household_id === hhId)
          ? { ...row, certainty }
          : row,
      );
    setGuests(apply);
    patchSearchResults(apply);
    try {
      await guestApi.update(g.id, { certainty });
    } catch (e) {
      setGuests(prevGuests);
      setSearchResults(prevSearch);
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Household edit from the table view (pick an existing household or type a
   *  new one). Reassigning ripples into both households' member lists and the
   *  guest's household-canonical group_tag, so we optimistically move the row
   *  for instant feedback, ship the PATCH, then refresh() to reconcile the
   *  aggregates. `new_household_label` needs an explicit `household_id: null`
   *  (backend contract on PATCH). */
  async function onInlineChangeHousehold(
    g: Guest,
    target: { household_id: number } | { new_household_label: string },
  ) {
    if ("household_id" in target) {
      const hid = target.household_id;
      const apply = (list: Guest[]) =>
        list.map((row) => (row.id === g.id ? { ...row, household_id: hid } : row));
      setGuests(apply);
      patchSearchResults(apply);
    }
    try {
      const body: GuestUpsert =
        "household_id" in target
          ? { ...g, household_id: target.household_id }
          : { ...g, household_id: null, new_household_label: target.new_household_label };
      await guestApi.update(g.id, body);
      await refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
      await refresh();
    }
  }

  /** Inline create from the always-empty bottom row. Returns success so the row
   *  knows to clear + refocus. A full refresh() picks up the new guest plus any
   *  household the backend minted (auto household-of-one or `new_household_label`). */
  async function onCreateGuestInline(body: GuestUpsert): Promise<boolean> {
    try {
      await guestApi.create(body);
      await refresh();
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
      return false;
    }
  }

  async function onToggleGuestInvited(g: Guest) {
    // Binary toggle — the online/physical/opened channel detail lives on the
    // dedicated Invites pipeline (/app/invites); this quick-glance chip only
    // answers "did we invite this guest at all". Un-inviting always clears
    // invitation_delivered_at too, mirroring the backend's own "you can't
    // deliver to someone you haven't invited" rule; marking invited never
    // touches it, since a delivered stamp can't exist without invited_at
    // already being set.
    const nextInvited = g.invited_at == null;
    const targetInvitedAt = nextInvited ? Date.now() : null;
    // When g is a host (not itself a +1), its materialized +1s inherit the same
    // invite state — mirrors the backend cascade so the row updates instantly.
    const isHost = !g.is_plus_one;
    const affects = (row: Guest) => row.id === g.id || (isHost && row.plus_one_of === g.id);
    // Snapshot the affected rows' original state for rollback — each +1 may have
    // differed from the host before this toggle.
    const originals = new Map<number, Pick<Guest, "invited_at" | "invitation_delivered_at">>();
    for (const row of guests) {
      if (affects(row)) {
        originals.set(row.id, {
          invited_at: row.invited_at,
          invitation_delivered_at: row.invitation_delivered_at,
        });
      }
    }
    const optimistic = (list: Guest[]) =>
      list.map((row) =>
        affects(row)
          ? {
              ...row,
              invited_at: targetInvitedAt,
              invitation_delivered_at: nextInvited ? row.invitation_delivered_at : null,
            }
          : row,
      );
    setGuests((prev) => optimistic(prev));
    patchSearchResults(optimistic);
    try {
      // Omitting `delivered` leaves invitation_delivered_at / invited_physical_at
      // alone when marking invited; the backend clears them itself when invited
      // goes false, so there's nothing else to send. PATCH revalidates the row
      // and cascades the same flag onto this guest's +1s.
      await guestApi.update(g.id, { ...g, invited: nextInvited });
      setInviteSync((n) => n + 1);
    } catch (e) {
      // Roll back host + +1s on failure so the UI doesn't lie.
      const rollback = (list: Guest[]) =>
        list.map((row) => {
          const orig = originals.get(row.id);
          return orig ? { ...row, ...orig } : row;
        });
      setGuests((prev) => rollback(prev));
      patchSearchResults(rollback);
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /**
   * Per-row "Print place card" action — pulls a one-guest place-cards PDF
   * via `fetchPdfBlob` (which threads our Bearer auth) and triggers a
   * disk save through a transient anchor. Doing it as a blob keeps us off
   * the new-tab path, which strips Authorization headers on the GET.
   */
  async function onPrintPlaceCard(guest: Guest) {
    // Surface the click immediately — the network round-trip can be ~1s.
    toast.success(t("guests.print_place_card_started"));
    try {
      const raw = await fetchPdfBlob(placeCardsUrl({ guestIds: [guest.id] }));
      const typed =
        raw.type === "application/pdf" ? raw : raw.slice(0, raw.size, "application/pdf");
      const url = URL.createObjectURL(typed);
      const a = document.createElement("a");
      a.href = url;
      a.download = `weddly-place-card-${guest.id}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  async function copyShare(slug: string | null, code: string) {
    if (!slug) return;
    const url = `${window.location.origin}/rsvp?couple=${slug}&code=${code}`;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no_clipboard");
      await navigator.clipboard.writeText(url);
      toast.success(t("guests.household_share_copied"));
    } catch {
      // Some browsers (especially in iframes / insecure contexts) refuse
      // clipboard writes — surface the URL so the user can copy by hand.
      setCopyFallback(url);
    }
  }

  async function onImport(file: File) {
    setImporting(true);
    try {
      const text = await file.text();
      const r = await guestApi.importCsv(text);
      const errors = Array.isArray(r.errors) ? r.errors : [];
      if (errors.length > 0) {
        // Surface per-row errors in a modal so users can fix and re-import.
        setImportResult({ created_count: r.created_count, errors });
      } else {
        toast.success(t("guests.import_done", { count: r.created_count }));
      }
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setImporting(false);
    }
  }

  async function onAssignOrphans(orphans: Guest[]) {
    if (orphans.length === 0) return;
    setOrphanFixing(true);
    try {
      // Create one household per orphan (label = guest name) and parent the
      // guest into it. Done sequentially so a single mid-loop failure leaves
      // the rest intact and surfaces a clean error.
      for (const g of orphans) {
        const r = await householdApi.create({ label: familyHouseholdLabel(g.full_name, locale) });
        await guestApi.update(g.id, { household_id: r.household.id });
      }
      // Re-uses the import_done copy ("Imported N guests" / "Importálva: N
      // vendég") because the action surfaces the same outcome — N guests
      // are now placed and ready for check-in. Worth a dedicated key once
      // the orphan flow gets its own UX.
      toast.success(t("guests.import_done", { count: orphans.length }));
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setOrphanFixing(false);
    }
  }

  const guestsByHousehold = useMemo(() => {
    const m = new Map<number, Guest[]>();
    for (const g of guests) {
      if (g.household_id == null) continue;
      const arr = m.get(g.household_id) ?? [];
      arr.push(g);
      m.set(g.household_id, arr);
    }
    return m;
  }, [guests]);

  // Guests and households excluding the couple themselves — the bride/groom
  // are tracked in the DB for headcount and seating, but don't belong in the
  // guest management list (they're hosts, not invitees).
  const listableGuests = useMemo(() => guests.filter((g) => !g.partner_role), [guests]);
  const listableHouseholds = useMemo(
    () => households.filter((hh) => !hh.is_couple_household),
    [households],
  );
  // "No guests yet" has to be judged on the LISTABLE rows. Every couple has
  // their own two partner rows (and the couple household) from onboarding, so
  // testing `guests.length` never saw an empty list: the empty card was
  // skipped and a new couple landed on a bare toolbar over a lone "0".
  const listEmpty = !loading && listableGuests.length === 0 && listableHouseholds.length === 0;

  // The first-run flow's meals answer. It is asked before any household
  // exists, so it cannot be written yet: it waits here (and in localStorage,
  // so a reload between the two questions keeps it) until the first guests
  // land, then flags every household and opens Meals so the menu gets set.
  const [mealIntent, setMealIntent] = useState<MealIntent | null>(() => {
    try {
      const v = localStorage.getItem(MEAL_INTENT_KEY);
      return v === "yes" || v === "no" ? v : null;
    } catch {
      return null;
    }
  });
  function chooseMealIntent(next: MealIntent) {
    setMealIntent(next);
    try {
      localStorage.setItem(MEAL_INTENT_KEY, next);
    } catch {}
  }
  const applyingMealIntent = useRef(false);
  useEffect(() => {
    if (loading || listEmpty || mealIntent === null || applyingMealIntent.current) return;
    applyingMealIntent.current = true;
    const intent = mealIntent;
    setMealIntent(null);
    try {
      localStorage.removeItem(MEAL_INTENT_KEY);
    } catch {}
    if (intent !== "yes" || listableHouseholds.length === 0) return;
    void onBulkRsvpToggle("rsvp_collects_meal", true).then(() => setMealsOpen(true));
  }, [loading, listEmpty, mealIntent, listableHouseholds.length]);

  const orphanGuests = useMemo(
    () => listableGuests.filter((g) => g.household_id == null),
    [listableGuests],
  );

  // How many (listable) guests sit in each side/group tag, regardless of
  // household size — feeds the count badge on every "side & group" filter
  // chip so a couple can see e.g. "His family (12)" before opening it.
  const guestCountByGroup = useMemo(() => {
    const counts = new Map<GuestGroupTag, number>();
    for (const g of listableGuests) counts.set(g.group_tag, (counts.get(g.group_tag) ?? 0) + 1);
    return counts;
  }, [listableGuests]);
  const guestCountByRsvp = useMemo(() => {
    const counts = new Map<RsvpStatus, number>();
    for (const g of listableGuests) counts.set(g.rsvp_status, (counts.get(g.rsvp_status) ?? 0) + 1);
    return counts;
  }, [listableGuests]);
  const guestCountByCertainty = useMemo(() => {
    const counts = new Map<GuestCertainty, number>();
    for (const g of listableGuests) counts.set(g.certainty, (counts.get(g.certainty) ?? 0) + 1);
    return counts;
  }, [listableGuests]);
  const guestCountInvited = useMemo(
    () => listableGuests.filter((g) => g.invited_at != null).length,
    [listableGuests],
  );

  // Closed households = multi-member households (explicitly grouped units).
  // Declared up here because the flat-list predicate below needs the id set:
  // "group households" has to narrow the table and the search results too, not
  // just swap the card view.
  const closedHouseholds = useMemo(
    () => listableHouseholds.filter((hh) => hh.member_ids.length > 1),
    [listableHouseholds],
  );
  const closedHouseholdIds = useMemo(
    () => new Set(closedHouseholds.map((hh) => hh.id)),
    [closedHouseholds],
  );

  // The three GUEST-level predicate axes (as opposed to `groupSet` and
  // `householdFilter`, which are household-shaped). Factored out so the flat
  // list and the grouped-household view test the exact same thing: a guest
  // that would appear in the flat list is the same guest that makes a
  // household "match" in the grouped view below.
  const matchesGuestPredicates = useCallback(
    (g: Guest) => {
      if (rsvpSet.size > 0 && !rsvpSet.has(g.rsvp_status)) return false;
      if (certaintySet.size > 0 && !certaintySet.has(g.certainty)) return false;
      if (invitedFilter && g.invited_at == null) return false;
      if (kidsFilter && g.kind === "adult") return false;
      if (accommodationFilter && !g.accommodation_needed) return false;
      return true;
    },
    [rsvpSet, certaintySet, invitedFilter, kidsFilter, accommodationFilter],
  );
  const predicateActive =
    rsvpSet.size > 0 || certaintySet.size > 0 || invitedFilter || kidsFilter || accommodationFilter;

  // Results for the query currently in the box, or null while the answer is
  // still in flight. Both `searching` and the flat list read this one value, so
  // "we have a query but no answer yet" can never render as "no matches".
  const freshResults = searchResults?.q === debouncedQuery ? searchResults.guests : null;
  const searching = !!debouncedQuery && freshResults === null;

  // Flat filtered list: every active guest-level predicate ANDed together,
  // over either the server search results (while searching) or the full guest
  // list, then sorted. Powers the flat view whenever any filter or the search
  // box is active.
  const filteredFlatGuests = useMemo(() => {
    const base = debouncedQuery ? (freshResults ?? []) : listableGuests;
    const out = base.filter((g) => {
      if (g.partner_role) return false;
      if (!matchesGuestPredicates(g)) return false;
      if (groupSet.size > 0 && !groupSet.has(g.group_tag)) return false;
      // "Group households" is a real predicate, not only a card-view lens. The
      // table branch renders this list and is checked BEFORE the grouped view,
      // so without this the chip sat there pressed and changed nothing —
      // single-person households included. Same for a search: the chip has to
      // keep narrowing once the flat list takes over.
      if (householdFilter && (g.household_id == null || !closedHouseholdIds.has(g.household_id))) {
        return false;
      }
      return true;
    });
    return sortKey === "default" ? keepKidsWithFamily(out) : sortGuests(out, sortKey);
  }, [
    debouncedQuery,
    freshResults,
    listableGuests,
    matchesGuestPredicates,
    groupSet,
    householdFilter,
    closedHouseholdIds,
    sortKey,
  ]);
  const activeGroupTags = useMemo(() => {
    const present = new Set(closedHouseholds.map((hh) => hh.group_tag));
    return GROUPS.filter((g) => present.has(g));
  }, [closedHouseholds]);
  // Households shown in the grouped browse lens, narrowed by the (multi)
  // side/group selection AND, since a guest-level filter (RSVP / invited /
  // accommodation) no longer bounces the page out to the flat list, by
  // whether the household has at least one member who'd pass those filters —
  // the same guest that would have shown up in the flat list. The household
  // itself still renders in full (see `HouseholdCard`'s `highlightGuest`
  // prop): the point of this view is the family unit, so a "who's still
  // pending" filter should point at the household without hiding the rest of
  // it.
  const filteredClosedHouseholds = useMemo(() => {
    let list = closedHouseholds;
    if (groupSet.size > 0) list = list.filter((hh) => groupSet.has(hh.group_tag));
    if (predicateActive) {
      list = list.filter((hh) =>
        (guestsByHousehold.get(hh.id) ?? []).some((g) => matchesGuestPredicates(g)),
      );
    }
    return list;
  }, [closedHouseholds, groupSet, predicateActive, guestsByHousehold, matchesGuestPredicates]);
  // Default (unfiltered) household list, honoring the sort control.
  const sortedListableHouseholds = useMemo(
    () => sortHouseholds(listableHouseholds, sortKey),
    [listableHouseholds, sortKey],
  );

  // ── Filter writers ───────────────────────────────────────────────────
  // All mutate the URL (replace, no history spam). Toggles add/remove a value
  // from its axis; filters stack rather than replacing one another.
  // Always mutate the CURRENT params, never the render's captured copy. Two
  // writers race here in normal use — a filter toggle and the `?q=` mirror
  // effect below — and building both from a stale snapshot means whichever
  // lands second resurrects what the first removed. That was the "cleared a
  // filter, typed a search, got 0 hits" report: the mirror wrote the search
  // back on top of the filter the user had just removed, and the search results
  // were then narrowed to a group they weren't in.
  function patchParams(mut: (p: URLSearchParams) => void) {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        mut(next);
        return next;
      },
      { replace: true },
    );
  }
  function toggleSetParam(key: "rsvp" | "group" | "certainty", value: string) {
    patchParams((p) => {
      const cur = new Set((p.get(key) ?? "").split(",").filter(Boolean));
      if (cur.has(value)) cur.delete(value);
      else cur.add(value);
      if (cur.size > 0) p.set(key, [...cur].join(","));
      else p.delete(key);
    });
  }
  const toggleRsvp = (s: RsvpStatus) => toggleSetParam("rsvp", s);
  const toggleGroup = (g: GuestGroupTag) => toggleSetParam("group", g);
  const toggleCertainty = (c: GuestCertainty) => toggleSetParam("certainty", c);
  // The invitations center (formerly /app/invites) lives under this exact
  // lens: grouped households, invited only. Every "send invites" affordance
  // opens it in place rather than leaving the page.
  function openInvites() {
    patchParams((p) => {
      p.set("household", "closed");
      p.set("invited", "1");
      p.delete("view");
    });
    requestAnimationFrame(() =>
      invitesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  }
  function toggleInvited() {
    patchParams((p) => {
      if (invitedFilter) p.delete("invited");
      else p.set("invited", "1");
    });
  }
  function toggleAccommodation() {
    patchParams((p) => {
      if (accommodationFilter) p.delete("accom");
      else p.set("accom", "1");
    });
  }
  function setSort(key: SortKey) {
    patchParams((p) => {
      if (key === "default") p.delete("sort");
      else p.set("sort", key);
    });
  }
  // Cards / table presentation toggle. Deliberately NOT cleared by
  // clearAllFilters: it's a lens preference, not a filter.
  function setTableView(on: boolean) {
    patchParams((p) => {
      if (on) p.set("view", "table");
      else p.delete("view");
    });
  }
  // Clear every filter axis (and the search box) in one shot.
  function clearAllFilters() {
    patchParams((p) => {
      for (const k of ["rsvp", "certainty", "group", "invited", "kids", "accom", "household", "q"])
        p.delete(k);
    });
    setQuery("");
    setDebouncedQuery("");
  }
  // Header-stat clicks. "All guests" is a full reset; "invited" toggles its
  // axis; "households" toggles the grouped browse lens (and scrolls to it).
  function showAllGuests() {
    clearAllFilters();
  }
  function showInvitedOnly() {
    toggleInvited();
  }
  function showKidsOnly() {
    patchParams((p) => {
      if (kidsFilter) p.delete("kids");
      else p.set("kids", "1");
    });
  }
  function toggleHouseholdView() {
    const turningOn = !householdFilter;
    patchParams((p) => {
      if (householdFilter) p.delete("household");
      else p.set("household", "closed");
    });
    setQuery("");
    setDebouncedQuery("");
    if (turningOn) {
      requestAnimationFrame(() =>
        listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
      );
    }
  }

  // Children and babies are part of the guest total, broken out because they
  // change catering and seating (kids' menu, high chairs).
  const kidsCount = listableGuests.filter((g) => g.kind !== "adult").length;

  // ── View mode ────────────────────────────────────────────────────────
  // A search always flips to the flat list (nothing about "search" implies a
  // household). A guest-level predicate (rsvp / invited / accommodation) or a
  // side/group selection does the same UNLESS the grouped-household browse
  // lens is on, where they instead narrow which households/sections show
  // (see `filteredClosedHouseholds`) — a couple filtering "pending" no longer
  // gets bounced out of the coloured family view just for using the RSVP
  // filter at the same time. So every axis still composes; the only question
  // is grouped-cards vs flat-list presentation.
  const flatView = !!debouncedQuery || ((predicateActive || groupSet.size > 0) && !householdFilter);
  const activeFilterCount =
    rsvpSet.size +
    certaintySet.size +
    groupSet.size +
    (invitedFilter ? 1 : 0) +
    (kidsFilter ? 1 : 0) +
    (accommodationFilter ? 1 : 0);

  // Per-stat highlight/dim. Only a FILTER stat (invited / households) owning
  // the view fades its siblings. The unfiltered list is the resting state, so
  // it dims nothing: fading every other counter there made them read as
  // disabled on the page a couple sees most.
  const invitedActive = invitedFilter;
  const kidsActive = kidsFilter;
  const householdActive = householdFilter && !flatView;
  const anyStatActive = invitedActive || householdActive || kidsActive;
  // Whichever household cards are on screen, for the collapse-all toggle in
  // the filter bar. Empty (toggle hidden) in the table and flat-list lenses,
  // which have no cards, and for a lone card, which has its own chevron.
  const collapsibleIds =
    loading || tableView || flatView
      ? []
      : householdFilter
        ? filteredClosedHouseholds.map((hh) => hh.id)
        : sortedListableHouseholds.length > 1
          ? sortedListableHouseholds.map((hh) => hh.id)
          : [];

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <div className="shrink-0">
            <h1 className="sr-only font-grotesk">{t("guests.title")}</h1>
          </div>
          {listableGuests.length > 0 ? (
            <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
              {/* Every stat counts `listableGuests`, NOT `guests`. The couple's
                  own two rows live in the guests table for headcount + seating
                  but are filtered out of the list and out of every filter, so
                  counting them here made the header disagree with the page it
                  sits on: "10 guests" over a list of 8, and "2 invited" over a
                  filter that found none (the demo seed stamps invited_at on the
                  partner rows too). */}
              <GuestStat
                value={listableGuests.length}
                label={t("guests.total_summary_unit")}
                icon={<Users size={18} aria-hidden />}
                tone="primary"
                onClick={showAllGuests}
                actionTitle={t("guests.stat_total_action")}
                dimmed={anyStatActive}
              />
              {kidsCount > 0 && (
                <GuestStat
                  value={kidsCount}
                  label={t("guests.total_summary_kids_unit")}
                  icon={<Baby size={18} aria-hidden />}
                  onClick={showKidsOnly}
                  actionTitle={t("guests.stat_kids_action")}
                  active={kidsActive}
                  dimmed={anyStatActive && !kidsActive}
                />
              )}
              <GuestStat
                value={closedHouseholds.length}
                label={t("guests.total_summary_households_unit")}
                icon={<Home size={18} aria-hidden />}
                onClick={toggleHouseholdView}
                actionTitle={t("guests.stat_households_action")}
                active={householdActive}
                dimmed={anyStatActive && !householdActive}
              />
              <GuestStat
                value={listableGuests.filter((g) => g.invited_at != null).length}
                label={t("guests.total_summary_invited_unit")}
                icon={<Send size={18} aria-hidden />}
                onClick={showInvitedOnly}
                actionTitle={t("guests.stat_invited_action")}
                active={invitedActive}
                dimmed={anyStatActive && !invitedActive}
              />
            </div>
          ) : null}
        </div>
        {couple && !listEmpty && (
          // Fills the empty gap between the stat counters and the toolbar
          // instead of sitting on its own full-width row below the header.
          <div className="order-last flex flex-1 justify-start sm:order-none sm:justify-end">
            <CheckinTrigger
              couple={couple}
              expanded={checkinExpanded}
              onToggle={() => setCheckinExpanded((v) => !v)}
            />
          </div>
        )}
        {/* With nothing on the list, the empty card below owns every useful
            move (add, import, template); meals and invites have no subject
            yet, so the toolbar would only repeat it with less to say. */}
        {!listEmpty && (
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <div className="flex flex-col items-start gap-1 self-start">
              {/* Icon-only segmented group: collapsed to icons, each expands its
              label on hover (max-width + opacity transition) and surfaces a
              native tooltip via title. Keeps the toolbar compact while the
              primary "Add" CTA stays full beside it. */}
              <div
                data-tour-target="guests-tools"
                className="inline-flex items-stretch divide-x divide-ink-300 overflow-hidden rounded-lg border border-ink-700 dark:divide-umber-600 dark:border-paper-100"
              >
                {/* In the invited lens the template becomes a link under the
                  import (below the group) instead of a third icon. */}
                {!invitedFilter && (
                  <button
                    type="button"
                    className={GUEST_TOOL_BTN}
                    onClick={() => downloadCsvTemplate(locale)}
                    title={t("guests.download_template_hint")}
                    aria-label={t("guests.download_template")}
                  >
                    <Download size={16} aria-hidden />
                    <span className={GUEST_TOOL_LABEL}>{t("guests.download_template")}</span>
                  </button>
                )}
                <label
                  className={`${GUEST_TOOL_BTN} cursor-pointer`}
                  title={t("guests.import_csv_hint")}
                  aria-label={t("guests.import_csv")}
                >
                  <Upload size={16} aria-hidden />
                  <span className={GUEST_TOOL_LABEL}>{t("guests.import_csv")}</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) onImport(f);
                      e.target.value = "";
                    }}
                    disabled={importing}
                  />
                </label>
                <button
                  type="button"
                  className={GUEST_TOOL_BTN_MEAL}
                  onClick={() => setMealsOpen(true)}
                  title={t("guests.meals_hint")}
                  aria-label={t("guests.meals_button")}
                >
                  <Utensils size={16} aria-hidden />
                  <span className={GUEST_TOOL_LABEL}>{t("guests.meals_button")}</span>
                </button>
                {/* Hidden in the invited lens: the invitations center is already
                  on screen there, and each guest row has its own invite toggle. */}
                {!invitedFilter && (
                  <button
                    type="button"
                    className={GUEST_TOOL_BTN}
                    onClick={openInvites}
                    title={t("guests.invite_send_hint")}
                    aria-label={t("guests.invite_send")}
                  >
                    <Send size={16} aria-hidden />
                    <span className={GUEST_TOOL_LABEL}>
                      {inviteBreakdown.eligible.length > 0
                        ? t("guests.invite_send_count", { count: inviteBreakdown.eligible.length })
                        : t("guests.invite_send")}
                    </span>
                  </button>
                )}
              </div>
              {invitedFilter && (
                <button
                  type="button"
                  onClick={() => downloadCsvTemplate(locale)}
                  title={t("guests.download_template_hint")}
                  className="px-1 text-sm text-ink-600 underline underline-offset-[0.2em] transition-colors hover:text-ink-900 dark:text-umber-300 dark:hover:text-paper-100"
                >
                  {t("guests.download_template")}
                </button>
              )}
            </div>
            <button
              type="button"
              className="btn-primary"
              onClick={() =>
                setEditing({
                  guest: null,
                  defaultHouseholdId: null,
                  filterGroups: GROUPS.filter((g) => groupSet.has(g)),
                })
              }
              title={t("guests.add_hint")}
            >
              <Plus size={16} /> {t("guests.add")}
            </button>
          </div>
        )}
      </div>

      {couple && checkinExpanded && !listEmpty && (
        <div className="mb-4">
          <CheckinPanel
            couple={couple}
            done={{
              households: listableHouseholds.length > 0,
              menu: households.some((h) => h.rsvp_collects_meal),
              sent: listableGuests.some((g) => g.invited_at != null),
              answers: listableGuests.some((g) => g.rsvp_status !== "pending"),
            }}
            onAddGuest={() =>
              setEditing({
                guest: null,
                defaultHouseholdId: null,
                filterGroups: GROUPS.filter((g) => groupSet.has(g)),
              })
            }
            onOpenMeals={() => setMealsOpen(true)}
            onSendInvites={openInvites}
          />
        </div>
      )}

      {/* ── Search + stackable filters + sort ───────────────────────────
          One toolbar drives search, the expandable filter panel (RSVP, side
          /group, invited, accommodation), the sort control, and the active
          filter chips with a single "Clear all". Every axis stacks (AND) and
          is mirrored to the URL. */}
      {(!listEmpty || query || activeFilterCount > 0) && (
        <GuestFilterBar
          query={query}
          onQueryChange={setQuery}
          rsvpSet={rsvpSet}
          certaintySet={certaintySet}
          groupSet={groupSet}
          guestCountByGroup={guestCountByGroup}
          guestCountByRsvp={guestCountByRsvp}
          guestCountByCertainty={guestCountByCertainty}
          guestCountInvited={guestCountInvited}
          invited={invitedFilter}
          accommodation={accommodationFilter}
          householdView={householdFilter}
          tableView={tableView}
          sortKey={sortKey}
          activeFilterCount={activeFilterCount}
          onSetTableView={setTableView}
          onToggleRsvp={toggleRsvp}
          onToggleCertainty={toggleCertainty}
          onToggleGroup={toggleGroup}
          onToggleInvited={toggleInvited}
          onToggleAccommodation={toggleAccommodation}
          onToggleHousehold={toggleHouseholdView}
          onSetSort={setSort}
          onClearAll={clearAllFilters}
          trailing={
            collapsibleIds.length > 0 && (
              <CollapseAllButton
                householdIds={collapsibleIds}
                collapsedHouseholds={collapsedHouseholds}
                onSetCollapsed={setHouseholdsCollapsed}
              />
            )
          }
        />
      )}

      {invitedFilter && (
        <div ref={invitesRef} className="scroll-mt-24">
          <GuestInvitesCenter
            embedded
            syncKey={inviteSync}
            onGuestsChanged={() => void refresh({ fromInvites: true })}
          />
        </div>
      )}

      {loading ? (
        <HouseholdListSkeleton />
      ) : listEmpty ? (
        <GuestsFirstRun
          mealIntent={mealIntent}
          onMealIntent={chooseMealIntent}
          onAddGuest={() =>
            setEditing({
              guest: null,
              defaultHouseholdId: null,
              filterGroups: GROUPS.filter((g) => groupSet.has(g)),
            })
          }
          onImport={onImport}
          onDownloadTemplate={() => downloadCsvTemplate(locale)}
          importing={importing}
        />
      ) : tableView ? (
        // Spreadsheet lens: every (filtered) guest in one table with inline
        // dropdown editing for group / RSVP / meal / dietary. Search and all
        // stacked filters keep applying; only the presentation changes.
        <div>
          <GuestTable
            summary={
              !(debouncedQuery && searching) && (
                <p className="text-sm text-ink-500 dark:text-umber-300">
                  {filteredFlatGuests.length === 0
                    ? t("guests.filtered_results_empty")
                    : t(
                        filteredFlatGuests.length === 1
                          ? "guests.filtered_results_one"
                          : "guests.filtered_results_other",
                        { count: filteredFlatGuests.length },
                      )}
                  {/* Children and babies among the rows on screen, counted
                      separately so a filtered table answers "how many kids'
                      menus" and "how many high chairs" at a glance. */}
                  {(() => {
                    const children = filteredFlatGuests.filter((g) => g.kind === "child").length;
                    const babies = filteredFlatGuests.filter((g) => g.kind === "baby").length;
                    if (children === 0 && babies === 0) return null;
                    return (
                      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                        {children > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <span aria-hidden className="mx-1">
                              ·
                            </span>
                            <Baby size={14} aria-hidden />
                            {t(
                              children === 1
                                ? "guests.summary_children_one"
                                : "guests.summary_children_other",
                              { count: children },
                            )}
                          </span>
                        )}
                        {babies > 0 && (
                          <span className="inline-flex items-center gap-1">
                            <span aria-hidden className="mx-1">
                              ·
                            </span>
                            <Baby size={14} aria-hidden />
                            {t(
                              babies === 1
                                ? "guests.summary_babies_one"
                                : "guests.summary_babies_other",
                              { count: babies },
                            )}
                          </span>
                        )}
                      </span>
                    );
                  })()}
                  {/* Plus-ones among the rows on screen, same idea: the total
                      says how many of the seats are someone's +1. */}
                  {(() => {
                    const plusOnes = filteredFlatGuests.filter((g) => g.is_plus_one).length;
                    return plusOnes > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <span aria-hidden className="mx-2">
                          ·
                        </span>
                        <PlusOneBadge show />
                        {plusOnes}
                      </span>
                    ) : null;
                  })()}
                </p>
              )
            }
            guests={filteredFlatGuests}
            allGuests={listableGuests}
            households={households}
            mealMenu={couple?.meal_menu ?? null}
            mealEnabled={households.some((h) => h.rsvp_collects_meal)}
            sortKey={sortKey}
            onSetSort={setSort}
            onUpdateGuest={onInlineUpdateGuest}
            onChangeGroup={onTableChangeGroup}
            onChangeCertainty={onTableChangeCertainty}
            onChangeHousehold={onInlineChangeHousehold}
            onRenameHousehold={onRenameHousehold}
            onCreateGuest={onCreateGuestInline}
            onEditGuest={(g) => setEditing({ guest: g, defaultHouseholdId: g.household_id })}
            onDeleteGuest={onDeleteGuest}
            onToggleGuestInvited={onToggleGuestInvited}
          />
        </div>
      ) : flatView ? (
        // Flat filtered list: search and/or any stacked guest-level filter.
        // A count line communicates the mode switch so leaving the grouped
        // household view isn't silent (audit follow-up).
        <div className="space-y-3">
          {!(debouncedQuery && searching) && (
            <p className="text-sm text-ink-500 dark:text-umber-300">
              {filteredFlatGuests.length === 0
                ? t("guests.filtered_results_empty")
                : t(
                    filteredFlatGuests.length === 1
                      ? "guests.filtered_results_one"
                      : "guests.filtered_results_other",
                    { count: filteredFlatGuests.length },
                  )}
            </p>
          )}
          <SearchResults
            loading={!!debouncedQuery && searching}
            guests={filteredFlatGuests}
            onEditGuest={(g) => setEditing({ guest: g, defaultHouseholdId: g.household_id })}
            onPrintPlaceCard={onPrintPlaceCard}
          />
        </div>
      ) : householdFilter ? (
        <div ref={listRef} className="space-y-6">
          {(groupSet.size > 0 ? GROUPS.filter((g) => groupSet.has(g)) : activeGroupTags).map(
            (tag, i) => {
              const tagHouseholds = sortHouseholds(
                filteredClosedHouseholds.filter((hh) => hh.group_tag === tag),
                sortKey,
              );
              if (tagHouseholds.length === 0) return null;
              const guestCount = tagHouseholds.reduce(
                (sum, hh) => sum + (guestsByHousehold.get(hh.id)?.length ?? 0),
                0,
              );
              return (
                // Each section fades/rises in on mount, staggered a touch by
                // its position so the coloured groups read as a sequence
                // rather than all popping at once. Capped at 6 steps — with 7
                // possible tags a flat stagger tail would start to feel slow
                // rather than lively.
                <div
                  key={tag}
                  className="animate-fade-in-up"
                  style={{ animationDelay: `${Math.min(i, 6) * 40}ms`, animationFillMode: "both" }}
                >
                  <h3
                    className={`mb-2 inline-flex items-center gap-2 rounded-full border py-1.5 pl-3 pr-3 text-xs font-semibold uppercase tracking-widest ${GROUP_TAG_TONE[tag]}`}
                  >
                    <GroupIcon group={tag} />
                    {t(`guests.group_${tag}`)}
                    <span className="rounded-full bg-white/60 px-1.5 py-0.5 text-[10px] font-bold normal-case tracking-normal dark:bg-black/20">
                      {t("guests.total_summary_households", { n: tagHouseholds.length })} ·{" "}
                      {guestCount}
                    </span>
                  </h3>
                  <div className="space-y-3">
                    {tagHouseholds.map((hh) => (
                      <HouseholdCard
                        key={hh.id}
                        household={hh}
                        members={guestsByHousehold.get(hh.id) ?? []}
                        coupleSlug={couple?.slug ?? null}
                        collapsed={collapsedHouseholds.has(hh.id)}
                        onToggleCollapsed={() => toggleHouseholdCollapsed(hh.id)}
                        highlightGuest={predicateActive ? matchesGuestPredicates : undefined}
                        onCopyShare={() => {
                          void copyShare(couple?.slug ?? null, hh.code);
                        }}
                        onAddMember={() => setEditing({ guest: null, defaultHouseholdId: hh.id })}
                        onEditGuest={(g) =>
                          setEditing({ guest: g, defaultHouseholdId: g.household_id })
                        }
                        onDeleteGuest={onDeleteGuest}
                        onDeleteHousehold={() => onDeleteHousehold(hh)}
                        onRenameHousehold={onRenameHousehold}
                        onChangeGroup={onChangeHouseholdGroup}
                        onToggleAccommodation={onToggleHouseholdAccommodation}
                        onToggleGuestInvited={onToggleGuestInvited}
                        onPrintPlaceCard={onPrintPlaceCard}
                        onUpdateGuest={onInlineUpdateGuest}
                      />
                    ))}
                  </div>
                </div>
              );
            },
          )}
          {filteredClosedHouseholds.length === 0 && (
            <p className="text-sm text-neutral-500 dark:text-umber-400">
              {t("guests.household_filter_empty")}
            </p>
          )}
        </div>
      ) : (
        <div ref={listRef} className="space-y-4">
          {(virtualReveal ? sortedListableHouseholds : sortedListableHouseholds.slice(0, 100)).map(
            (hh) => (
              // `content-visibility: auto` lets the browser skip layout +
              // paint for offscreen household cards. `contain-intrinsic-size`
              // gives it a placeholder height so the scrollbar still tracks
              // total list length and the scroll-restore-on-back works.
              // Native fallback when unsupported (older Safari) — the card
              // just renders normally. Saves render churn on N>60 lists
              // flagged by the a11y/perf-critic agent.
              // Drag-to-reorder is only meaningful in the default sort (the
              // other axes are computed orders, not a stored sequence), so the
              // grip + native draggability are gated on `sortKey === "default"`.
              <div
                key={hh.id}
                draggable={MANUAL_HOUSEHOLD_ORDER && sortKey === "default" && armedId === hh.id}
                onDragStart={(e) => {
                  setDragId(hh.id);
                  e.dataTransfer.effectAllowed = "move";
                  // Firefox refuses to start a drag without data on the transfer.
                  try {
                    e.dataTransfer.setData("text/plain", String(hh.id));
                  } catch {}
                }}
                onDragOver={(e) => {
                  if (dragId == null) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (dragOverId !== hh.id) setDragOverId(hh.id);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragId != null) void onReorderHouseholds(dragId, hh.id);
                  setDragId(null);
                  setDragOverId(null);
                  setArmedId(null);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setDragOverId(null);
                  setArmedId(null);
                }}
                style={{ contentVisibility: "auto", containIntrinsicSize: "0 220px" }}
                className={`rounded-2xl transition-all ${dragId === hh.id ? "opacity-50" : ""} ${
                  dragOverId === hh.id && dragId !== hh.id
                    ? "ring-2 ring-sage-400 ring-offset-2 ring-offset-paper-50 dark:ring-offset-umber-900"
                    : ""
                }`}
              >
                <HouseholdCard
                  household={hh}
                  members={guestsByHousehold.get(hh.id) ?? []}
                  coupleSlug={couple?.slug ?? null}
                  reorderable={MANUAL_HOUSEHOLD_ORDER && sortKey === "default"}
                  onGripPointerDown={() => setArmedId(hh.id)}
                  collapsed={collapsedHouseholds.has(hh.id)}
                  onToggleCollapsed={() => toggleHouseholdCollapsed(hh.id)}
                  onCopyShare={() => {
                    void copyShare(couple?.slug ?? null, hh.code);
                  }}
                  onAddMember={() => setEditing({ guest: null, defaultHouseholdId: hh.id })}
                  onEditGuest={(g) => setEditing({ guest: g, defaultHouseholdId: g.household_id })}
                  onDeleteGuest={onDeleteGuest}
                  onDeleteHousehold={() => onDeleteHousehold(hh)}
                  onRenameHousehold={onRenameHousehold}
                  onChangeGroup={onChangeHouseholdGroup}
                  onToggleAccommodation={onToggleHouseholdAccommodation}
                  onToggleGuestInvited={onToggleGuestInvited}
                  onPrintPlaceCard={onPrintPlaceCard}
                  onUpdateGuest={onInlineUpdateGuest}
                />
              </div>
            ),
          )}
          {!virtualReveal && households.length > 100 && (
            <p className="text-center text-xs text-ink-500 dark:text-umber-300">
              {t("guests.search_load_more")}
            </p>
          )}

          {orphanGuests.length > 0 && (
            <div className="card border-blush-200 bg-blush-50/40 dark:border-blush-400/40 dark:bg-blush-400/15">
              <h3 className="text-base font-semibold text-ink-900 dark:text-paper-50">
                {t("guests.orphans_title")}
              </h3>
              <p className="mt-1 text-sm text-ink-700 dark:text-paper-100">
                {t("guests.orphans_body")}
              </p>
              <ul className="mt-3 text-sm text-ink-700 dark:text-paper-100">
                {orphanGuests.map((g) => (
                  <li key={g.id} className="flex items-center justify-between py-1">
                    <span>{g.full_name}</span>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() => setEditing({ guest: g, defaultHouseholdId: null })}
                    >
                      {t("guests.edit")}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => onAssignOrphans(orphanGuests)}
                  disabled={orphanFixing}
                >
                  {orphanFixing ? t("guests.orphans_assigning") : t("guests.orphans_assign_button")}
                </button>
                <a
                  className="text-sm text-ink-600 underline underline-offset-2 hover:text-ink-900 dark:text-umber-200 dark:hover:text-paper-50"
                  href={t("guests.orphans_support_url")}
                >
                  {t("guests.orphans_support_link")}
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      {importResult && (
        <ImportResultDialog result={importResult} onClose={() => setImportResult(null)} />
      )}

      {copyFallback && (
        <CopyFallbackDialog url={copyFallback} onClose={() => setCopyFallback(null)} />
      )}

      {mealsOpen && (
        <MealsDialog
          guests={guests}
          households={households}
          couple={couple}
          onCoupleUpdate={setCouple}
          onBulkRsvpToggle={onBulkRsvpToggle}
          onClose={() => setMealsOpen(false)}
        />
      )}

      {editing && (
        <GuestDrawer
          init={editing}
          households={households}
          guests={guests}
          couple={couple}
          onClose={() => setEditing(null)}
          onDelete={async (g) => {
            if (await onDeleteGuest(g.id)) setEditing(null);
          }}
          onPrintPlaceCard={onPrintPlaceCard}
          onSaved={() => {
            // The meals follow-up for a first guest is the first-run flow's
            // `mealIntent` effect, not a guess made here.
            setEditing(null);
            refresh();
          }}
        />
      )}
    </>
  );
}

function HouseholdListSkeleton() {
  const rowCounts = [3, 2, 4, 2];
  return (
    <div className="space-y-4" aria-hidden="true">
      {rowCounts.map((n, i) => (
        <div key={i} className="card overflow-hidden p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-paper-200 bg-paper-100/60 px-4 py-3 dark:border-umber-700 dark:bg-umber-700/60">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Skeleton variant="block" width={160} height={16} rounded="md" />
              <Skeleton variant="block" width={72} height={20} rounded="full" />
            </div>
            <div className="flex items-center gap-3">
              <Skeleton variant="block" width={88} height={16} rounded="md" />
              <Skeleton variant="block" width={56} height={14} rounded="md" />
            </div>
          </div>
          <ul className="divide-y divide-paper-200 dark:divide-umber-700">
            {Array.from({ length: n }).map((_, j) => (
              <li key={j} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Skeleton variant="circle" width={16} />
                  <Skeleton variant="block" height={14} width="45%" rounded="md" />
                </div>
                <div className="flex items-center gap-2">
                  <Skeleton variant="block" width={56} height={20} rounded="full" />
                  <Skeleton variant="circle" width={24} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/**
 * Flat search-results list, shown instead of the grouped household view
 * whenever the search input has content. We render up to 200 hits — past
 * that, the user should refine the query rather than scroll. Each row
 * jumps straight into the edit drawer.
 */
function SearchResults({
  loading,
  guests,
  onEditGuest,
  onPrintPlaceCard,
}: {
  loading: boolean;
  guests: Guest[];
  onEditGuest: (g: Guest) => void;
  onPrintPlaceCard: (g: Guest) => void | Promise<void>;
}) {
  const { t } = useT();
  if (loading && guests.length === 0) {
    return (
      <ul className="card divide-y divide-paper-200 p-0 dark:divide-umber-700" aria-hidden="true">
        {Array.from({ length: 5 }).map((_, i) => (
          <li key={i} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton variant="block" height={14} width="55%" rounded="md" />
              <Skeleton variant="block" height={10} width="35%" rounded="md" />
            </div>
            <Skeleton variant="block" width={64} height={20} rounded="full" />
          </li>
        ))}
      </ul>
    );
  }
  if (guests.length === 0) {
    return (
      <p className="card text-sm text-ink-500 dark:text-umber-300">{t("guests.search_empty")}</p>
    );
  }
  return (
    <ul className="card divide-y divide-paper-200 p-0 dark:divide-umber-700">
      {guests.map((g) => (
        <li key={g.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 truncate text-sm text-ink-900 dark:text-paper-50">
              <PartnerRoleIcon role={g.partner_role} />
              <KindIcon kind={g.kind} />
              <SupplierIcon show={g.is_supplier} />
              <PlusOneBadge show={g.is_plus_one} />
              <span className="truncate">{g.full_name}</span>
              <MealIcons meal={g.meal_choice} dietary={g.dietary} />
            </p>
            <p className="text-xs text-ink-500 dark:text-umber-300">
              {t(`guests.group_${g.group_tag}`)}
              {g.email ? ` · ${g.email}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <RsvpBadge status={g.rsvp_status} />
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => onEditGuest(g)}
              aria-label={t("guests.edit")}
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => void onPrintPlaceCard(g)}
              aria-label={t("guests.print_place_card")}
              title={t("guests.print_place_card")}
            >
              <Printer size={14} />
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

// ── Table view ───────────────────────────────────────────────────────────────

// Compact cell dropdown shared by the table's inline editors. appearance-none
// + our own chevron so the control reads as a quiet cell until hovered.
/** Excel/Sheets-style grid cell shared by every table cell — header, body and
 *  the always-empty new-row alike. A plain border on all four sides plus
 *  `border-collapse` on the `<table>` renders one crisp grid line between
 *  every cell instead of the old hover-only "card row" look. */
const CELL = "border border-paper-200 px-2.5 py-1.5 align-middle dark:border-umber-700";
/** Column header. Alignment is NOT baked in: the Name column stays left and
 *  every other header is centred (a `text-center` in the same class would
 *  race whichever Tailwind emits last), so the caller adds `text-left` /
 *  `text-center` to the specific <th>. */
const CELL_HEAD_TEXT = `${CELL} text-[11px] font-semibold uppercase tracking-widest text-ink-400 dark:text-umber-500`;
const CELL_HEAD = `${CELL_HEAD_TEXT} bg-paper-100/80 dark:bg-umber-800/70`;

/** The pinned Name column. A sticky cell must be OPAQUE or the columns
 *  scrolling underneath show through, so the translucent header / zebra /
 *  hover tints are layered as a flat gradient over a solid card-white base
 *  (same colour as the transparent version, just composited). In dark mode
 *  every tint is umber-800 over umber-800, so the solid base alone matches.
 *  Collapsed borders don't travel with a sticky cell, hence the 1px shadow as
 *  the right-hand grid line. */
const STICKY_NAME =
  "sticky left-0 bg-white shadow-[1px_0_0_0_theme(colors.paper.200)] dark:bg-umber-800 dark:bg-none dark:shadow-[1px_0_0_0_theme(colors.umber.700)]";
const STICKY_NAME_HEAD = `${CELL_HEAD_TEXT} ${STICKY_NAME} z-20 bg-gradient-to-r from-paper-100/80 to-paper-100/80`;
const STICKY_NAME_BODY = `${STICKY_NAME} z-10 bg-gradient-to-r group-hover/row:from-paper-100/60 group-hover/row:to-paper-100/60`;
const STICKY_NAME_ZEBRA = "from-paper-100/40 to-paper-100/40";

/** Shared look for every inline editor living inside a cell (text input or
 *  <select>): flat and borderless at rest, and a real ring around the whole
 *  field on focus — the "this is the active cell" highlight a spreadsheet
 *  gives you, rather than a form field's soft rounded pill. No right padding
 *  baked in on purpose: a caller that needs room for a chevron adds `pr-6`,
 *  everyone else adds `pr-2` — two classes fighting over the same padding
 *  side is a Tailwind cascade-order trap, so the base only ever sets `pl-2`. */
const CELL_FIELD =
  "h-8 w-full rounded border border-transparent bg-transparent pl-2 text-xs text-ink-800 transition-colors placeholder:text-ink-400 hover:border-paper-300 hover:bg-paper-100/70 focus:border-umber-500 focus:bg-paper-50 focus:outline-none focus:ring-1 focus:ring-inset focus:ring-umber-500 disabled:opacity-60 dark:text-paper-50 dark:placeholder:text-umber-400 dark:hover:border-umber-600 dark:hover:bg-umber-800/50 dark:focus:bg-umber-800 dark:focus:ring-umber-400";

function CellSelect({
  value,
  ariaLabel,
  title,
  onChange,
  children,
  // A caller's className REPLACES this default rather than appending to it —
  // two `min-w-*` utilities on the same element race for whichever Tailwind
  // happens to emit last, so widening a specific column (e.g. the Group
  // select, whose Hungarian labels run long) means passing a full override,
  // not just an extra class.
  className = "min-w-[6.5rem]",
}: {
  value: string;
  ariaLabel: string;
  title?: string;
  onChange: (v: string) => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={`relative inline-flex w-full ${className}`} title={title}>
      <select
        className={`${CELL_FIELD} cursor-pointer appearance-none pr-6`}
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </select>
      <ChevronDown
        size={12}
        aria-hidden
        className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-ink-400 dark:text-umber-400"
      />
    </span>
  );
}

const HOUSEHOLD_DATALIST_ID = "guest-household-options";

/** Map a typed household name to an upsert target: an exact (case-insensitive)
 *  label match reuses that household so we never mint a duplicate, otherwise it
 *  becomes a fresh household. Blank input → null (no household field sent; the
 *  backend auto-creates a household-of-one). Shared by the inline household cell
 *  and the always-empty new-guest row. */
function resolveHouseholdTarget(
  text: string,
  households: Household[],
): { household_id: number } | { new_household_label: string } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const match = households.find((h) => h.label.trim().toLowerCase() === trimmed.toLowerCase());
  return match ? { household_id: match.id } : { new_household_label: trimmed };
}

/** Case-insensitive, trimmed name match against the couple's existing guests.
 *  A NOTICE, not a gate — two guests can legitimately share a name (a parent
 *  and child, two "Kis Anna"s in different families), so this never blocks
 *  the save, it only tells the couple before they commit to it. Skips the
 *  couple's own host rows (`partner_role`, never real invitees) and, when
 *  editing, the guest being renamed itself. */
function findDuplicateGuestByName(guests: Guest[], name: string, excludeId?: number): Guest | null {
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  return (
    guests.find(
      (g) => g.id !== excludeId && !g.partner_role && g.full_name.trim().toLowerCase() === needle,
    ) ?? null
  );
}

/** Shared list of household labels for every inline household combobox. One
 *  native <datalist> feeds all rows' `list=` inputs. The native popup escapes
 *  the table's horizontal scroll-clip (a custom dropdown wouldn't) and gives
 *  free type-in for free. */
function HouseholdDatalist({ households }: { households: Household[] }) {
  // De-dupe labels so the native dropdown doesn't show the same name twice.
  const labels = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const h of households) {
      const key = h.label.trim();
      if (!key || seen.has(key.toLowerCase())) continue;
      seen.add(key.toLowerCase());
      out.push(key);
    }
    return out;
  }, [households]);
  return (
    <datalist id={HOUSEHOLD_DATALIST_ID}>
      {labels.map((label) => (
        <option key={label} value={label} />
      ))}
    </datalist>
  );
}

/** Inline household editor: a datalist-backed combobox so the couple can pick an
 *  existing household from the native dropdown OR type a brand-new name.
 *  Committed on blur / Enter; Escape reverts. Empty text reverts so an edit
 *  never orphans the guest.
 *
 *  Typing over an ALREADY-housed guest's text is a RENAME, not a move: the
 *  household label lives on the household row, not per-guest, so editing it
 *  here renames the whole household and every member picks it up (via
 *  `onRenameHousehold`). Matching a *different* existing household's label
 *  still reassigns the guest there (`onChangeHousehold`), same as before.
 *  Splitting a guest OUT into their own brand-new household — when the
 *  couple wants a new unique household rather than a rename — is the
 *  explicit "+" button beside the field, which arms `forceNewRef` for the
 *  next commit. */
function HouseholdCell({
  label,
  householdId,
  households,
  onChangeHousehold,
  onRenameHousehold,
}: {
  label: string | null;
  householdId: number | null;
  households: Household[];
  onChangeHousehold: (target: { household_id: number } | { new_household_label: string }) => void;
  onRenameHousehold: (id: number, label: string) => void;
}) {
  const { t } = useT();
  const [text, setText] = useState(label ?? "");
  const inputRef = useRef<HTMLInputElement>(null);
  // Set on Escape so the blur it triggers reverts instead of committing. A ref
  // (not state) because commit runs synchronously inside that same blur, before
  // any state update would flush.
  const revertRef = useRef(false);
  // Armed by the "new household" button — the next commit always creates a
  // fresh household instead of renaming the one this guest is already in.
  const forceNewRef = useRef(false);
  // Re-sync when the row's household changes underneath us (optimistic update,
  // refresh, or a move triggered elsewhere).
  useEffect(() => setText(label ?? ""), [label]);

  function commit() {
    if (revertRef.current) {
      revertRef.current = false;
      forceNewRef.current = false;
      setText(label ?? "");
      return;
    }
    const forceNew = forceNewRef.current;
    forceNewRef.current = false;
    const trimmed = text.trim();
    const current = (label ?? "").trim();
    if (!forceNew && trimmed === current) return; // no change
    if (!trimmed) {
      setText(label ?? ""); // empty → revert, never orphan
      return;
    }
    const match = households.find((h) => h.label.trim().toLowerCase() === trimmed.toLowerCase());
    if (match && match.id !== householdId) {
      // Matches a different existing household by name → move there.
      onChangeHousehold({ household_id: match.id });
    } else if (householdId != null && !forceNew) {
      // Already-housed guest, no distinct match → a rename, applying to
      // every guest sharing this household.
      onRenameHousehold(householdId, trimmed);
    } else {
      // No current household, or the couple explicitly asked for a new one.
      onChangeHousehold({ new_household_label: trimmed });
    }
  }

  return (
    <span className="flex items-center gap-1">
      <span className="relative inline-flex w-full min-w-[10rem]">
        <input
          ref={inputRef}
          type="text"
          list={HOUSEHOLD_DATALIST_ID}
          value={text}
          aria-label={t("guests.table_col_household")}
          placeholder={t("guests.table_household_placeholder")}
          title={householdId != null ? t("guests.table_household_rename_hint") : undefined}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === "Escape") {
              revertRef.current = true;
              e.currentTarget.blur();
            }
          }}
          className={`${CELL_FIELD} cursor-text pr-2`}
        />
      </span>
      {householdId != null && (
        <button
          type="button"
          className="btn-ghost btn-sm shrink-0"
          title={t("guests.table_household_new_hint")}
          aria-label={t("guests.table_household_new_hint")}
          onClick={() => {
            forceNewRef.current = true;
            setText("");
            inputRef.current?.focus();
          }}
        >
          <HousePlus size={13} aria-hidden />
        </button>
      )}
    </span>
  );
}

/** Inline name editor: the one field every other table column already had and
 *  this one didn't — every neighbour (email, household, group, RSVP, meal,
 *  dietary, accommodation, invited) commits inline, but the name sat as plain
 *  text with the pencil icon as its only edit path. Same commit-on-blur/Enter,
 *  revert-on-Escape contract as `EmailCell`, except empty REVERTS instead of
 *  saving — `full_name` is required server-side (same "never orphan" rule
 *  `HouseholdCell` follows), so an emptied field would otherwise round-trip a
 *  400 the couple never asked for. */
function NameCell({
  name,
  onChange,
}: {
  name: string;
  onChange: (value: string) => void;
}) {
  const { t } = useT();
  const [text, setText] = useState(name);
  const revertRef = useRef(false);
  useEffect(() => setText(name), [name]);

  function commit() {
    if (revertRef.current) {
      revertRef.current = false;
      setText(name);
      return;
    }
    const trimmed = text.trim();
    if (!trimmed || trimmed === name.trim()) {
      setText(name); // empty or unchanged → revert, never orphan
      return;
    }
    onChange(trimmed);
  }

  return (
    <input
      type="text"
      value={text}
      aria-label={t("guests.table_col_name")}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          revertRef.current = true;
          e.currentTarget.blur();
        }
      }}
      className={`${CELL_FIELD} min-w-[8rem] flex-1 cursor-text truncate pr-2 font-medium text-ink-900 dark:text-paper-50`}
    />
  );
}

/** Small 4-dot fill meter — the certainty chip's "icon". Reads at a glance as
 *  a signal strength, independent of the label, so a sorted column visibly
 *  steps down from full to empty rather than relying on colour alone.
 *
 *  `onDark` swaps both dot colours for translucent white: the drawer's
 *  segmented picker fills its ACTIVE option with the same hue the dot would
 *  otherwise use (emerald dots on an emerald-600 fill, lime-on-lime, ...),
 *  which is a same-hue-on-same-hue contrast failure on every one of the four
 *  options, not just an edge case. White dots read against any fill colour. */
function CertaintyDots({
  value,
  onDark,
  large,
}: {
  value: GuestCertainty;
  onDark?: boolean;
  /** The table cell shows the dots ALONE, so they carry the whole meaning
   *  there and get a size up from the chip-icon default. */
  large?: boolean;
}) {
  const level = CERTAINTY_LEVEL[value];
  const dot = large ? "h-2 w-2" : "h-1.5 w-1.5";
  return (
    <span className={`inline-flex items-center ${large ? "gap-1" : "gap-0.5"}`} aria-hidden>
      {[1, 2, 3, 4].map((n) => {
        const filled = n <= level;
        const cls = onDark
          ? filled
            ? "bg-white"
            : "bg-white/30"
          : filled
            ? CERTAINTY_DOT[value]
            : "bg-ink-200 dark:bg-umber-600";
        return <span key={n} className={`${dot} rounded-full ${cls}`} />;
      })}
    </span>
  );
}

/** Inline certainty editor for the table: the 4-dot meter ALONE, no label and
 *  no pill, because a sorted column of dots already reads as a signal-strength
 *  ladder and the words only widened the grid. The label lives in the tooltip
 *  and the accessible name, and a transparent native `<select>` sits on top so
 *  it survives the table's overflow clip and keeps keyboard support. This is
 *  the couple's own read on a HOUSEHOLD (see db.ts), set independently of the
 *  guest's own RSVP answer. */
function CertaintyCellChip({
  value,
  onChange,
  ariaLabel,
}: {
  value: GuestCertainty;
  onChange: (v: GuestCertainty) => void;
  ariaLabel: string;
}) {
  const { t } = useT();
  const label = t(`guests.certainty_${value}`);
  return (
    <span
      title={label}
      className="relative inline-flex h-8 items-center justify-center rounded px-2 transition-colors hover:bg-paper-100/70 focus-within:ring-1 focus-within:ring-umber-500 dark:hover:bg-umber-800/50"
    >
      <CertaintyDots value={value} large />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as GuestCertainty)}
        aria-label={`${ariaLabel}: ${label}`}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {CERTAINTY_ORDER.map((c) => (
          <option key={c} value={c}>
            {t(`guests.certainty_${c}`)}
          </option>
        ))}
      </select>
    </span>
  );
}

/** Inline email editor: a quiet text input that commits on blur / Enter (Escape
 *  reverts). Empty clears the address (email is nullable). Format is checked
 *  server-side; a rejected value rolls back through the optimistic update path. */
function EmailCell({
  email,
  onChange,
}: {
  email: string | null;
  onChange: (value: string | null) => void;
}) {
  const { t } = useT();
  const [text, setText] = useState(email ?? "");
  const revertRef = useRef(false);
  useEffect(() => setText(email ?? ""), [email]);

  function commit() {
    if (revertRef.current) {
      revertRef.current = false;
      setText(email ?? "");
      return;
    }
    const trimmed = text.trim();
    if (trimmed === (email ?? "").trim()) return; // no change
    onChange(trimmed || null);
  }

  return (
    <input
      type="email"
      value={text}
      aria-label={t("guests.email")}
      placeholder="@"
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          revertRef.current = true;
          e.currentTarget.blur();
        }
      }}
      className={`${CELL_FIELD} min-w-[9rem] cursor-text truncate pr-2`}
    />
  );
}

/** Every column the guest table can show, in the DEFAULT order: who, whether
 *  they have been invited yet, which household, what they answered, which
 *  side, and then the rest. The couple can drag any column elsewhere and hide
 *  any but the name (a row with no name is not a row); the layout is a
 *  per-device convenience, so it lives in localStorage. The actions column is
 *  not in this list: it is always last and always there. */
type GuestTableCol =
  | "name"
  | "kind"
  | "invited"
  | "household"
  | "rsvp"
  | "group"
  | "certainty"
  | "email"
  | "meal"
  | "dietary"
  | "accommodation";
const GUEST_TABLE_COLS: GuestTableCol[] = [
  "name",
  "kind",
  "invited",
  "household",
  "rsvp",
  "group",
  "certainty",
  "email",
  "meal",
  "dietary",
  "accommodation",
];
const GUEST_TABLE_COLS_KEY = "weddly.guests.table_columns";

interface GuestTableColPrefs {
  order: GuestTableCol[];
  hidden: GuestTableCol[];
  /** Name stays put (first, sticky) while the grid scrolls sideways. On by
   *  default; the pin in the Name header lets it scroll with the rest. */
  pinName: boolean;
}
const DEFAULT_COL_PREFS: GuestTableColPrefs = {
  order: GUEST_TABLE_COLS,
  hidden: [],
  pinName: true,
};

function isGuestTableCol(v: unknown): v is GuestTableCol {
  return typeof v === "string" && (GUEST_TABLE_COLS as string[]).includes(v);
}

/** Heal a saved layout against today's column set: unknown keys are dropped,
 *  and a column shipped after the layout was saved slots in right after its
 *  default left-hand neighbour instead of silently never appearing. */
function normalizeColPrefs(raw: unknown): GuestTableColPrefs {
  if (!raw || typeof raw !== "object") return DEFAULT_COL_PREFS;
  const r = raw as { order?: unknown; hidden?: unknown; pinName?: unknown };
  const order = Array.isArray(r.order) ? [...new Set(r.order.filter(isGuestTableCol))] : [];
  GUEST_TABLE_COLS.forEach((c, i) => {
    if (order.includes(c)) return;
    const prev = GUEST_TABLE_COLS.slice(0, i)
      .reverse()
      .find((p) => order.includes(p));
    order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, c);
  });
  const hidden = Array.isArray(r.hidden)
    ? [...new Set(r.hidden.filter(isGuestTableCol))].filter((c) => c !== "name")
    : [];
  return { order, hidden, pinName: r.pinName !== false };
}

function useGuestTableColPrefs(): [GuestTableColPrefs, (next: GuestTableColPrefs) => void] {
  const [prefs, setPrefs] = useState<GuestTableColPrefs>(() => {
    try {
      const raw = localStorage.getItem(GUEST_TABLE_COLS_KEY);
      return raw ? normalizeColPrefs(JSON.parse(raw)) : DEFAULT_COL_PREFS;
    } catch {
      return DEFAULT_COL_PREFS;
    }
  });
  const update = useCallback((next: GuestTableColPrefs) => {
    setPrefs(next);
    try {
      localStorage.setItem(GUEST_TABLE_COLS_KEY, JSON.stringify(next));
    } catch {
      // Private window / blocked storage: the layout just lasts this visit.
    }
  }, []);
  return [prefs, update];
}

/** Move `from` onto `to`'s slot. Dragging rightwards lands AFTER the target
 *  and leftwards BEFORE it, which is what the drop indicator promises. */
function moveGuestTableCol(
  order: GuestTableCol[],
  from: GuestTableCol,
  to: GuestTableCol,
): GuestTableCol[] {
  if (from === to) return order;
  const rightwards = order.indexOf(from) < order.indexOf(to);
  const next = order.filter((c) => c !== from);
  const at = next.indexOf(to);
  next.splice(rightwards ? at + 1 : at, 0, from);
  return next;
}

const GUEST_TABLE_COL_LABEL: Record<GuestTableCol, string> = {
  name: "guests.table_col_name",
  kind: "guests.table_col_kind",
  invited: "guests.table_col_invited",
  household: "guests.table_col_household",
  rsvp: "guests.table_col_rsvp",
  group: "guests.table_col_group",
  certainty: "guests.table_col_certainty",
  email: "guests.email",
  meal: "guests.table_col_meal",
  dietary: "guests.table_col_dietary",
  accommodation: "guests.table_col_accommodation",
};

/** "Columns" popover above the table: tick to show / untick to hide, drag a
 *  row (or a header in the table itself) to reorder, and one reset back to the
 *  default layout. A column the table is hiding on its own (Invited, once
 *  everyone is invited) is listed disabled with the reason, so it never reads
 *  as a setting that failed to stick. */
function GuestTableColumnsMenu({
  prefs,
  onChange,
  available,
  autoHidden,
}: {
  prefs: GuestTableColPrefs;
  onChange: (next: GuestTableColPrefs) => void;
  available: Set<GuestTableCol>;
  autoHidden: Set<GuestTableCol>;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [dragCol, setDragCol] = useState<GuestTableCol | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btnRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const isDefault =
    prefs.pinName &&
    prefs.hidden.length === 0 &&
    prefs.order.every((c, i) => c === DEFAULT_COL_PREFS.order[i]);

  function toggle(c: GuestTableCol) {
    const hidden = prefs.hidden.includes(c)
      ? prefs.hidden.filter((h) => h !== c)
      : [...prefs.hidden, c];
    onChange({ ...prefs, hidden });
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={btnRef}
        type="button"
        className="btn-ghost btn-sm inline-flex items-center gap-1.5"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Columns3 size={14} aria-hidden />
        {t("guests.table_columns")}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-72 rounded-xl border border-paper-300 bg-white p-2 shadow-pop dark:border-umber-700 dark:bg-umber-800">
          <p className="px-2 pb-2 text-[11px] text-ink-500 dark:text-umber-300">
            {t("guests.table_columns_hint")}
          </p>
          <ul>
            {prefs.order
              .filter((c) => available.has(c))
              .map((c) => {
                const auto = autoHidden.has(c);
                const pinned = c === "name";
                return (
                  <li
                    key={c}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", c);
                      setDragCol(c);
                    }}
                    onDragEnd={() => setDragCol(null)}
                    onDragOver={(e) => {
                      if (dragCol) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragCol)
                        onChange({ ...prefs, order: moveGuestTableCol(prefs.order, dragCol, c) });
                      setDragCol(null);
                    }}
                    className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs ${
                      dragCol === c ? "opacity-50" : "hover:bg-paper-100 dark:hover:bg-umber-700"
                    }`}
                  >
                    <GripVertical
                      size={13}
                      aria-hidden
                      className="shrink-0 cursor-grab text-ink-300 dark:text-umber-500"
                    />
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-umber-700 dark:accent-paper-100"
                        checked={!auto && !prefs.hidden.includes(c)}
                        disabled={pinned || auto}
                        onChange={() => toggle(c)}
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-ink-800 dark:text-paper-50">
                          {t(GUEST_TABLE_COL_LABEL[c])}
                        </span>
                        {auto && (
                          <span className="block text-[11px] text-ink-400 dark:text-umber-400">
                            {t("guests.table_col_invited_auto_hidden")}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                );
              })}
          </ul>
          <div className="mt-1 border-t border-paper-200 pt-2 dark:border-umber-700">
            <button
              type="button"
              className="btn-ghost btn-sm inline-flex items-center gap-1.5"
              disabled={isDefault}
              onClick={() => onChange(DEFAULT_COL_PREFS)}
            >
              <RotateCcw size={13} aria-hidden />
              {t("guests.table_columns_reset")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Always-present blank row pinned to the bottom of the table: type a name (and
 *  optionally a household / group), press Enter or hit the +, and the guest is
 *  created inline, then the row clears and refocuses so the couple can keep
 *  adding without leaving the spreadsheet. Household resolution matches the
 *  inline cell (existing label reused, new one created, blank → the backend
 *  auto-creates a household-of-one). Joining an existing household adopts its
 *  certainty server-side, so the pick here only decides a brand-new one. */
function GuestTableNewRow({
  cols,
  pinName,
  guests,
  households,
  onCreateGuest,
}: {
  cols: GuestTableCol[];
  pinName: boolean;
  guests: Guest[];
  households: Household[];
  onCreateGuest: (body: GuestUpsert) => Promise<boolean>;
}) {
  const { t } = useT();
  const [name, setName] = useState("");
  const [householdText, setHouseholdText] = useState("");
  const [email, setEmail] = useState("");
  const [group, setGroup] = useState<GuestGroupTag>("other");
  const [certainty, setCertainty] = useState<GuestCertainty>("definite");
  const [saving, setSaving] = useState(false);
  // Ref-guard against a double-submit from a fast second Enter before `saving`
  // state flushes (the button uses the state; keydown needs the ref).
  const savingRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);

  // Heads-up only, never a gate (see findDuplicateGuestByName) — recomputed
  // live as the couple types, so the notice is there before they ever commit
  // to the save, not after.
  const duplicate = useMemo(() => findDuplicateGuestByName(guests, name), [guests, name]);
  const duplicateHousehold = duplicate
    ? (households.find((h) => h.id === duplicate.household_id)?.label ?? null)
    : null;

  async function commit() {
    const trimmed = name.trim();
    if (!trimmed || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    const body: GuestUpsert = { full_name: trimmed, group_tag: group, certainty };
    if (email.trim()) body.email = email.trim();
    const target = resolveHouseholdTarget(householdText, households);
    if (target && "household_id" in target) {
      body.household_id = target.household_id;
    } else if (target) {
      body.household_id = null;
      body.new_household_label = target.new_household_label;
    }
    const ok = await onCreateGuest(body);
    savingRef.current = false;
    setSaving(false);
    if (ok) {
      setName("");
      setEmail("");
      setHouseholdText("");
      setGroup("other");
      setCertainty("definite");
      nameRef.current?.focus();
    }
  }

  const onEnter = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void commit();
    }
  };
  const placeholderCell = `${CELL} text-center text-xs text-ink-300 dark:text-umber-600`;

  function cell(c: GuestTableCol): ReactNode {
    switch (c) {
      case "name":
        return (
          <td key={c} className={pinName ? `${CELL} ${STICKY_NAME_BODY}` : CELL}>
            <span className="flex items-center gap-1.5">
              <Plus size={13} aria-hidden className="shrink-0 text-ink-300 dark:text-umber-500" />
              <input
                ref={nameRef}
                type="text"
                value={name}
                placeholder={t("guests.table_new_name_placeholder")}
                aria-label={t("guests.table_new_name_placeholder")}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={onEnter}
                className={`${CELL_FIELD} pr-2 font-medium`}
              />
            </span>
            {duplicate && (
              <p className="mt-0.5 flex items-center gap-1 pl-5 text-[11px] font-normal normal-case tracking-normal text-amber-700 dark:text-amber-400">
                <TriangleAlert size={11} aria-hidden className="shrink-0" />
                {duplicateHousehold
                  ? t("guests.duplicate_name_warning_household", { household: duplicateHousehold })
                  : t("guests.duplicate_name_warning")}
              </p>
            )}
          </td>
        );
      case "email":
        return (
          <td key={c} className={CELL}>
            <input
              type="email"
              value={email}
              placeholder="@"
              aria-label={t("guests.email")}
              disabled={saving}
              onChange={(e) => setEmail(e.target.value)}
              onKeyDown={onEnter}
              className={`${CELL_FIELD} min-w-[9rem] truncate pr-2`}
            />
          </td>
        );
      case "household":
        return (
          <td key={c} className={`${CELL} min-w-[12rem]`}>
            <span className="relative inline-flex w-full min-w-[10rem]">
              <input
                type="text"
                list={HOUSEHOLD_DATALIST_ID}
                value={householdText}
                placeholder={t("guests.table_household_placeholder")}
                aria-label={t("guests.table_col_household")}
                disabled={saving}
                onChange={(e) => setHouseholdText(e.target.value)}
                onKeyDown={onEnter}
                className={`${CELL_FIELD} pr-2`}
              />
            </span>
          </td>
        );
      case "group":
        return (
          <td key={c} className={`${CELL} text-center`}>
            <GroupCellChip
              value={group}
              onChange={setGroup}
              ariaLabel={t("guests.table_col_group")}
            />
          </td>
        );
      case "certainty":
        return (
          <td key={c} className={`${CELL} text-center`}>
            <CertaintyCellChip
              value={certainty}
              onChange={setCertainty}
              ariaLabel={t("guests.table_col_certainty")}
            />
          </td>
        );
      default:
        // RSVP / meal / dietary / accommodation / invite are meaningless until
        // the guest exists; quiet placeholders keep the columns aligned.
        return (
          <td key={c} className={placeholderCell}>
            –
          </td>
        );
    }
  }

  return (
    <tr className="bg-paper-50/50 dark:bg-umber-900/30">
      {cols.map(cell)}
      <td className={CELL}>
        <span className="flex items-center justify-end gap-1">
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => void commit()}
            disabled={!name.trim() || saving}
            aria-label={t("guests.add")}
            title={t("guests.add")}
          >
            <Plus size={14} />
          </button>
        </span>
      </td>
    </tr>
  );
}

/** Inline RSVP editor: a coloured icon pill showing the current status (the
 *  same tones the card view's badge uses) that opens a short status menu on
 *  hover, tap or keyboard. Used both in the table (which lives in an
 *  `overflow-x-auto` clipped container) and in each household card's member
 *  row (which lives inside a `content-visibility: auto` card, applied there
 *  purely for scroll perf on long guest lists). The menu is portaled to
 *  `document.body` rather than rendered as a plain sibling: `fixed`
 *  positioning is computed in VIEWPORT coordinates (`getBoundingClientRect` /
 *  `window.innerHeight`), but `content-visibility: auto` forces its element
 *  to be a containing block for `fixed` descendants regardless of visibility
 *  state (a used-value effect the `contain` CSS property never reports) — so
 *  a plain nested menu rendered inside a household card's DOM landed hundreds
 *  of pixels below the viewport, open but invisible, on every card past the
 *  first few. A portal sidesteps any such ancestor entirely. */
function RsvpPicker({
  value,
  onChange,
  ariaLabel,
  iconOnly = false,
}: {
  value: RsvpStatus;
  onChange: (s: RsvpStatus) => void;
  ariaLabel: string;
  /** Glyph + tone only, no word (the table column). The status is still in
   *  the aria-label and the hover title, and the menu spells every option. */
  iconOnly?: boolean;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  // The portaled menu is no longer a DOM descendant of wrapRef, so every
  // containment check below has to test both nodes.
  const menuRef = useRef<HTMLDivElement>(null);
  // Menu footprint used for flipping below/above the trigger.
  const MENU_W = 184;
  const MENU_H = 172;
  // Grace-period timer for the hover-close below. A ref (not state) since it
  // never drives a render — only its presence/absence matters.
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function cancelScheduledClose() {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }
  useEffect(() => cancelScheduledClose, []);

  const openMenu = useCallback(() => {
    cancelScheduledClose();
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const roomBelow = window.innerHeight - rect.bottom;
    setPos({
      left: Math.max(8, Math.min(rect.right - MENU_W, window.innerWidth - MENU_W - 8)),
      top: roomBelow >= MENU_H ? rect.bottom + 6 : Math.max(8, rect.top - MENU_H - 6),
    });
    setOpen(true);
  }, []);

  function isInside(node: Node | null): boolean {
    if (!node) return false;
    return Boolean(wrapRef.current?.contains(node) || menuRef.current?.contains(node));
  }

  // Close on outside tap and on Escape (returning focus to the trigger), the
  // same contract ViewSelect uses for its menus. Without the containment
  // check, a pointerdown on a menu option closed the menu (and unmounted the
  // button) before its own click could fire, silently swallowing every
  // hover-then-pick attempt.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!isInside(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      btnRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // The trigger's hitbox is just the small pill — the menu itself is portaled
  // to document.body, so it is NOT a layout descendant and its few pixels of
  // gap to the pill belong to whatever sits underneath (a table cell, most of
  // the time). Closing the instant the cursor crosses that gap made the menu
  // vanish before a mouse could ever reach an option: "the setting
  // disappears" when trying to click Yes/No/Maybe. A short grace period
  // tolerates the crossing — it's cancelled the moment the pointer lands back
  // inside the pill or the menu, so a genuine move-away still closes promptly.
  const onLeaveToward = (e: { relatedTarget: EventTarget | null }) => {
    if (e.relatedTarget instanceof Node && isInside(e.relatedTarget)) return;
    cancelScheduledClose();
    closeTimerRef.current = setTimeout(() => setOpen(false), 250);
  };

  return (
    <span
      ref={wrapRef}
      className="relative inline-flex"
      onMouseEnter={openMenu}
      onMouseLeave={onLeaveToward}
    >
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${ariaLabel}: ${t(`guests.rsvp_${value}`)}`}
        onClick={() => {
          if (open) {
            cancelScheduledClose();
            setOpen(false);
          } else {
            openMenu();
          }
        }}
        title={iconOnly ? t(`guests.rsvp_${value}`) : undefined}
        className={`inline-flex items-center rounded-full border text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 dark:focus-visible:ring-paper-100 ${
          iconOnly
            ? `h-7 w-7 justify-center ${RSVP_SOLID[value]}`
            : `gap-1.5 px-2.5 py-1 max-sm:min-h-9 ${RSVP_TONE[value]}`
        }`}
      >
        {RSVP_GLYPH[value]}
        {!iconOnly && <span>{t(`guests.rsvp_${value}`)}</span>}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={ariaLabel}
            style={{ left: pos.left, top: pos.top }}
            className="fixed z-50 w-[184px] rounded-xl border border-paper-300 bg-white p-1 shadow-pop dark:border-umber-700 dark:bg-umber-800"
            onMouseEnter={cancelScheduledClose}
            onMouseLeave={onLeaveToward}
          >
            {(["pending", "yes", "maybe", "no"] as RsvpStatus[]).map((s) => (
              <button
                key={s}
                type="button"
                role="menuitem"
                onClick={() => {
                  cancelScheduledClose();
                  onChange(s);
                  setOpen(false);
                }}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left text-xs font-medium transition-colors ${
                  s === value
                    ? RSVP_TONE[s]
                    : "text-ink-700 hover:bg-paper-100 dark:text-paper-100 dark:hover:bg-umber-700"
                }`}
              >
                {RSVP_GLYPH[s]}
                <span>{t(`guests.rsvp_${s}`)}</span>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </span>
  );
}

/** Inline group editor for the table, wearing the same coloured chip as the
 *  household cards on /app/guests (GROUP_TAG_TONE + GroupIcon) so the two
 *  surfaces of the guest list can't tell two stories about one group. The
 *  actual picker is a transparent native <select> overlaying the chip — the
 *  same pattern HouseholdGroupChip uses — so it survives the table's
 *  overflow-clipped container and keeps keyboard support for free. */
function GroupCellChip({
  value,
  onChange,
  ariaLabel,
  title,
}: {
  value: GuestGroupTag;
  onChange: (g: GuestGroupTag) => void;
  ariaLabel: string;
  title?: string;
}) {
  const { t } = useT();
  return (
    <span
      title={title}
      className={`relative inline-flex min-w-[11rem] max-w-full items-center justify-center gap-1.5 rounded-xl border px-2 py-1 text-xs font-medium transition-colors ${GROUP_TAG_TONE[value]}`}
    >
      <GroupIcon group={value} />
      <span className="min-w-0 truncate">{t(`guests.group_${value}`)}</span>
      <ChevronDown size={12} aria-hidden className="shrink-0 opacity-70" />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as GuestGroupTag)}
        aria-label={ariaLabel}
        className="absolute inset-0 cursor-pointer opacity-0"
      >
        {GROUPS.map((gr) => (
          <option key={gr} value={gr}>
            {t(`guests.group_${gr}`)}
          </option>
        ))}
      </select>
    </span>
  );
}

/** Spreadsheet lens over the (filtered) guest list. Group, RSVP, meal and the
 *  dietary tags are edited inline via dropdowns; dietary uses a toggle-select
 *  (picking an option flips that allergen tag on/off) so the free-text
 *  remainder written by the RSVP form is preserved untouched. Name / RSVP /
 *  group / certainty headers double as sort toggles into the shared URL-backed
 *  sort axis. Columns render from the couple's saved layout (see
 *  `GUEST_TABLE_COLS`): headers drag to reorder, the Columns menu hides. */
function GuestTable({
  summary,
  guests,
  allGuests,
  households,
  mealMenu,
  mealEnabled,
  sortKey,
  onSetSort,
  onUpdateGuest,
  onChangeGroup,
  onChangeCertainty,
  onChangeHousehold,
  onRenameHousehold,
  onCreateGuest,
  onEditGuest,
  onDeleteGuest,
  onToggleGuestInvited,
}: {
  /** Result count, drawn on the same row as the Columns menu so the two
   *  don't each spend a row above the table. */
  summary?: ReactNode;
  guests: Guest[];
  /** The couple's whole listable roster, NOT narrowed by the active search/
   *  filters. Used for duplicate-name detection in the always-present new-row
   *  (a guest hidden by e.g. an RSVP filter still counts as an existing match)
   *  and for "is everyone invited?", which must not flip because a filter
   *  happens to show only invited guests. `guests` above stays the filtered
   *  set that's actually rendered as rows. */
  allGuests: Guest[];
  households: Household[];
  mealMenu: MealMenu | null;
  /** Show the meal-choice column? Mirrors the per-household `rsvp_collects_meal`
   *  gates the RSVP form itself reads: when no household collects meals the
   *  column is empty editorial noise, so the whole column vanishes. */
  mealEnabled: boolean;
  sortKey: SortKey;
  onSetSort: (k: SortKey) => void;
  onUpdateGuest: (g: Guest, patch: Partial<Guest>) => void | Promise<void>;
  onChangeGroup: (g: Guest, tag: GuestGroupTag) => void | Promise<void>;
  onChangeCertainty: (g: Guest, c: GuestCertainty) => void | Promise<void>;
  onChangeHousehold: (
    g: Guest,
    target: { household_id: number } | { new_household_label: string },
  ) => void | Promise<void>;
  onRenameHousehold: (id: number, label: string) => void | Promise<void>;
  onCreateGuest: (body: GuestUpsert) => Promise<boolean>;
  onEditGuest: (g: Guest) => void;
  onDeleteGuest: (id: number) => unknown;
  onToggleGuestInvited: (g: Guest) => void | Promise<void>;
}) {
  const { t } = useT();
  const [prefs, setPrefs] = useGuestTableColPrefs();
  const [dragCol, setDragCol] = useState<GuestTableCol | null>(null);
  const [dropCol, setDropCol] = useState<GuestTableCol | null>(null);
  const householdLabelById = useMemo(() => {
    const m = new Map<number, string>();
    for (const hh of households) m.set(hh.id, hh.label);
    return m;
  }, [households]);

  // Once every guest has been invited the Invited column has nothing left to
  // say, so it steps aside on its own; the first new (uninvited) guest brings
  // it back.
  const allInvited = allGuests.length > 0 && allGuests.every((g) => g.invited_at != null);
  const available = useMemo(
    () => new Set(GUEST_TABLE_COLS.filter((c) => c !== "meal" || mealEnabled)),
    [mealEnabled],
  );
  const autoHidden = useMemo(
    () => new Set<GuestTableCol>(allInvited ? ["invited"] : []),
    [allInvited],
  );
  const shown = prefs.order.filter(
    (c) => available.has(c) && !autoHidden.has(c) && !prefs.hidden.includes(c),
  );
  // A sticky column only reads right at the left edge, so pinning Name takes
  // it to the front whatever the saved order; unpinning restores that order.
  const pinName = prefs.pinName;
  const cols: GuestTableCol[] = pinName ? ["name", ...shown.filter((c) => c !== "name")] : shown;

  const th = CELL_HEAD;
  const sortableHeader = (key: SortKey, label: string) => (
    <button
      type="button"
      onClick={() => onSetSort(sortKey === key ? "default" : key)}
      title={t("guests.table_sort_hint")}
      className={`inline-flex items-center gap-1 uppercase tracking-widest transition-colors hover:text-ink-900 dark:hover:text-paper-50 ${
        sortKey === key ? "text-ink-900 dark:text-paper-50" : ""
      }`}
    >
      {label}
      <ArrowUpDown size={11} aria-hidden className={sortKey === key ? "" : "opacity-40"} />
    </button>
  );
  const SORT_OF: Partial<Record<GuestTableCol, SortKey>> = {
    name: "name",
    rsvp: "rsvp",
    group: "group",
    certainty: "certainty",
  };

  function header(c: GuestTableCol) {
    const label = t(GUEST_TABLE_COL_LABEL[c]);
    const sort = SORT_OF[c];
    // Drop indicator on the side the column will land: dragging rightwards
    // lands after the target, leftwards before it (see moveGuestTableCol).
    const rightwards = dragCol != null && prefs.order.indexOf(dragCol) < prefs.order.indexOf(c);
    const indicator =
      dropCol === c && dragCol != null && dragCol !== c
        ? rightwards
          ? "border-r-2 border-r-umber-500 dark:border-r-paper-100"
          : "border-l-2 border-l-umber-500 dark:border-l-paper-100"
        : "";
    return (
      <th
        key={c}
        scope="col"
        draggable
        title={c === "certainty" ? t("guests.table_col_certainty_hint") : undefined}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", c);
          setDragCol(c);
        }}
        onDragEnd={() => {
          setDragCol(null);
          setDropCol(null);
        }}
        onDragOver={(e) => {
          if (!dragCol) return;
          e.preventDefault();
          if (dropCol !== c) setDropCol(c);
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (dragCol) setPrefs({ ...prefs, order: moveGuestTableCol(prefs.order, dragCol, c) });
          setDragCol(null);
          setDropCol(null);
        }}
        className={`${c === "name" && pinName ? STICKY_NAME_HEAD : th} group/th cursor-grab ${
          c === "name" ? "text-left" : "text-center"
        } ${dragCol === c ? "opacity-50" : ""} ${indicator}`}
      >
        <span className={`inline-flex items-center gap-1 ${c === "name" ? "" : "justify-center"}`}>
          <GripVertical
            size={11}
            aria-hidden
            className="shrink-0 opacity-0 transition-opacity group-hover/th:opacity-60"
          />
          {sort ? sortableHeader(sort, label) : label}
          {c === "name" && (
            <button
              type="button"
              onClick={() => setPrefs({ ...prefs, pinName: !pinName })}
              aria-pressed={pinName}
              aria-label={t(pinName ? "guests.table_unpin_name" : "guests.table_pin_name")}
              title={t(pinName ? "guests.table_unpin_name" : "guests.table_pin_name")}
              className={`ml-1 rounded p-0.5 transition hover:text-ink-900 dark:hover:text-paper-50 ${
                pinName
                  ? "text-ink-700 dark:text-paper-100"
                  : "opacity-0 group-hover/th:opacity-60 focus-visible:opacity-100"
              }`}
            >
              {pinName ? <Pin size={11} aria-hidden /> : <PinOff size={11} aria-hidden />}
            </button>
          )}
        </span>
      </th>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex min-h-9 items-center justify-between gap-3">
        <div className="min-w-0">{summary}</div>
        <GuestTableColumnsMenu
          prefs={prefs}
          onChange={setPrefs}
          available={available}
          autoHidden={autoHidden}
        />
      </div>
      {/* `relative` is load-bearing: without a positioned scroller, the
          absolutely-positioned sr-only labels in the header cells anchor to
          something outside it, escape the clip and widen the whole page
          (25px at 360px wide, 152px on a desktop). */}
      <div className="card relative overflow-x-auto p-0">
        <HouseholdDatalist households={households} />
        <table className="w-full min-w-[920px] border-collapse text-sm">
          <thead>
            <tr>
              {cols.map(header)}
              <th className={th} scope="col">
                <span className="sr-only">{t("guests.table_col_actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {guests.map((g, i) => (
              <GuestTableRow
                key={g.id}
                cols={cols}
                pinName={pinName}
                guest={g}
                /* Alternating row tint, Excel-style, so the eye can track one
                   row across the grid on wide screens. */
                zebra={i % 2 === 1}
                householdLabel={
                  g.household_id != null ? (householdLabelById.get(g.household_id) ?? null) : null
                }
                households={households}
                mealMenu={mealMenu}
                onUpdateGuest={onUpdateGuest}
                onChangeGroup={onChangeGroup}
                onChangeCertainty={onChangeCertainty}
                onChangeHousehold={onChangeHousehold}
                onRenameHousehold={onRenameHousehold}
                onEditGuest={onEditGuest}
                onDeleteGuest={onDeleteGuest}
                onToggleGuestInvited={onToggleGuestInvited}
              />
            ))}
            {/* Always-present blank row so a guest can be added inline without
                opening the drawer. */}
            <GuestTableNewRow
              cols={cols}
              pinName={pinName}
              guests={allGuests}
              households={households}
              onCreateGuest={onCreateGuest}
            />
          </tbody>
        </table>
      </div>
    </div>
  );
}

function GuestTableRow({
  cols,
  pinName,
  guest: g,
  zebra = false,
  householdLabel,
  households,
  mealMenu,
  onUpdateGuest,
  onChangeGroup,
  onChangeCertainty,
  onChangeHousehold,
  onRenameHousehold,
  onEditGuest,
  onDeleteGuest,
  onToggleGuestInvited,
}: {
  cols: GuestTableCol[];
  pinName: boolean;
  guest: Guest;
  zebra?: boolean;
  householdLabel: string | null;
  households: Household[];
  mealMenu: MealMenu | null;
  onUpdateGuest: (g: Guest, patch: Partial<Guest>) => void | Promise<void>;
  onChangeGroup: (g: Guest, tag: GuestGroupTag) => void | Promise<void>;
  onChangeCertainty: (g: Guest, c: GuestCertainty) => void | Promise<void>;
  onChangeHousehold: (
    g: Guest,
    target: { household_id: number } | { new_household_label: string },
  ) => void | Promise<void>;
  onRenameHousehold: (id: number, label: string) => void | Promise<void>;
  onEditGuest: (g: Guest) => void;
  onDeleteGuest: (id: number) => unknown;
  onToggleGuestInvited: (g: Guest) => void | Promise<void>;
}) {
  const { t } = useT();
  const dietary = parseDietaryTags(g.dietary);

  function toggleDietaryTag(tag: DietaryTag) {
    const next = new Set(dietary.tags);
    if (next.has(tag)) next.delete(tag);
    else next.add(tag);
    void onUpdateGuest(g, { dietary: buildDietary(next, dietary.remainder) });
  }

  function cell(c: GuestTableCol): ReactNode {
    switch (c) {
      case "name":
        return (
          <td
            key={c}
            className={`${CELL} max-w-[16rem] ${
              pinName ? `${STICKY_NAME_BODY} ${zebra ? STICKY_NAME_ZEBRA : ""}` : ""
            }`}
          >
            <span className="flex items-center gap-1.5">
              <PartnerRoleIcon role={g.partner_role} />
              <KindIcon kind={g.kind} />
              <SupplierIcon show={g.is_supplier} />
              <PlusOneBadge show={g.is_plus_one} />
              <NameCell
                name={g.full_name}
                onChange={(v) => void onUpdateGuest(g, { full_name: v })}
              />
            </span>
          </td>
        );
      case "kind":
        return (
          <td key={c} className={`${CELL} text-center`}>
            {/* A +1 and a supplier are their own type in the guest drawer, so
                they read here rather than offering an age pick the drawer
                itself would not. */}
            {g.is_plus_one || g.is_supplier ? (
              <span className="text-xs text-ink-600 dark:text-umber-200">
                {t(g.is_supplier ? "guests.kind_supplier" : "guests.kind_plus_one")}
              </span>
            ) : (
              // The age reads as an icon, not a word: the column is narrow
              // and "Felnőtt" clipped to a lone "F". The native select sits
              // invisibly on top, so the picker (with full labels) is intact.
              <span
                className="relative inline-flex h-8 w-11 items-center justify-center rounded text-ink-700 transition-colors focus-within:ring-1 focus-within:ring-inset focus-within:ring-umber-500 active:bg-paper-100 dark:text-paper-50 dark:active:bg-umber-800 [@media(hover:hover)]:hover:bg-paper-100/70 dark:[@media(hover:hover)]:hover:bg-umber-800/50"
                title={t(`guests.kind_${g.kind}`)}
              >
                {g.kind === "adult" ? (
                  <User size={16} strokeWidth={1.75} aria-hidden />
                ) : g.kind === "baby" ? (
                  <Baby size={16} strokeWidth={1.75} aria-hidden />
                ) : (
                  <Cookie size={16} strokeWidth={1.75} aria-hidden />
                )}
                <select
                  className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0"
                  style={{ fontSize: 16 }}
                  value={g.kind}
                  aria-label={`${t("guests.table_col_kind")}: ${t(`guests.kind_${g.kind}`)}`}
                  onChange={(e) => void onUpdateGuest(g, { kind: e.target.value as GuestKind })}
                >
                  <option value="adult">{t("guests.kind_adult")}</option>
                  <option value="child">{t("guests.table_kind_child")}</option>
                  <option value="baby">{t("guests.table_kind_baby")}</option>
                </select>
              </span>
            )}
          </td>
        );
      case "email":
        return (
          <td key={c} className={`${CELL} max-w-[14rem]`}>
            <EmailCell email={g.email} onChange={(v) => void onUpdateGuest(g, { email: v })} />
          </td>
        );
      case "household":
        return (
          <td key={c} className={`${CELL} min-w-[12rem]`}>
            {/* A +1's household is bound to its host server-side, so editing it
                here would silently revert, so show it read-only. Everyone else
                gets the pick-or-type combobox. */}
            {g.is_plus_one ? (
              <span className="text-xs text-ink-600 dark:text-umber-200">
                {householdLabel ?? "–"}
              </span>
            ) : (
              <HouseholdCell
                label={householdLabel}
                householdId={g.household_id}
                households={households}
                onChangeHousehold={(target) => void onChangeHousehold(g, target)}
                onRenameHousehold={(id, label) => void onRenameHousehold(id, label)}
              />
            )}
          </td>
        );
      case "group":
        return (
          <td key={c} className={`${CELL} text-center`}>
            {/* Group is household-canonical on the backend, so this chip edits
                the whole household's tag (title says so), not just this row. */}
            <GroupCellChip
              value={g.group_tag}
              onChange={(v) => void onChangeGroup(g, v)}
              ariaLabel={t("guests.table_col_group")}
              title={g.household_id != null ? t("guests.table_group_household_hint") : undefined}
            />
          </td>
        );
      case "certainty":
        return (
          <td key={c} className={`${CELL} text-center`}>
            <CertaintyCellChip
              value={g.certainty}
              onChange={(v) => void onChangeCertainty(g, v)}
              ariaLabel={t("guests.table_col_certainty")}
            />
          </td>
        );
      case "rsvp":
        return (
          <td key={c} className={`${CELL} text-center`}>
            <RsvpPicker
              value={g.rsvp_status}
              onChange={(v) => void onUpdateGuest(g, { rsvp_status: v })}
              ariaLabel={t("guests.table_col_rsvp")}
              iconOnly
            />
          </td>
        );
      case "meal":
        return (
          <td key={c} className={`${CELL} text-center`}>
            <CellSelect
              value={g.meal_choice ?? ""}
              ariaLabel={t("guests.table_col_meal")}
              onChange={(v) =>
                void onUpdateGuest(g, { meal_choice: v === "" ? null : (v as MealSlotKey) })
              }
              className="[&>select]:text-center"
            >
              <option value="">{t("guests.table_meal_unset")}</option>
              {mealSlots(mealMenu)
                .map((m) => ({ m, label: slotLabel(mealMenu, m, t) }))
                .filter((o) => o.label)
                .map((o) => (
                  <option key={o.m} value={o.m}>
                    {o.label}
                  </option>
                ))}
            </CellSelect>
          </td>
        );
      case "dietary":
        return (
          <td key={c} className={`${CELL} text-center`}>
            <span className="flex items-center justify-center gap-1.5">
              <MealIcons meal={null} dietary={g.dietary} />
              {/* Toggle-select: value stays "", the visible summary lives in
                  the hidden placeholder option, and picking an allergen flips
                  it. */}
              <CellSelect
                value=""
                ariaLabel={t("guests.table_col_dietary")}
                onChange={(v) => toggleDietaryTag(v as DietaryTag)}
                className="min-w-[7rem]"
              >
                <option value="" hidden>
                  {dietary.tags.size > 0
                    ? String(dietary.tags.size)
                    : t("guests.table_dietary_none")}
                </option>
                {DIETARY_TAG_KEYS.map((tag) => (
                  <option key={tag} value={tag}>
                    {dietary.tags.has(tag) ? "✓ " : "  "}
                    {t(`rsvp.tag_${tag}`)}
                  </option>
                ))}
              </CellSelect>
            </span>
          </td>
        );
      case "accommodation":
        return (
          <td key={c} className={`${CELL} text-center`}>
            {/* Drawn rather than native: the native box paints a white fill
                in dark mode, which reads as "ticked" at a glance. Empty is
                an outline only, in both themes. */}
            <span className="relative inline-flex h-4 w-4 align-middle">
              <input
                type="checkbox"
                className="peer h-4 w-4 cursor-pointer appearance-none rounded border border-ink-400 bg-transparent transition-colors checked:border-umber-700 checked:bg-umber-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 focus-visible:ring-offset-1 dark:border-umber-400 dark:checked:border-paper-100 dark:checked:bg-paper-100 dark:focus-visible:ring-paper-100"
                checked={g.accommodation_needed}
                aria-label={t("guests.table_col_accommodation")}
                onChange={(e) => void onUpdateGuest(g, { accommodation_needed: e.target.checked })}
              />
              <Check
                size={12}
                strokeWidth={3}
                aria-hidden
                className="pointer-events-none absolute inset-0 m-auto hidden text-paper-50 peer-checked:block dark:text-umber-900"
              />
            </span>
          </td>
        );
      case "invited":
        return (
          <td key={c} className={`${CELL} text-center`}>
            <InviteChip guest={g} onToggle={() => void onToggleGuestInvited(g)} />
          </td>
        );
    }
  }

  return (
    <tr
      className={`group/row transition-colors hover:bg-paper-100/60 dark:hover:bg-umber-800/40 ${
        zebra ? "bg-paper-100/40 dark:bg-umber-800/25" : ""
      }`}
    >
      {cols.map(cell)}
      <td className={CELL}>
        <span className="flex items-center justify-end gap-1">
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => onEditGuest(g)}
            aria-label={t("guests.edit")}
            title={t("guests.edit")}
          >
            <Pencil size={14} />
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => void onDeleteGuest(g.id)}
            aria-label={t("guests.confirm_delete")}
            title={t("guests.confirm_delete")}
          >
            <Trash2 size={14} />
          </button>
        </span>
      </td>
    </tr>
  );
}

/** Order a household's members so each materialised +1 sits directly under its
 *  host. Primaries keep their natural order; a host's +1 children slot in right
 *  after them. A +1 whose host isn't in this household (rare cross-household
 *  edit) falls back to the tail so it never vanishes. Each row is tagged with
 *  whether it should render as an indented, connected +1. */
function orderHouseholdMembers(members: Guest[]): { guest: Guest; isPlusOne: boolean }[] {
  const present = new Set(members.map((m) => m.id));
  const childrenByParent = new Map<number, Guest[]>();
  for (const g of members) {
    if (g.plus_one_of != null && present.has(g.plus_one_of)) {
      const arr = childrenByParent.get(g.plus_one_of) ?? [];
      arr.push(g);
      childrenByParent.set(g.plus_one_of, arr);
    }
  }
  const out: { guest: Guest; isPlusOne: boolean }[] = [];
  const emitted = new Set<number>();
  for (const g of members) {
    // Children are emitted under their parent below, never on their own pass.
    if (g.plus_one_of != null && present.has(g.plus_one_of)) continue;
    out.push({ guest: g, isPlusOne: false });
    emitted.add(g.id);
    for (const child of childrenByParent.get(g.id) ?? []) {
      out.push({ guest: child, isPlusOne: true });
      emitted.add(child.id);
    }
  }
  // Safety net: a +1 whose host left the household still shows, at the tail.
  for (const g of members) {
    if (!emitted.has(g.id)) out.push({ guest: g, isPlusOne: g.plus_one_of != null });
  }
  return out;
}

/** Print + delete on a household member row. Nine red bins down a list read
 *  as nine warnings, and on a phone the two extra taps squeezed every name to
 *  an ellipsis, so: gone below `sm` (both live in the edit drawer's footer),
 *  and on a hover-capable pointer they surface with the row. A touch tablet
 *  has no hover, so the media query keeps them visible there. */
const ROW_SECONDARY_ACTION =
  "hidden h-8 w-8 items-center justify-center rounded-md transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:opacity-100 sm:inline-flex [@media(hover:hover)]:sm:opacity-0 [@media(hover:hover)]:sm:group-hover/guest:opacity-100 [@media(hover:hover)]:sm:group-focus-within/guest:opacity-100";

function HouseholdCard({
  household,
  members,
  coupleSlug,
  reorderable = false,
  onGripPointerDown,
  collapsed,
  onToggleCollapsed,
  highlightGuest,
  onCopyShare,
  onAddMember,
  onEditGuest,
  onDeleteGuest,
  onDeleteHousehold,
  onRenameHousehold,
  onChangeGroup,
  onToggleAccommodation,
  onToggleGuestInvited,
  onPrintPlaceCard,
  onUpdateGuest,
}: {
  household: Household;
  members: Guest[];
  coupleSlug: string | null;
  /** When true the card shows a drag handle and the parent wrapper handles the
   *  native drag-to-reorder lifecycle (default household sort only). */
  reorderable?: boolean;
  /** Arms the parent wrapper's `draggable` on grip press so the rest of the
   *  card (rename input, action buttons) stays interactive. */
  onGripPointerDown?: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  /** When a guest-level filter (RSVP / invited / accommodation) is active
   *  alongside the grouped household view, this marks which member rows are
   *  the ones that made the household match — so the family stays together
   *  on screen but the couple can still see at a glance who triggered it. */
  highlightGuest?: (g: Guest) => boolean;
  onCopyShare: () => void;
  onAddMember: () => void;
  onEditGuest: (g: Guest) => void;
  onDeleteGuest: (id: number) => void;
  onDeleteHousehold: () => void;
  onRenameHousehold: (id: number, label: string) => Promise<void>;
  onChangeGroup: (id: number, groupTag: GuestGroupTag) => Promise<void>;
  onToggleAccommodation: (id: number, next: boolean) => Promise<void>;
  onToggleGuestInvited: (g: Guest) => void;
  onPrintPlaceCard: (g: Guest) => void | Promise<void>;
  onUpdateGuest: (g: Guest, patch: Partial<Guest>) => void | Promise<void>;
}) {
  const { t } = useT();
  const isHosts = household.is_couple_household;
  const orderedMembers = useMemo(() => orderHouseholdMembers(members), [members]);
  return (
    /* The couple's own household card swaps the neutral card chrome for
       a thin blush outline + the shared `.stationery-blush` diagonal
       hairline texture on the header (same pattern as the dashboard's
       "date changed" stationery). Reads as the same design language as
       the Crown icon next to each partner's name — elegant, not loud. */
    <div
      className={`card overflow-hidden p-0 ${isHosts ? "!border-ink-900 dark:!border-paper-100/40" : ""}`}
    >
      <header
        /* `items-start md:items-center` keeps the action-icon cluster
         *  pinned to the top-right of the card on mobile (where the
         *  metadata column wraps to multiple rows below it) while the
         *  desktop layout — metadata on a single grid row alongside
         *  the icons — stays vertically centered. `flex-nowrap` is the
         *  load-bearing change: the prior `flex-wrap` + `basis-full`
         *  on the metadata block pushed the icons onto their own row
         *  below the metadata, which is exactly what the user flagged. */
        className={`flex flex-nowrap items-start justify-between gap-2 md:items-center md:gap-3 ${isHosts ? "!bg-umber-800 text-paper-50 dark:!bg-umber-950" : "bg-paper-100/60 dark:bg-umber-700/60"} px-3 py-1.5 md:px-4 md:py-3 ${collapsed ? "" : "border-b border-paper-200 dark:border-umber-700"}`}
      >
        {/* Drag handle — pressing it arms the parent wrapper's native
            draggability so the couple can reorder the list (default sort
            only). `touch-none` keeps a touch-drag from scrolling the page
            instead of grabbing the card. */}
        {reorderable && (
          <button
            type="button"
            onPointerDown={onGripPointerDown}
            className="-ml-1 flex shrink-0 cursor-grab touch-none items-center self-stretch rounded text-ink-300 transition-colors hover:text-ink-600 active:cursor-grabbing dark:text-umber-400 dark:hover:text-paper-100"
            title={t("guests.reorder_drag")}
            aria-label={t("guests.reorder_drag")}
          >
            <GripVertical size={16} aria-hidden />
          </button>
        )}
        {/* Metadata columns: label · group chip · slug · code · invited
            (+ delivered). Fixed-width tracks with `md:col-start-*` force
            every field to the same x across cards so the eye scans down
            the column. On mobile the grid switches to flex-wrap so the
            five fields flow into ~2 rows instead of stacking into 5 —
            the single-column stack used to take half the card vertically
            for just metadata. The couple's own household (bride + groom)
            renders just the label — chip / slug / code / invited cells
            are skipped because the hosts don't check themselves in. */}
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-ink-600 md:grid md:gap-x-6 dark:text-umber-200 md:grid-cols-[minmax(0,1fr)_minmax(0,13rem)_minmax(0,8rem)_max-content_auto]">
          {/* Label grows to fill row 1 so the RSVP code rides the same line,
              pinned right — never wrapping to a row of its own on mobile.
              On desktop the parent is a grid; every cell carries an explicit
              md:col-start-* AND md:row-start-1. The row-start pin is load-
              bearing: DOM order (label, code@col4, chip@col2, slug@col3,
              invited@col5) doesn't match column order, so grid auto-placement
              would otherwise walk the cursor backwards at col2 and bump the
              chip/slug/invited onto a second row. */}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 md:col-start-1 md:row-start-1 md:basis-auto md:flex-none">
            <HouseholdLabelEditor
              household={household}
              count={members.length}
              onSave={(label) => onRenameHousehold(household.id, label)}
              onDark={isHosts}
            />
            {isHosts && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-paper-200/90">
                <Crown size={10} aria-hidden />
                {t("guests.hosts_badge")}
              </span>
            )}
          </div>
          {!isHosts && (
            /* `basis-full` forces this pair onto its own line below the
             * label on mobile — without it, the code's `shrink-0` was
             * stealing width from the flex-1 label div, squeezing a long
             * household name into a column so narrow each word wrapped
             * to its own row. `md:contents` un-wraps it on desktop so
             * the code/chip keep landing in their own grid cells instead
             * of both sitting in whatever cell this div would occupy. */
            <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1 md:contents">
              <span className="shrink-0 font-mono text-sm text-ink-900 tracking-[0.2em] dark:text-paper-50 md:col-start-4 md:row-start-1 md:text-base md:tracking-[0.3em]">
                {household.code}
              </span>
              <div className="min-w-0 max-w-full md:col-start-2 md:row-start-1">
                <HouseholdGroupChip
                  value={household.group_tag}
                  onChange={(g) => onChangeGroup(household.id, g)}
                />
              </div>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 md:gap-1 max-md:[&>button]:h-9 max-md:[&>button]:min-w-9 max-md:[&>button]:justify-center">
          {!isHosts && (
            <>
              <AccommodationToggle
                on={household.rsvp_offers_accommodation}
                onChange={(next) => onToggleAccommodation(household.id, next)}
              />
              <button
                type="button"
                className="btn-ghost btn-sm"
                onClick={onCopyShare}
                disabled={!coupleSlug}
                title={t("guests.household_share_link")}
                aria-label={t("guests.household_share_link")}
              >
                {/* Mobile: icon-only — the full "Share check-in link" string
                    forced the action cluster onto a second row and pushed
                    the chevron under the household label. The icon keeps
                    the affordance at thumb-width without wasting the row. */}
                <Link2 size={14} className="md:hidden" aria-hidden />
                <span className="hidden md:inline">{t("guests.household_share_link")}</span>
              </button>
            </>
          )}
          {members.length === 0 && !isHosts && (
            <button
              type="button"
              className="btn-ghost btn-sm text-blush-700 dark:text-blush-300"
              onClick={onDeleteHousehold}
              title={t("guests.household_remove")}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            type="button"
            className={`btn-ghost btn-sm ${isHosts ? "!text-paper-100 hover:!bg-umber-700 hover:!text-paper-50" : ""}`}
            onClick={onToggleCollapsed}
            aria-expanded={!collapsed}
            aria-label={collapsed ? t("guests.household_expand") : t("guests.household_collapse")}
            title={collapsed ? t("guests.household_expand") : t("guests.household_collapse")}
          >
            <ChevronDown
              size={14}
              aria-hidden
              className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${collapsed ? "" : "rotate-180"}`}
            />
          </button>
        </div>
      </header>

      {/* What this party wrote to the couple when they RSVP'd. Rendered above
        the member rows and OUTSIDE the collapse, because a message nobody
        notices is the same as no message box at all. Quoted rather than
        styled as a field: these are the guest's words, not a data point. */}
      {household.guest_message && (
        <div className="border-t border-paper-200 bg-paper-50 px-3 py-2.5 dark:border-umber-700 dark:bg-umber-800/40">
          <p className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest text-ink-400 dark:text-umber-400">
            <MessageSquareQuote size={12} aria-hidden />
            {t("guests.household_guest_message")}
          </p>
          <p className="whitespace-pre-wrap text-sm text-ink-700 dark:text-paper-100">
            {household.guest_message}
          </p>
        </div>
      )}

      {/* Height-animated collapse: the grid track goes from its natural
          content height (`1fr`) to `0fr`, and the `overflow-hidden` on the
          single grid child clips whatever doesn't fit. This needs no JS
          measuring of scrollHeight — the browser interpolates the fr unit
          against the content's own intrinsic size — and it needs the list to
          stay mounted while collapsed (unlike the old `{!collapsed && ...}`
          guard) so there's something to animate to. Zeroed for free by the
          site-wide `prefers-reduced-motion` rule, which clamps every
          transition-duration to ~0: the row still lands on its new state, it
          just stops travelling. */}
      <div
        className={`grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${collapsed ? "grid-rows-[0fr]" : "grid-rows-[1fr]"}`}
      >
        <ul className="divide-y divide-paper-200 overflow-hidden dark:divide-umber-700">
          {orderedMembers.map(({ guest: g, isPlusOne }) => (
            <li
              key={g.id}
              /* Single non-wrapping row at every viewport — the prior two-
               *  row mobile layout (name on row 1, meal-icons + actions on
               *  row 2 with `pl-[3.75rem]` indent) used twice the height
               *  per guest and visually dis-aligned the action cluster
               *  depending on whether the guest had a meal/dietary icon.
               *  Now: invite-pip → name (with role + kind + meal icons all
               *  inline) → flexible spacer → RSVP badge + edit/print/
               *  delete pinned right. Same layout for every guest.
               *  A materialised +1 is nudged right and gets an L-shaped
               *  hairline connector tying it back up to its host above.
               *  `highlightGuest` (set only while a guest-level filter is
               *  active inside the grouped household view) washes the row
               *  that made this household match, so the family stays
               *  together on screen without hiding why it's here. */
              className={`group/guest flex items-center gap-2 py-2 md:gap-3 md:py-2.5 ${
                isPlusOne ? "relative pl-9 pr-3 md:pl-12 md:pr-4" : "px-3 md:px-4"
              } ${highlightGuest?.(g) ? "bg-sage-50 dark:bg-sage-900/20" : ""}`}
            >
              {isPlusOne && (
                <span
                  aria-hidden
                  /* L-connector: drops from the row's top edge to its middle,
                   *  then turns right (rounded bottom-left corner) toward the
                   *  +1's name — a quiet visual tether to the host above. */
                  className="pointer-events-none absolute left-4 top-0 h-1/2 w-3 rounded-bl-md border-b border-l border-paper-300 dark:border-umber-600 md:left-6"
                />
              )}
              <InviteChip guest={g} onToggle={() => onToggleGuestInvited(g)} />
              {/* On phones the row is the name and its RSVP: the type, role,
               *  supplier and meal glyphs are shown from sm up (the table and the
               *  guest drawer carry the same facts), and the name is table-sized. */}
              <p className="flex min-w-0 flex-1 items-center gap-1 truncate text-xs text-ink-900 sm:text-sm dark:text-paper-50">
                <span className="hidden sm:contents">
                  <PartnerRoleIcon role={g.partner_role} />
                  <KindIcon kind={g.kind} />
                  <SupplierIcon show={g.is_supplier} />
                  <PlusOneBadge show={g.is_plus_one} />
                </span>
                <span className="truncate">{g.full_name}</span>
                <span className="hidden shrink-0 sm:inline-flex">
                  <MealIcons meal={g.meal_choice} dietary={g.dietary} />
                </span>
              </p>
              {/* Action cluster — tight gap, pinned right, identical
               *  position for every guest. `shrink-0` + small icon-buttons
               *  keep them on the same line as the name on phones (44px tall,
               *  40px wide and flush below sm: the most three taps can take
               *  from a 360px row and still leave the name readable); names
               *  that overrun get the ellipsis. */}
              <div className="flex shrink-0 items-center sm:gap-0.5">
                <RsvpPicker
                  value={g.rsvp_status}
                  onChange={(v) => void onUpdateGuest(g, { rsvp_status: v })}
                  ariaLabel={t("guests.table_col_rsvp")}
                />
                <button
                  type="button"
                  className="inline-flex h-11 w-10 items-center justify-center rounded-md text-ink-500 hover:bg-paper-200 hover:text-ink-900 sm:h-8 sm:w-8 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 focus-visible:ring-offset-2 dark:text-umber-300 dark:hover:bg-umber-700 dark:hover:text-paper-50"
                  onClick={() => onEditGuest(g)}
                  aria-label={t("guests.edit")}
                  title={t("guests.edit")}
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`${ROW_SECONDARY_ACTION} text-ink-500 hover:bg-paper-200 hover:text-ink-900 focus-visible:ring-ink-700 dark:text-umber-300 dark:hover:bg-umber-700 dark:hover:text-paper-50`}
                  onClick={() => void onPrintPlaceCard(g)}
                  aria-label={t("guests.print_place_card")}
                  title={t("guests.print_place_card")}
                >
                  <Printer size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`${ROW_SECONDARY_ACTION} text-ink-500 hover:bg-blush-50 hover:text-blush-700 focus-visible:ring-blush-300 dark:text-umber-300 dark:hover:bg-blush-400/15 dark:hover:text-blush-300`}
                  onClick={() => onDeleteGuest(g.id)}
                  aria-label={t("guests.delete")}
                  title={t("guests.delete")}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </div>
            </li>
          ))}
          {!isHosts && (
            <li className="px-4 py-2.5">
              <button
                type="button"
                className="btn-ghost btn-sm w-full justify-start"
                onClick={onAddMember}
              >
                <UserPlus size={14} /> {t("guests.household_add_member")}
              </button>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

/** Bulk collapse/expand for every household currently in view (whichever
 *  list handed it `householdIds` — a single grouped section's list stays
 *  independent of this button, since it can only see the whole list). Reads
 *  as "Collapse all" until every visible card is already collapsed, then
 *  flips to "Expand all" — never a static label that stops matching what a
 *  second click would do. */
function CollapseAllButton({
  householdIds,
  collapsedHouseholds,
  onSetCollapsed,
}: {
  householdIds: number[];
  collapsedHouseholds: Set<number>;
  onSetCollapsed: (ids: number[], collapsed: boolean) => void;
}) {
  const { t } = useT();
  const allCollapsed =
    householdIds.length > 0 && householdIds.every((id) => collapsedHouseholds.has(id));
  const label = allCollapsed ? t("guests.expand_all") : t("guests.collapse_all");
  return (
    <button
      type="button"
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-paper-300 bg-white text-ink-600 transition-all hover:border-paper-400 hover:text-ink-900 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-400 dark:border-umber-700 dark:bg-umber-800 dark:text-paper-200 dark:hover:border-umber-600"
      onClick={() => onSetCollapsed(householdIds, !allCollapsed)}
      aria-label={label}
      title={label}
    >
      {allCollapsed ? (
        <ChevronsUpDown size={14} aria-hidden />
      ) : (
        <ChevronsDownUp size={14} aria-hidden />
      )}
    </button>
  );
}

/**
 * Compact "Check-in: ANDORSARI · + 8-character code" trigger, sized to sit
 * inline in the header row (between the stat counters and the toolbar)
 * rather than on its own full-width row. Collapsed by default — first-time
 * visitors get the airport concept at a glance without the page being
 * top-heavy. Click expands `CheckinPanel` below the header for slug display
 * + URL hint + the household-grouping reminder.
 */
function CheckinTrigger({
  expanded,
  onToggle,
}: {
  couple: Couple;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { t } = useT();
  // Just the word: the code and the "+ 8 characters" hint live in the panel
  // it opens, next to the guide, where they mean something.
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      aria-label={expanded ? t("guests.checkin_pill_hide") : t("guests.checkin_pill_show")}
      className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold uppercase tracking-wider transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-400 ${
        expanded
          ? "border-umber-900 bg-umber-900 text-paper-50 dark:border-paper-100 dark:bg-paper-100 dark:text-umber-900"
          : "border-paper-300 bg-white text-ink-700 hover:border-paper-400 hover:text-ink-900 dark:border-umber-700 dark:bg-umber-800 dark:text-paper-100 dark:hover:border-umber-600"
      }`}
    >
      {t("guests.checkin_pill_lead")}
      <ChevronDown
        size={14}
        aria-hidden
        className={`transition-transform duration-300 ${expanded ? "rotate-180" : ""}`}
      />
    </button>
  );
}

/** The expanded detail card `CheckinTrigger` opens: the shareable check-in
 *  URL + the household-grouping reminder. Rendered full-width below the
 *  header row, since the trigger itself now lives in a width-constrained
 *  slot between the stats and the toolbar. */
type CheckinStepKey = "households" | "menu" | "sent" | "answers";

function CheckinPanel({
  couple,
  done,
  onAddGuest,
  onOpenMeals,
  onSendInvites,
}: {
  couple: Couple;
  /** Which steps the list itself already proves are done, so the guide
   *  ticks along with the couple instead of repeating the same five lines. */
  done: Record<CheckinStepKey, boolean>;
  onAddGuest: () => void;
  onOpenMeals: () => void;
  onSendInvites: () => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const steps: { key: CheckinStepKey | "done"; action?: { label: string; run: () => void } }[] = [
    { key: "households", action: { label: t("guests.add"), run: onAddGuest } },
    { key: "menu", action: { label: t("guests.meals_button"), run: onOpenMeals } },
    { key: "sent", action: { label: t("guests.invite_send"), run: onSendInvites } },
    { key: "answers" },
    { key: "done" },
  ];
  const allDone = done.households && done.menu && done.sent && done.answers;
  const isDone = (k: CheckinStepKey | "done") => (k === "done" ? allDone : done[k]);
  // General check-in link: the couple identifier pre-filled, no household code.
  // The couple can open it to preview, or share it so guests land straight on
  // /rsvp with the couple field done and only their own code left to type.
  const generalUrl =
    typeof window !== "undefined" && couple.slug
      ? `${window.location.origin}/rsvp?couple=${encodeURIComponent(couple.slug)}`
      : null;

  async function copyGeneralLink() {
    if (!generalUrl) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no_clipboard");
      await navigator.clipboard.writeText(generalUrl);
      toast.success(t("guests.checkin_link_copied"));
    } catch {
      toast.error(t("common.error_generic"));
    }
  }
  // The slug is read-only — it's pre-printed on invites + the public RSVP
  // page, so changing it after the fact would orphan everything in
  // circulation. The pre-existing PATCH /api/couples/slug endpoint stays
  // for back-compat / future "rename with full confirm" UI.

  return (
    <div className="space-y-4 overflow-hidden rounded-2xl border border-paper-300 bg-white px-4 py-4 dark:border-umber-700 dark:bg-umber-800">
      <div>
        <p className="mb-3 text-[11px] font-medium uppercase tracking-wider text-ink-500 dark:text-umber-300">
          {t("guests.checkin_guide_title")}
        </p>
        <ol className="grid gap-3 sm:grid-cols-5 sm:gap-4">
          {steps.map((step, i) => {
            const ok = isDone(step.key);
            return (
              <li key={step.key} className="flex gap-3 sm:flex-col sm:gap-2">
                {/* The steps are a sequence, not a menu: a hairline with an
                    arrowhead runs from each number to the next one, across
                    on desktop and down the rail on mobile. */}
                <div className="flex shrink-0 flex-col items-center gap-1 sm:flex-row sm:gap-2">
                  <span
                    aria-hidden
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                      ok
                        ? "bg-sage-500 text-white dark:bg-sage-400 dark:text-umber-900"
                        : "border border-paper-300 text-ink-600 dark:border-umber-600 dark:text-paper-200"
                    }`}
                  >
                    {ok ? <Check size={14} strokeWidth={3} /> : i + 1}
                  </span>
                  {i < steps.length - 1 && (
                    <span
                      aria-hidden
                      className={`flex flex-1 flex-col items-center sm:flex-row ${
                        ok
                          ? "text-sage-500 dark:text-sage-400"
                          : "text-paper-400 dark:text-umber-600"
                      }`}
                    >
                      <span className="w-px flex-1 bg-current sm:h-px sm:w-auto" />
                      <ArrowRight
                        size={14}
                        strokeWidth={1.5}
                        className="-mt-1 shrink-0 rotate-90 sm:-ml-1.5 sm:mt-0 sm:rotate-0"
                      />
                    </span>
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink-900 dark:text-paper-50">
                    {t(`guests.checkin_step_${step.key}_title`)}
                  </p>
                  <p className="mt-0.5 text-xs leading-snug text-ink-500 dark:text-umber-300">
                    {t(`guests.checkin_step_${step.key}_body`)}
                  </p>
                  {step.action && !ok && (
                    <button
                      type="button"
                      onClick={step.action.run}
                      className="mt-1.5 text-xs font-medium text-ink-900 underline decoration-paper-400 underline-offset-2 hover:decoration-ink-900 dark:text-paper-50 dark:decoration-umber-500 dark:hover:decoration-paper-50"
                    >
                      {step.action.label}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      {generalUrl ? (
        // One focused card: the shareable link is the whole point here.
        // The identifier rides along as a locked chip (its rationale on
        // hover) instead of a second, redundant block.
        <div className="rounded-xl border border-paper-200 bg-paper-50 p-4 dark:border-umber-700 dark:bg-umber-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-medium uppercase tracking-wider text-ink-500 dark:text-umber-300">
              {t("guests.checkin_open_title")}
            </p>
            <span
              title={t("guests.couple_slug_help_locked")}
              className="inline-flex items-center gap-1 rounded-full bg-paper-100 px-2 py-0.5 font-mono text-xs uppercase tracking-[0.2em] text-ink-700 dark:bg-umber-700 dark:text-paper-100"
            >
              <Lock size={11} aria-hidden /> {couple.slug ?? "-"}
            </span>
          </div>

          {/* The link reads as a real input field: a bordered well with an
                  inline copy affordance on the right, the way every "share
                  link" surface does it. On desktop the whole control collapses
                  to a single row so it stays compact; it stacks only on mobile. */}
          <div className="mt-2.5 flex flex-col gap-2 sm:flex-row sm:items-stretch">
            <div className="flex min-w-0 flex-1 items-center rounded-lg border border-paper-300 bg-paper-100/60 px-3 py-2 dark:border-umber-600 dark:bg-umber-700/50">
              <span className="truncate font-mono text-sm text-ink-900 dark:text-paper-50">
                {generalUrl.replace(/^https?:\/\//, "")}
              </span>
            </div>
            <button
              type="button"
              onClick={copyGeneralLink}
              aria-label={t("guests.checkin_copy_link")}
              title={t("guests.checkin_copy_link")}
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-paper-300 px-3 text-sm text-ink-600 transition-colors hover:bg-paper-100 dark:border-umber-600 dark:text-umber-200 dark:hover:bg-umber-700 sm:h-auto sm:w-9 sm:px-0"
            >
              <ClipboardCopy size={15} aria-hidden="true" />
              <span className="sm:hidden">{t("guests.checkin_copy_link")}</span>
            </button>
            <a
              href={generalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-outline btn-sm shrink-0 justify-center sm:w-auto"
            >
              <Link2 size={14} aria-hidden="true" /> {t("guests.checkin_open_rsvp")}
            </a>
          </div>

          <p className="mt-2.5 text-xs text-ink-500 dark:text-umber-300">
            {t("guests.checkin_open_help")}
          </p>
        </div>
      ) : (
        <p className="text-xs text-ink-500 dark:text-umber-300">{t("guests.couple_slug_help")}</p>
      )}
    </div>
  );
}

// One icon per RSVP state, shared by the badge and the inline glyph. Drawn, not
// typed: a text tick or hourglass takes the OS emoji face on some platforms.
function rsvpIcon(status: RsvpStatus) {
  const cls = "h-3.5 w-3.5";
  if (status === "yes") return <Check aria-hidden className={cls} strokeWidth={2} />;
  if (status === "no") return <X aria-hidden className={cls} strokeWidth={2} />;
  if (status === "maybe") return <CircleHelp aria-hidden className={cls} strokeWidth={1.5} />;
  return <Hourglass aria-hidden className={cls} strokeWidth={1.5} />;
}

function RsvpBadge({ status }: { status: RsvpStatus }) {
  const { t } = useT();
  // Glyph + colour together — colour-only badges fail accessibility checks
  // and read as identical to anyone with red/green deficiency. The dashed
  // border distinguishes "pending" (no answer yet) from "maybe" (declared
  // tentative).
  const glyph = rsvpIcon(status);
  // "Yes" pops in emerald — couples scan a household and want the attending
  // guests to be the loudest signal. Other states keep their existing tones.
  const cls =
    status === "yes"
      ? "inline-flex items-center rounded-full border border-emerald-200 bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-400/15 dark:text-emerald-300"
      : status === "no"
        ? "inline-flex items-center rounded-full border border-blush-200 bg-blush-50 px-2 py-0.5 text-xs font-medium text-blush-700 dark:border-blush-400/40 dark:bg-blush-400/15 dark:text-blush-300"
        : status === "maybe"
          ? "inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-300"
          : "badge-paper border border-dashed border-paper-300 dark:border-umber-700";
  const label =
    status === "yes"
      ? t("guests.rsvp_badge_yes")
      : status === "no"
        ? t("guests.rsvp_badge_no")
        : status === "maybe"
          ? t("guests.rsvp_badge_maybe")
          : t("guests.rsvp_badge_pending");
  return (
    <span className={cls} aria-label={label} title={label}>
      <span aria-hidden="true" className="sm:mr-1">
        {glyph}
      </span>
      {/* The glyph + aria-label/title already carry the status on narrow
       *  screens; the spelled-out word only rejoins at sm+. Visible on every
       *  size it used to be, it was the single biggest space cost in the
       *  guest row (a household member's name truncated to a few characters
       *  next to "⌛ Várakozik" plus three action icons on a 390px phone). */}
      <span className="hidden sm:inline">{t(`guests.rsvp_${status}`)}</span>
    </span>
  );
}

type InviteState = "not_invited" | "invited";

function inviteStateOf(g: Guest): InviteState {
  return g.invited_at != null ? "invited" : "not_invited";
}

/**
 * Binary invited toggle — not-invited is an empty outline circle, invited
 * is a green check + a small envelope underneath it. The prior three-state
 * cycle (plus a physically-delivered tier shown as a near-invisible dot)
 * read as unreadable on a phone; the channel detail it tracked now lives on
 * the dedicated Invites pipeline (/app/invites), so this quick-glance chip
 * only ever answers one question: did we invite this guest. Not-invited
 * renders nothing inside the circle on purpose — an empty state should look
 * empty, not carry a placeholder dot nobody can decode.
 */
function InviteChip({ guest, onToggle }: { guest: Guest; onToggle: () => void }) {
  const { t } = useT();
  const invited = inviteStateOf(guest) === "invited";
  const label = invited ? t("guests.invite_state_invited") : t("guests.invite_state_not_invited");
  const nextHint = invited
    ? t("guests.invite_state_cycle_to_clear")
    : t("guests.invite_state_cycle_to_invited");
  const openedAt = guest.invitation_opened_at;
  const openedLabel = openedAt
    ? t("guests.invite_email_opened_at").replace(
        "{date}",
        new Date(openedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      )
    : null;

  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        onClick={onToggle}
        title={`${label}: ${nextHint}`}
        aria-label={`${label}. ${nextHint}`}
        aria-pressed={invited}
        className={`relative inline-flex h-6 w-6 shrink-0 flex-col items-center justify-center rounded-full border transition-colors before:absolute before:-inset-2.5 before:rounded-full before:content-[''] focus:outline-none focus:ring-2 focus:ring-ink-500 focus:ring-offset-1 ${
          invited
            ? "border-sage-300 bg-sage-100 text-sage-700 hover:bg-sage-200 dark:border-sage-400/40 dark:bg-sage-400/15 dark:text-sage-300"
            : "border-paper-300 bg-paper-50 hover:border-ink-300 dark:border-umber-700 dark:bg-umber-800 dark:hover:border-umber-600"
        }`}
      >
        <span className="sr-only">{label}</span>
        {invited && (
          <span key="invited" className="flex animate-tick-pop flex-col items-center">
            <Check size={11} strokeWidth={3} aria-hidden="true" />
            <Mail size={8} strokeWidth={2.5} aria-hidden="true" className="-mt-0.5" />
          </span>
        )}
      </button>
      {openedLabel && (
        <span title={openedLabel}>
          <Eye
            size={11}
            strokeWidth={2}
            aria-label={openedLabel}
            className="text-ink-400 dark:text-umber-400"
          />
        </span>
      )}
    </span>
  );
}

/**
 * Inline-editable household label. Click to enter edit mode; blur or Enter
 * commits via the parent-supplied save callback. Escape reverts. The (N)
 * member count stays visible across modes so the row reads consistently.
 */
function HouseholdLabelEditor({
  household,
  count,
  onSave,
  onDark = false,
}: {
  household: Household;
  count: number;
  onSave: (label: string) => Promise<void>;
  /** True on the hosts' dark chocolate header — flips the label + count
   *  text to a light tone so it reads on the dark bar. */
  onDark?: boolean;
}) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(household.label);

  function commit() {
    setEditing(false);
    const trimmed = draft.trim();
    if (!trimmed || trimmed === household.label) {
      setDraft(household.label);
      return;
    }
    void onSave(trimmed);
  }

  if (editing) {
    return (
      <div className="flex items-baseline gap-2">
        <input
          autoFocus
          className="input flex-1 text-base font-medium sm:text-sm"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              setDraft(household.label);
              setEditing(false);
            }
          }}
          maxLength={200}
        />
        <span className="text-sm font-normal text-ink-500 dark:text-umber-300">({count})</span>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => {
        setDraft(household.label);
        setEditing(true);
      }}
      aria-label={t("guests.household_label")}
      /* Plain text flow, not a flex row: a flex sibling for the count
       * forced the label into its own narrow column whenever space was
       * tight, so long names wrapped one word per line instead of
       * reflowing like a normal paragraph. `break-words` still guards
       * the pathological case of one long unbroken token. */
      className={`max-w-full break-words rounded text-left text-sm font-semibold sm:text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink-400 dark:focus-visible:outline-umber-600 ${
        onDark
          ? "text-paper-50 hover:text-paper-200"
          : "text-ink-900 hover:text-ink-700 dark:text-paper-50 dark:hover:text-paper-100"
      }`}
    >
      {household.label}{" "}
      <span
        className={`text-sm font-normal ${onDark ? "text-paper-200/80" : "text-ink-500 dark:text-umber-300"}`}
      >
        ({count})
      </span>
    </button>
  );
}

/**
 * Tiny inline icon next to a member's name in the household card. Adults get
 * nothing (default), babies get the swaddled-baby icon, children get a
 * cookie — recognizable kid affordance and the only lucide icon that reads
 * unambiguously as "child" without crossing into condescending territory.
 */
function KindIcon({ kind }: { kind: GuestKind }) {
  const { t } = useT();
  if (kind === "adult") return null;
  const Icon = kind === "baby" ? Baby : Cookie;
  const label = t(`guests.kind_${kind}`);
  return (
    <Icon size={14} aria-label={label} className="shrink-0 text-blush-700 dark:text-blush-300" />
  );
}

/** Briefcase glyph next to a guest who's tagged as a supplier (DJ,
 *  photographer, ...). Renders nothing for regular guests. */
function SupplierIcon({ show }: { show: boolean | undefined }) {
  const { t } = useT();
  if (!show) return null;
  return (
    <Briefcase
      size={13}
      aria-label={t("guests.supplier_badge")}
      className="shrink-0 text-umber-600 dark:text-umber-300"
    />
  );
}

/** "+1" chip next to a guest auto-created from someone's plus-one, so the
 *  couple can tell materialised plus-ones apart from primary guests. */
function PlusOneBadge({ show }: { show: boolean | undefined }) {
  const { t } = useT();
  if (!show) return null;
  return (
    <span
      title={t("guests.plus_one_badge")}
      aria-label={t("guests.plus_one_badge")}
      className="shrink-0 rounded-full border border-paper-300 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-ink-600 dark:border-umber-700 dark:text-paper-100"
    >
      +1
    </span>
  );
}

/** Inline royalty glyph next to the bride / groom rows so the couple can
 *  spot themselves at a glance. Bride gets the Gem (kept in sync with the
 *  `her_family` group icon — diamond for the bride side); groom keeps the
 *  Crown. Title doubles as tooltip + a11y label. Renders nothing for
 *  regular guests. */
function PartnerRoleIcon({ role }: { role: "bride" | "groom" | null }) {
  const { t } = useT();
  if (!role) return null;
  const label = t(`guests.partner_role_${role}`);
  const Icon = role === "bride" ? Gem : Crown;
  return (
    <span title={label} className="inline-flex shrink-0">
      <Icon size={14} aria-label={label} className="text-umber-600 dark:text-umber-300" />
    </span>
  );
}

/**
 * Inline icons summarising dietary attributes next to the guest's name:
 * Leaf for vegetarian / vegan, Fish for the fish meal, Wheat when the
 * guest left free-text dietary notes (allergies). The tooltip shows the
 * full free-text so couples can scan a row at a glance.
 */
/**
 * Decode the round-tripped dietary tags the RSVP form encodes into the
 * free-text `dietary` column (e.g. "laktóz-érzékeny, gluténmentes") so the
 * admin list can show the right icon per allergen — Milk for lactose,
 * Wheat for gluten, Nut for nut allergies. Any remaining free text is
 * surfaced via a fallback Wheat icon with the full string as a tooltip.
 */
// `[^,;\s]*` after the keyword so we devour the whole compound word — JS
// `\w` and `\b` don't include accented chars, so the old `[\w-]*\b/i` only
// matched the ASCII prefix and left `"-érzékeny"` (or `"mentes"`) behind
// as residue, which then triggered the fallback Wheat icon as "unknown
// free-text dietary". Stop only at separators so we never bleed into the
// next tag.
type DietaryTag = "lactose" | "milk_protein" | "gluten" | "nut" | "egg" | "fish_shellfish";
const DIETARY_TAG_KEYS: DietaryTag[] = [
  "milk_protein",
  "lactose",
  "gluten",
  "nut",
  "egg",
  "fish_shellfish",
];

// Run order matters: milk_protein BEFORE lactose so the "tejfehérje-allergia"
// token isn't shortened to "tej" + bare lactose hit. (See HouseholdRsvpForm
// for the matching producer side — the two files must stay in lock-step.)
const DIETARY_DETECTORS: { kind: DietaryTag; re: RegExp }[] = [
  { kind: "milk_protein", re: /(?:tejfehérje|tejfeherje|milk[- ]?protein|casein|kazein)[^,;\s]*/i },
  { kind: "lactose", re: /(?:laktóz|lactose)[^,;\s]*/i },
  { kind: "gluten", re: /(?:glutén|gluten)[^,;\s]*/i },
  { kind: "nut", re: /(?:mogyoró|peanut|nut[- ]?aller)[^,;\s]*/i },
  { kind: "egg", re: /(?:tojás|tojas|egg[- ]?aller|egg)[^,;\s]*/i },
  {
    kind: "fish_shellfish",
    re: /(?:hal-tengeri|hal[- ]?aller|tengeri[- ]?herkenty|shellfish|seafood|crustacean)[^,;\s]*/i,
  },
];

// Stored tokens — must match what HouseholdRsvpForm writes so chips round-trip
// no matter which side last edited the row.
const DIETARY_TOKEN: Record<DietaryTag, string> = {
  lactose: "laktóz-érzékeny",
  milk_protein: "tejfehérje-allergia",
  gluten: "gluténmentes",
  nut: "mogyoró-allergia",
  egg: "tojás-allergia",
  fish_shellfish: "hal-tengeri-allergia",
};

// Semantic colour family per allergen — kept in lock-step with the public
// RSVP form's DIETARY_TONE tables. Lactose + milk-protein share the dairy
// (sky) palette and are differentiated by icon: plain Milk for lactose,
// Milk + Atom composite for milk-protein.
type DietaryTone = "dairy" | "wheat" | "nut" | "egg" | "seafood";

const DIETARY_TAG_TONE: Record<DietaryTag, DietaryTone> = {
  milk_protein: "dairy",
  lactose: "dairy",
  gluten: "wheat",
  nut: "nut",
  egg: "egg",
  fish_shellfish: "seafood",
};

const DIETARY_TONE_ACTIVE: Record<DietaryTone, string> = {
  dairy:
    "border-2 border-sky-600 bg-sky-600 text-white dark:border-sky-400 dark:bg-sky-500 dark:text-umber-900",
  wheat:
    "border-2 border-amber-600 bg-amber-600 text-white dark:border-amber-400 dark:bg-amber-500 dark:text-umber-900",
  nut: "border-2 border-orange-700 bg-orange-700 text-white dark:border-orange-400 dark:bg-orange-500 dark:text-umber-900",
  egg: "border-2 border-yellow-500 bg-yellow-500 text-umber-900 dark:border-yellow-400 dark:bg-yellow-400 dark:text-umber-900",
  seafood:
    "border-2 border-cyan-700 bg-cyan-700 text-white dark:border-cyan-400 dark:bg-cyan-500 dark:text-umber-900",
};

const DIETARY_TONE_IDLE: Record<DietaryTone, string> = {
  dairy:
    "border border-sky-300 bg-sky-50 text-sky-800 hover:border-sky-500 dark:border-sky-400/40 dark:bg-sky-400/10 dark:text-sky-300 dark:hover:border-sky-400/70",
  wheat:
    "border border-amber-300 bg-amber-50 text-amber-800 hover:border-amber-500 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-300 dark:hover:border-amber-400/70",
  nut: "border border-orange-300 bg-orange-50 text-orange-800 hover:border-orange-500 dark:border-orange-400/40 dark:bg-orange-400/10 dark:text-orange-300 dark:hover:border-orange-400/70",
  egg: "border border-yellow-300 bg-yellow-50 text-yellow-800 hover:border-yellow-500 dark:border-yellow-400/40 dark:bg-yellow-400/10 dark:text-yellow-300 dark:hover:border-yellow-400/70",
  seafood:
    "border border-cyan-300 bg-cyan-50 text-cyan-800 hover:border-cyan-500 dark:border-cyan-400/40 dark:bg-cyan-400/10 dark:text-cyan-300 dark:hover:border-cyan-400/70",
};

function DietaryTagIcon({ tag }: { tag: DietaryTag }) {
  switch (tag) {
    case "milk_protein":
      return (
        <span className="inline-flex shrink-0 items-center">
          <Milk size={14} aria-hidden />
          <Atom size={10} aria-hidden className="-ml-1 self-start" />
        </span>
      );
    case "lactose":
      return <Milk size={14} aria-hidden />;
    case "gluten":
      return <Wheat size={14} aria-hidden />;
    case "nut":
      return <Nut size={14} aria-hidden />;
    case "egg":
      return <Egg size={14} aria-hidden />;
    case "fish_shellfish":
      return <Shell size={14} aria-hidden />;
  }
}

function buildDietary(tags: Set<DietaryTag>, free: string): string | null {
  const parts: string[] = [];
  for (const tag of DIETARY_TAG_KEYS) {
    if (tags.has(tag)) parts.push(DIETARY_TOKEN[tag]);
  }
  const f = free.trim();
  if (f) parts.push(f);
  const joined = parts.join(", ");
  return joined || null;
}

function parseDietaryTags(dietary: string | null): {
  tags: Set<DietaryTag>;
  remainder: string;
} {
  const tags = new Set<DietaryTag>();
  let rest = (dietary ?? "").trim();
  if (!rest) return { tags, remainder: "" };
  for (const det of DIETARY_DETECTORS) {
    if (det.re.test(rest)) {
      tags.add(det.kind);
      rest = rest.replace(det.re, "");
    }
  }
  rest = rest
    .replace(/\s*[,;]\s*[,;]+/g, ", ")
    .replace(/^[\s,;]+|[\s,;]+$/g, "")
    .trim();
  return { tags, remainder: rest };
}

function MealIcons({ meal, dietary }: { meal: MealSlotKey | null; dietary: string | null }) {
  const { t } = useT();
  const veg = meal === "vegetarian" || meal === "vegan";
  const fish = meal === "fish";
  const { tags, remainder } = parseDietaryTags(dietary);
  if (!veg && !fish && tags.size === 0 && !remainder) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-blush-700 dark:text-blush-300">
      {veg && (
        <Leaf
          size={14}
          aria-label={t(meal === "vegan" ? "guests.meal_vegan" : "guests.meal_vegetarian")}
        />
      )}
      {fish && <Fish size={14} aria-label={t("guests.meal_fish")} />}
      {tags.has("milk_protein") && (
        <span title={t("rsvp.tag_milk_protein")} className="inline-flex items-center">
          <Milk size={14} aria-label={t("rsvp.tag_milk_protein")} />
          <Atom size={10} aria-hidden className="-ml-1 self-start" />
        </span>
      )}
      {tags.has("lactose") && (
        <span title={t("rsvp.tag_lactose")} className="inline-flex">
          <Milk size={14} aria-label={t("rsvp.tag_lactose")} />
        </span>
      )}
      {tags.has("gluten") && (
        <span title={t("rsvp.tag_gluten")} className="inline-flex">
          <Wheat size={14} aria-label={t("rsvp.tag_gluten")} />
        </span>
      )}
      {tags.has("nut") && (
        <span title={t("rsvp.tag_nut")} className="inline-flex">
          <Nut size={14} aria-label={t("rsvp.tag_nut")} />
        </span>
      )}
      {tags.has("egg") && (
        <span title={t("rsvp.tag_egg")} className="inline-flex">
          <Egg size={14} aria-label={t("rsvp.tag_egg")} />
        </span>
      )}
      {tags.has("fish_shellfish") && (
        <span title={t("rsvp.tag_fish_shellfish")} className="inline-flex">
          <Shell size={14} aria-label={t("rsvp.tag_fish_shellfish")} />
        </span>
      )}
      {remainder && (
        <span title={remainder} className="inline-flex">
          <Wheat size={14} aria-label={t("guests.allergies")} />
        </span>
      )}
    </span>
  );
}

function GuestDrawer({
  init,
  households,
  guests,
  couple,
  onClose,
  onSaved,
  onDelete,
  onPrintPlaceCard,
}: {
  init: DrawerInit;
  households: Household[];
  /** Full guest roster, used by the "new household" input to suggest existing
   *  households (by label) and existing guests (by name) — clicking a hit
   *  switches the mode to "existing" and attaches the new guest there. */
  guests: Guest[];
  /** The current couple workspace. The "needs accommodation?" checkbox is
   *  now gated by the selected household's `rsvp_offers_accommodation`
   *  flag (the toggle moved off `couples` in May 2026), but we keep the
   *  prop so future drawer surfaces can still read couple-scoped fields
   *  without a refactor. Null briefly during initial load. */
  couple: Couple | null;
  onClose: () => void;
  onSaved: () => void;
  /** Row-level print + delete are hidden on phones; these are their home
   *  there, and a second route everywhere else. Existing guests only. */
  onDelete: (g: Guest) => void | Promise<void>;
  onPrintPlaceCard: (g: Guest) => void | Promise<void>;
}) {
  const { t, locale } = useT();
  const guest = init.guest;

  // Default-collapse the "filled by the guest via RSVP" block for new guests
  // so the couple doesn't feel obligated to fill in answers that belong to the
  // guest's own RSVP submission. Expand it automatically when editing an
  // existing guest who already has any of these fields populated, so the
  // couple sees what's already there without an extra click.
  const guestSectionHasData =
    guest != null &&
    (guest.rsvp_status !== "pending" ||
      guest.meal_choice !== null ||
      (guest.dietary !== null && guest.dietary.trim() !== "") ||
      guest.accommodation_needed ||
      (guest.song_request !== null && guest.song_request.trim() !== "") ||
      (guest.notes !== null && guest.notes.trim() !== ""));
  const [rsvpSectionExpanded, setRsvpSectionExpanded] = useState(guestSectionHasData);

  // Adding straight into the couple's "Suppliers" (Szolgáltatók) household —
  // via that card's "Add a member" button — pre-selects RSVP "yes": booked
  // vendors count as sure participants, not invitees waiting to reply. The
  // backend enforces the matching is_supplier flag for this group regardless.
  const intoSupplierHousehold =
    guest == null &&
    init.defaultHouseholdId != null &&
    households.some((h) => h.id === init.defaultHouseholdId && h.is_supplier_household);

  const filterGroups = guest == null ? (init.filterGroups ?? []) : [];
  // Several sides filtered: offer just those until the couple asks for all.
  const [showAllGroups, setShowAllGroups] = useState(filterGroups.length < 2);
  const pickerGroups = showAllGroups ? GROUPS : filterGroups;
  const [form, setForm] = useState<Partial<Guest>>(
    guest ?? {
      full_name: "",
      email: null,
      phone: null,
      group_tag: filterGroups[0] ?? "other",
      kind: "adult",
      certainty: "definite",
      rsvp_status: intoSupplierHousehold ? "yes" : "pending",
      meal_choice: null,
      dietary: null,
      accommodation_needed: false,
      song_request: null,
      notes: null,
    },
  );
  // Heads-up only, never a gate (see findDuplicateGuestByName) — recomputed
  // live as the couple types the name, whether adding or renaming.
  const duplicateGuest = useMemo(
    () => findDuplicateGuestByName(guests, form.full_name ?? "", guest?.id),
    [guests, form.full_name, guest?.id],
  );
  const duplicateGuestHousehold = duplicateGuest
    ? (households.find((h) => h.id === duplicateGuest.household_id)?.label ?? null)
    : null;

  // Dietary is stored as a single free-text column server-side; locally we
  // split it into chip toggles + a free-text remainder so the UI can offer
  // icon chips without losing notes the user typed by hand.
  const initialDietary = useMemo(() => parseDietaryTags(guest?.dietary ?? null), [guest?.dietary]);
  const [dietaryTags, setDietaryTags] = useState<Set<DietaryTag>>(initialDietary.tags);
  const [dietaryFree, setDietaryFree] = useState<string>(initialDietary.remainder);
  // Song requests are also a single text column; we render a repeating row UI
  // and re-serialise on submit so the field still round-trips through the
  // 500-char string limit the backend enforces.
  const [songs, setSongs] = useState<SongEntry[]>(() =>
    parseSongRequests(guest?.song_request ?? null),
  );

  const [householdMode, setHouseholdMode] = useState<"existing" | "new">(
    init.defaultHouseholdId !== null || guest?.household_id ? "existing" : "new",
  );
  const [householdId, setHouseholdId] = useState<number | null>(
    guest?.household_id ??
      init.defaultHouseholdId ??
      households.find((h) => filterGroups.includes(h.group_tag))?.id ??
      households[0]?.id ??
      null,
  );
  const [newHouseholdLabel, setNewHouseholdLabel] = useState("");
  // Per-household opt-in for the public RSVP "needs accommodation?" question,
  // surfaced only in `new` mode — for existing households the Bed icon on
  // the household card is the canonical edit surface. Plumbed through the
  // backend as `new_household_offers_accommodation` so the household gets
  // created with the flag set in a single round-trip.
  const [newHouseholdOffersAccommodation, setNewHouseholdOffersAccommodation] = useState(false);
  // Create-only — when the couple has typed an email on a new guest, surface
  // a "send invite now" toggle that fires the `guest_invite` email on save.
  // Defaults off so the existing "create silently, send invites later in bulk"
  // workflow keeps working unchanged. We never show this on edit because the
  // dedicated resend endpoint hasn't shipped yet.
  const [sendInvite, setSendInvite] = useState(false);

  /** Autocomplete hits for the "Új háztartás" input. Match existing
   *  households by label, then existing guests by full_name (their
   *  household becomes the suggestion). Households a guest match would
   *  redundantly point to are deduped so the user doesn't see the same
   *  household twice. Cap at 6 — longer than that the user should refine
   *  the query rather than scroll. */
  const householdSuggestions = useMemo(() => {
    const q = newHouseholdLabel.trim().toLowerCase();
    if (!q)
      return [] as Array<
        | { kind: "household"; household: Household }
        | { kind: "guest"; guest: Guest; household: Household | null }
      >;
    const seenHh = new Set<number>();
    const out: Array<
      | { kind: "household"; household: Household }
      | { kind: "guest"; guest: Guest; household: Household | null }
    > = [];
    for (const h of households) {
      if (h.label.toLowerCase().includes(q)) {
        out.push({ kind: "household", household: h });
        seenHh.add(h.id);
      }
    }
    for (const g of guests) {
      if (guest && g.id === guest.id) continue; // skip self when editing
      if (!g.household_id || seenHh.has(g.household_id)) continue;
      if (g.full_name.toLowerCase().includes(q)) {
        const hh = households.find((h) => h.id === g.household_id) ?? null;
        out.push({ kind: "guest", guest: g, household: hh });
        if (hh) seenHh.add(hh.id);
      }
      if (out.length >= 6) break;
    }
    return out.slice(0, 6);
  }, [newHouseholdLabel, households, guests, guest]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  function buildBody(): Record<string, unknown> {
    const body: Record<string, unknown> = {
      ...form,
      dietary: buildDietary(dietaryTags, dietaryFree),
      song_request: serializeSongRequests(songs),
    };
    // A "+1" carries its host id and inherits the host's household — the manual
    // household picker is hidden, so don't send household fields. Anything else
    // explicitly detaches (plus_one_of: null) so re-saving a former +1 as a
    // normal guest clears the link server-side.
    if (form.is_plus_one) {
      body.plus_one_of = form.plus_one_of ?? null;
    } else {
      body.plus_one_of = null;
      if (householdMode === "existing" && householdId) {
        body.household_id = householdId;
      } else if (householdMode === "new") {
        body.household_id = null;
        const label = newHouseholdLabel.trim();
        if (label) body.new_household_label = label;
        if (newHouseholdOffersAccommodation) {
          body.new_household_offers_accommodation = true;
        }
      }
    }
    if (!guest && sendInvite && (form.email ?? "").trim()) {
      body.send_invite = true;
    }
    return body;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form.full_name?.trim()) {
      setError(t("guests.full_name"));
      return;
    }
    if (form.is_plus_one && !form.plus_one_of) {
      setError(t("guests.plus_one_assign_required"));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const body = buildBody();
      if (guest) await guestApi.update(guest.id, body);
      else await guestApi.create(body);
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error_generic"));
      setSubmitting(false);
    }
  }

  /**
   * Auto-save on close — clicking the X or the backdrop persists whatever the
   * user typed instead of dropping it on the floor. For new guests we still
   * need a non-empty name (server requires it); if it's missing we just
   * close. Errors are surfaced via toast since the modal will already be gone.
   */
  async function autoSaveAndClose() {
    if (submitting) return;
    const name = (form.full_name ?? "").trim();
    // Existing guest with name cleared → don't save (would fail validation),
    // but still close. New guest with no name → just close.
    if (!name) {
      onClose();
      return;
    }
    try {
      const body = buildBody();
      if (guest) await guestApi.update(guest.id, body);
      else await guestApi.create(body);
      onSaved();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("common.error_generic"));
      onClose();
    }
  }

  return (
    <Dialog
      open
      role="dialog"
      title={guest ? t("guests.edit") : t("guests.add")}
      titleHidden={!guest}
      size="lg"
      onClose={() => void autoSaveAndClose()}
      closeOnBackdrop={!submitting}
      footer={
        <>
          {guest && (
            <div className="flex gap-2 sm:mr-auto">
              <button
                type="button"
                className="btn-ghost flex-1 whitespace-nowrap text-sm text-blush-700 hover:bg-blush-50 sm:flex-none dark:text-blush-300 dark:hover:bg-blush-400/15"
                onClick={() => void onDelete(guest)}
                disabled={submitting}
              >
                <Trash2 size={16} aria-hidden /> {t("guests.delete")}
              </button>
              <button
                type="button"
                className="btn-ghost flex-1 whitespace-nowrap text-sm sm:flex-none"
                onClick={() => void onPrintPlaceCard(guest)}
                disabled={submitting}
                title={t("guests.print_place_card")}
              >
                <Printer size={16} aria-hidden />
                <span className="sm:sr-only">{t("guests.print_place_card")}</span>
              </button>
            </div>
          )}
          <button
            type="button"
            className="btn-ghost"
            onClick={() => void autoSaveAndClose()}
            disabled={submitting}
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            form="guest-edit-form"
            className="btn-primary"
            disabled={submitting}
          >
            {submitting ? t("guests.saving") : t("common.save")}
          </button>
        </>
      }
    >
      <form id="guest-edit-form" onSubmit={onSubmit} className="flex flex-col">
        <div>
          {/* Name reads as the drawer's headline — a borderless serif input
              that looks like display text but stays editable, with a faint
              underline on focus so the affordance is still legible. */}
          <div className="mb-5">
            <input
              type="text"
              value={form.full_name ?? ""}
              onChange={(e) => setForm({ ...form, full_name: e.target.value })}
              placeholder={t("guests.full_name")}
              aria-label={t("guests.full_name")}
              className="w-full border-0 border-b border-transparent bg-transparent px-0 pb-1 pt-0 font-grotesk text-4xl font-medium sm:text-5xl text-ink-900 placeholder:text-ink-300 focus:border-ink-300 focus:outline-none focus:ring-0 dark:text-paper-50 dark:placeholder:text-umber-500 dark:focus:border-umber-500"
            />
            {duplicateGuest && (
              <p className="mt-1 flex items-center gap-1.5 text-xs font-normal normal-case tracking-normal text-amber-700 dark:text-amber-400">
                <TriangleAlert size={13} aria-hidden className="shrink-0" />
                {duplicateGuestHousehold
                  ? t("guests.duplicate_name_warning_household", {
                      household: duplicateGuestHousehold,
                    })
                  : t("guests.duplicate_name_warning")}
              </p>
            )}
          </div>

          <Field
            label={t("guests.email")}
            value={form.email ?? ""}
            onChange={(v) => setForm({ ...form, email: v || null })}
            type="email"
          />
          {!guest &&
            (() => {
              const hasEmail = (form.email ?? "").trim().length > 0;
              return (
                <div className="-mt-2 mb-3">
                  <label
                    className={`flex items-start gap-2 text-sm ${
                      hasEmail
                        ? "text-ink-700 dark:text-paper-100"
                        : "cursor-not-allowed text-ink-400 dark:text-umber-400"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="mt-1 h-4 w-4 rounded border-paper-400 accent-blush-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blush-600 disabled:cursor-not-allowed disabled:opacity-50"
                      checked={sendInvite && hasEmail}
                      disabled={!hasEmail}
                      onChange={(e) => setSendInvite(e.target.checked)}
                    />
                    <span>
                      <span className="block">{t("guests.send_invite_label")}</span>
                      <span className="block text-xs text-ink-500 dark:text-umber-300">
                        {hasEmail
                          ? t("guests.send_invite_help")
                          : t("guests.send_invite_disabled_help")}
                      </span>
                    </span>
                  </label>
                </div>
              );
            })()}
          <Field
            label={t("guests.phone")}
            value={form.phone ?? ""}
            onChange={(v) => setForm({ ...form, phone: v || null })}
          />

          {/* Group picker only when creating a new household — the household
              owns the group_tag and every member inherits it. For an existing
              household the chip in the header is the single edit surface. */}
          {householdMode === "new" && (
            <div className="mb-3">
              <label className="field-label">{t("guests.group")}</label>
              <div className="grid grid-cols-7 gap-2">
                {pickerGroups.map((g) => (
                  <SegmentButton
                    key={g}
                    active={(form.group_tag ?? "other") === g}
                    onClick={() => setForm({ ...form, group_tag: g })}
                    icon={<GroupIcon group={g} />}
                    label={t(`guests.group_${g}`)}
                    iconOnly
                  />
                ))}
                {!showAllGroups && (
                  <button
                    type="button"
                    className="flex items-center justify-center rounded-xl border border-dashed border-paper-300 text-ink-500 hover:text-ink-900 dark:border-umber-700 dark:text-umber-300 dark:hover:text-paper-100"
                    onClick={() => setShowAllGroups(true)}
                    title={t("guests.group_show_all")}
                    aria-label={t("guests.group_show_all")}
                  >
                    <Plus size={14} aria-hidden />
                  </button>
                )}
              </div>
              {/* The cells are icon-only and their name is a hover tooltip,
                  which a touch screen never shows, so name the pick here. */}
              <p className="mt-1.5 text-xs text-ink-500 dark:text-umber-300 [@media(hover:hover)]:hidden">
                {t(`guests.group_${form.group_tag ?? "other"}`)}
              </p>
            </div>
          )}

          <div className="mb-3">
            <label className="field-label">{t("guests.kind_label")}</label>
            <p className="mb-2 text-xs text-ink-500 dark:text-umber-300">
              {form.is_plus_one
                ? t("guests.plus_one_type_help")
                : form.is_supplier
                  ? t("guests.supplier_help")
                  : t("guests.kind_help")}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(["adult", "child", "baby"] as GuestKind[]).map((k) => (
                <SegmentButton
                  key={k}
                  active={!form.is_supplier && !form.is_plus_one && (form.kind ?? "adult") === k}
                  onClick={() =>
                    setForm({
                      ...form,
                      is_supplier: false,
                      is_plus_one: false,
                      plus_one_of: null,
                      kind: k,
                    })
                  }
                  icon={<KindIcon kind={k} />}
                  label={t(`guests.kind_${k}`)}
                />
              ))}
              <SegmentButton
                active={form.is_plus_one ?? false}
                onClick={() => setForm({ ...form, is_plus_one: true, is_supplier: false })}
                icon={<UserPlus size={14} aria-hidden className="shrink-0" />}
                label={t("guests.kind_plus_one")}
              />
              <SegmentButton
                active={(form.is_supplier ?? false) && !form.is_plus_one}
                onClick={() =>
                  setForm({ ...form, is_supplier: true, is_plus_one: false, plus_one_of: null })
                }
                icon={<Briefcase size={14} aria-hidden className="shrink-0" />}
                label={t("guests.kind_supplier")}
              />
            </div>
          </div>

          {/* "+1" host picker — a +1 is assigned to an existing guest and joins
              that guest's household. Eligible hosts exclude suppliers, other
              +1s (no chains), and the guest being edited. */}
          {form.is_plus_one &&
            (() => {
              const hosts = guests.filter(
                (g) => g.id !== guest?.id && !g.is_supplier && !g.is_plus_one,
              );
              return (
                <div className="mb-3">
                  <label className="field-label" htmlFor="guest-plus-one-of">
                    {t("guests.plus_one_assign_label")}
                  </label>
                  <p className="mb-2 text-xs text-ink-500 dark:text-umber-300">
                    {t("guests.plus_one_assign_help")}
                  </p>
                  {hosts.length === 0 ? (
                    <p className="rounded-xl bg-paper-100 px-3 py-2 text-sm text-ink-500 dark:bg-umber-700/60 dark:text-umber-300">
                      {t("guests.plus_one_assign_empty")}
                    </p>
                  ) : (
                    <select
                      id="guest-plus-one-of"
                      className="input"
                      value={form.plus_one_of ?? ""}
                      onChange={(e) =>
                        setForm({ ...form, plus_one_of: Number(e.target.value) || null })
                      }
                    >
                      <option value="">{t("guests.plus_one_assign_placeholder")}</option>
                      {hosts.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.full_name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              );
            })()}

          {/* Suppliers are auto-routed to the supplier household server-side,
              and a "+1" inherits its host's household — so the manual picker is
              hidden for both. */}
          {!form.is_supplier && !form.is_plus_one && (
            <div className="mb-3 rounded-2xl border border-paper-200 bg-paper-100/40 p-3 dark:border-umber-700 dark:bg-umber-700/60">
              <label className="field-label">{t("guests.household_label")}</label>
              <p className="mb-2 text-xs text-ink-500 dark:text-umber-300">
                {t("guests.household_assign_help")}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <SegmentButton
                  active={householdMode === "existing"}
                  onClick={() => setHouseholdMode("existing")}
                  disabled={households.length === 0}
                  label={t("guests.household_existing")}
                />
                <SegmentButton
                  active={householdMode === "new"}
                  onClick={() => setHouseholdMode("new")}
                  label={t("guests.household_new")}
                />
              </div>
              {householdMode === "existing" ? (
                <select
                  className="input mt-2"
                  value={householdId ?? ""}
                  onChange={(e) => setHouseholdId(Number(e.target.value) || null)}
                >
                  {households.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.label} · {h.code}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="mt-2">
                  <input
                    className="input"
                    placeholder={
                      form.full_name?.trim()
                        ? familyHouseholdLabel(form.full_name, locale)
                        : t("guests.household_new_label")
                    }
                    aria-label={t("guests.household_new_label")}
                    value={newHouseholdLabel}
                    onChange={(e) => setNewHouseholdLabel(e.target.value)}
                  />
                  {/* Autocomplete results — clicking a row switches the form
                    to "existing household" mode and attaches the new guest
                    to that household. The new-label input is cleared so
                    submit doesn't ALSO create a fresh household with the
                    same name. */}
                  <label className="mt-2 flex items-start gap-2 text-sm text-ink-700 dark:text-paper-100">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={newHouseholdOffersAccommodation}
                      onChange={(e) => setNewHouseholdOffersAccommodation(e.target.checked)}
                    />
                    <span className="inline-flex items-center gap-1.5">
                      <Bed
                        size={14}
                        aria-hidden
                        className="shrink-0 text-ink-500 dark:text-umber-300"
                      />
                      {t("guests.rsvp_offers_accommodation_short")}
                    </span>
                  </label>
                  {householdSuggestions.length > 0 && (
                    <ul className="mt-2 divide-y divide-paper-200 overflow-hidden rounded-xl border border-paper-300 bg-paper-50 dark:divide-umber-700 dark:border-umber-700 dark:bg-umber-800">
                      {householdSuggestions.map((s) => {
                        const targetHouseholdId =
                          s.kind === "household" ? s.household.id : (s.household?.id ?? null);
                        const targetHouseholdLabel =
                          s.kind === "household" ? s.household.label : (s.household?.label ?? null);
                        return (
                          <li
                            key={s.kind === "household" ? `h-${s.household.id}` : `g-${s.guest.id}`}
                          >
                            <button
                              type="button"
                              disabled={targetHouseholdId === null}
                              onClick={() => {
                                if (targetHouseholdId === null) return;
                                setHouseholdMode("existing");
                                setHouseholdId(targetHouseholdId);
                                setNewHouseholdLabel("");
                              }}
                              className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-ink-900 hover:bg-paper-100 disabled:cursor-not-allowed disabled:opacity-50 dark:text-paper-100 dark:hover:bg-umber-700"
                            >
                              {s.kind === "household" ? (
                                <Home
                                  size={14}
                                  aria-hidden
                                  className="shrink-0 text-ink-500 dark:text-umber-300"
                                />
                              ) : (
                                <User
                                  size={14}
                                  aria-hidden
                                  className="shrink-0 text-ink-500 dark:text-umber-300"
                                />
                              )}
                              <span className="truncate">
                                {s.kind === "household"
                                  ? `${s.household.label} (${s.household.member_ids.length})`
                                  : s.guest.full_name}
                              </span>
                              {s.kind === "guest" && targetHouseholdLabel && (
                                <span className="ml-auto truncate text-xs text-ink-500 dark:text-umber-300">
                                  {targetHouseholdLabel}
                                </span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {/* The couple's own read on this guest — independent of whatever the
              guest answers below. Lives on the "what we know" side of the
              divider on purpose: it's set (or left at the default) before an
              invite ever goes out, so a longer wish-list can be sorted against
              a planned headcount to see where the cut line falls. */}
          <div className="mb-3">
            <label className="field-label">{t("guests.certainty_label")}</label>
            <p className="mb-2 text-xs text-ink-500 dark:text-umber-300">
              {t("guests.certainty_help")}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {CERTAINTY_ORDER.map((c) => {
                const active = (form.certainty ?? "definite") === c;
                return (
                  <SegmentButton
                    key={c}
                    active={active}
                    onClick={() => setForm({ ...form, certainty: c })}
                    icon={<CertaintyDots value={c} onDark={active} />}
                    label={t(`guests.certainty_${c}`)}
                    compact
                    tone={c}
                  />
                );
              })}
            </div>
          </div>

          {/* ── Guest-fills divider ─────────────────────────────────────
              Visual break so the couple sees at a glance which fields are
"what we know about this guest" (above: name, contact,
              household) vs "the guest's own answers" (below: RSVP, meal,
              dietary, etc.) — the couple can pre-fill these too, but the
              public RSVP form is the canonical author. */}
          <button
            type="button"
            onClick={() => setRsvpSectionExpanded((v) => !v)}
            aria-expanded={rsvpSectionExpanded}
            aria-controls="guest-section-by-rsvp"
            className="my-4 flex w-full items-center gap-3 text-xs uppercase tracking-wider text-ink-500 transition-colors hover:text-ink-700 dark:text-umber-300 dark:hover:text-paper-100"
          >
            <span className="h-px flex-1 bg-paper-300 dark:bg-umber-700" aria-hidden />
            <span className="inline-flex items-center gap-1.5">
              {t("guests.guest_section_divider")}
              <ChevronDown
                size={14}
                aria-hidden
                className={
                  rsvpSectionExpanded ? "transition-transform" : "-rotate-90 transition-transform"
                }
              />
            </span>
            <span className="h-px flex-1 bg-paper-300 dark:bg-umber-700" aria-hidden />
          </button>

          {rsvpSectionExpanded && (
            <div id="guest-section-by-rsvp">
              <div className="mb-3">
                <label className="field-label">{t("guests.rsvp")}</label>
                <div className="grid grid-cols-3 gap-2">
                  {(["yes", "no", "maybe"] as RsvpStatus[]).map((s) => {
                    const chosen = form.rsvp_status === s;
                    const hasAnswer =
                      form.rsvp_status === "yes" ||
                      form.rsvp_status === "no" ||
                      form.rsvp_status === "maybe";
                    return (
                      <SegmentButton
                        key={s}
                        active={chosen}
                        // No standalone Pending: an unanswered RSVP reads all-grey,
                        // and re-clicking the chosen answer clears back to pending.
                        onClick={() => setForm({ ...form, rsvp_status: chosen ? "pending" : s })}
                        icon={<RsvpGlyph status={s} />}
                        label={t(`guests.rsvp_${s}`)}
                        compact
                        small={hasAnswer && !chosen}
                        tone={chosen ? s : "default"}
                      />
                    );
                  })}
                </div>
                {guest?.rsvp_responded_at != null && (
                  <p className="mt-1.5 text-xs text-ink-500 dark:text-umber-300">
                    {t("guests.rsvp_filled_at", {
                      date: new Date(guest.rsvp_responded_at).toLocaleDateString(
                        intlLocale(locale),
                        { year: "numeric", month: "short", day: "numeric" },
                      ),
                    })}
                  </p>
                )}
              </div>

              <div className="mb-3">
                <label className="field-label">{t("guests.meal")}</label>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                  {mealSlots(couple?.meal_menu)
                    .map((m) => ({ m, label: slotLabel(couple?.meal_menu, m, t) }))
                    .filter((o) => o.label)
                    .map(({ m, label }) => (
                      <SegmentButton
                        key={m}
                        active={form.meal_choice === m}
                        // Re-clicking the active option clears it so the user can
                        // return to "no preference" without a dedicated null button.
                        onClick={() =>
                          setForm({ ...form, meal_choice: form.meal_choice === m ? null : m })
                        }
                        icon={<MealIcon meal={m} />}
                        label={label}
                        compact
                      />
                    ))}
                </div>
              </div>

              <div className="mb-3">
                <label className="field-label">{t("guests.allergies")}</label>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {(
                    ["milk_protein", "lactose", "gluten", "nut", "egg", "fish_shellfish"] as const
                  ).map((tag) => (
                    <DietaryChip
                      key={tag}
                      on={dietaryTags.has(tag)}
                      onClick={() => toggleSetMember(setDietaryTags, tag)}
                      icon={<DietaryTagIcon tag={tag} />}
                      label={t(`rsvp.tag_${tag}`)}
                      tone={DIETARY_TAG_TONE[tag]}
                    />
                  ))}
                </div>
                <input
                  className="input text-sm font-sans"
                  type="text"
                  value={dietaryFree}
                  onChange={(e) => setDietaryFree(e.target.value)}
                  placeholder={t("guests.allergies_placeholder")}
                />
              </div>

              {/* Plus-one — the couple fills the guest's +1 on their behalf;
                  on save the backend materialises it as a real guest in the
                  same household, then clears this field. Hidden when the guest
                  is itself a +1 (a +1 can't carry its own +1). */}
              {!form.is_plus_one && (
                <div className="mb-3">
                  <label className="field-label" htmlFor="guest-plus-one">
                    {t("guests.plus_one_label")}
                  </label>
                  <p className="mb-2 text-xs text-ink-500 dark:text-umber-300">
                    {t("guests.plus_one_help")}
                  </p>
                  <input
                    id="guest-plus-one"
                    className="input font-sans text-sm"
                    type="text"
                    value={form.plus_one_name ?? ""}
                    onChange={(e) => setForm({ ...form, plus_one_name: e.target.value || null })}
                    placeholder={t("guests.plus_one_placeholder")}
                  />
                </div>
              )}

              {/* Per-household opt-in for the accommodation field. The
                  toggle moved off `couples` in May 2026; we now resolve it
                  from the guest's selected household (existing-mode), or
                  default to off for a brand-new household that hasn't been
                  saved yet (the user can flip the toggle on the household
                  card after creation if they want this column populated). */}
              {(householdMode === "existing" &&
                households.find((h) => h.id === householdId)?.rsvp_offers_accommodation) ===
                true && (
                <label className="mb-3 flex items-center gap-2 text-sm text-ink-700 dark:text-paper-100">
                  <input
                    type="checkbox"
                    checked={Boolean(form.accommodation_needed)}
                    onChange={(e) => setForm({ ...form, accommodation_needed: e.target.checked })}
                  />
                  {t("guests.accommodation")}
                </label>
              )}

              <div className="mb-3">
                <label className="field-label">{t("guests.song_request")}</label>
                <SongRequestList entries={songs} onChange={setSongs} />
              </div>

              <Field
                label={t("guests.notes")}
                value={form.notes ?? ""}
                onChange={(v) => setForm({ ...form, notes: v || null })}
                textarea
              />
            </div>
          )}

          {error && <p className="field-error">{error}</p>}
        </div>
      </form>
    </Dialog>
  );
}

function Field({
  label,
  value,
  onChange,
  type = "text",
  textarea,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  textarea?: boolean;
  placeholder?: string;
}) {
  return (
    <div className="mb-3">
      <label className="field-label">{label}</label>
      {textarea ? (
        <textarea
          className="input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={3}
          placeholder={placeholder}
        />
      ) : (
        <input
          className="input"
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
        />
      )}
    </div>
  );
}

// Single button in a segmented control. Shared shape for kind / household /
// rsvp / meal so the drawer reads consistently — only the icon + label
// change. `compact` switches the padding & font for narrow chips like the
// 4-up RSVP row.
/** Optional semantic tint for option buttons. RSVP states get one each so
 *  the four buttons are distinguishable at a glance even when none is the
 *  selected one — the glyphs already disambiguate for colour-deficient
 *  users, so the tint is additive information, not the sole signal. */
type SegmentTone =
  | "default"
  | "yes"
  | "no"
  | "maybe"
  | "pending"
  | "definite"
  | "likely"
  | "unsure"
  | "unlikely";

const SEGMENT_TONE_ACTIVE: Record<SegmentTone, string> = {
  default:
    "border-2 border-ink-700 bg-ink-700 font-medium text-paper-100 dark:border-paper-50 dark:bg-paper-50 dark:text-umber-900",
  yes: "border-2 border-emerald-600 bg-emerald-600 font-medium text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-umber-900",
  no: "border-2 border-rose-700 bg-rose-700 font-medium text-white dark:border-rose-400 dark:bg-rose-500 dark:text-umber-900",
  maybe:
    "border-2 border-slate-600 bg-slate-600 font-medium text-white dark:border-slate-400 dark:bg-slate-400 dark:text-umber-900",
  pending:
    "border-2 border-amber-600 bg-amber-500 font-medium text-umber-900 dark:border-amber-400 dark:bg-amber-400 dark:text-umber-900",
  // Certainty's own green→red ladder — kept apart from the RSVP tones above
  // (yes/no/maybe/pending) even though "definite" and "yes" are both emerald,
  // because the two controls answer different questions and shouldn't share
  // a type-level identity, only a colour.
  definite:
    "border-2 border-emerald-600 bg-emerald-600 font-medium text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-umber-900",
  likely:
    "border-2 border-lime-600 bg-lime-600 font-medium text-white dark:border-lime-400 dark:bg-lime-500 dark:text-umber-900",
  unsure:
    "border-2 border-amber-600 bg-amber-500 font-medium text-umber-900 dark:border-amber-400 dark:bg-amber-400 dark:text-umber-900",
  unlikely:
    "border-2 border-rose-700 bg-rose-700 font-medium text-white dark:border-rose-400 dark:bg-rose-500 dark:text-umber-900",
};

const SEGMENT_TONE_IDLE: Record<SegmentTone, string> = {
  default:
    "border border-paper-300 bg-paper-50 text-ink-700 hover:border-ink-400 dark:border-umber-700 dark:bg-umber-800 dark:text-paper-100 dark:hover:border-umber-600",
  yes: "border border-emerald-300 bg-emerald-50 text-emerald-800 hover:border-emerald-500 dark:border-emerald-400/40 dark:bg-emerald-400/10 dark:text-emerald-300 dark:hover:border-emerald-400/70",
  no: "border border-rose-300 bg-rose-50 text-rose-800 hover:border-rose-500 dark:border-rose-400/40 dark:bg-rose-400/10 dark:text-rose-300 dark:hover:border-rose-400/70",
  maybe:
    "border border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-500 dark:border-slate-400/40 dark:bg-slate-400/10 dark:text-slate-300 dark:hover:border-slate-400/70",
  pending:
    "border border-amber-300 bg-amber-50 text-amber-800 hover:border-amber-500 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-300 dark:hover:border-amber-400/70",
  definite:
    "border border-emerald-300 bg-emerald-50 text-emerald-800 hover:border-emerald-500 dark:border-emerald-400/40 dark:bg-emerald-400/10 dark:text-emerald-300 dark:hover:border-emerald-400/70",
  likely:
    "border border-lime-300 bg-lime-50 text-lime-800 hover:border-lime-500 dark:border-lime-400/40 dark:bg-lime-400/10 dark:text-lime-300 dark:hover:border-lime-400/70",
  unsure:
    "border border-amber-300 bg-amber-50 text-amber-800 hover:border-amber-500 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-300 dark:hover:border-amber-400/70",
  unlikely:
    "border border-rose-300 bg-rose-50 text-rose-800 hover:border-rose-500 dark:border-rose-400/40 dark:bg-rose-400/10 dark:text-rose-300 dark:hover:border-rose-400/70",
};

function SegmentButton({
  active,
  onClick,
  icon,
  label,
  disabled,
  compact,
  small,
  iconOnly,
  tone = "default",
}: {
  active: boolean;
  onClick: () => void;
  icon?: ReactNode;
  label: string;
  disabled?: boolean;
  compact?: boolean;
  /** Shrink an unchosen option so a selected sibling reads as the headline —
   *  used by the RSVP row once an answer is picked. */
  small?: boolean;
  /** Render the icon only — keep the label as `title` + `aria-label`. Used
   *  by the group-tag picker where 7 options would never fit horizontally
   *  with text on mobile. */
  iconOnly?: boolean;
  tone?: SegmentTone;
}) {
  const pad = iconOnly
    ? "min-h-tap px-2 py-2 sm:min-h-0"
    : small
      ? "px-1.5 py-1 text-[11px]"
      : compact
        ? "px-2 py-1.5 text-xs"
        : "px-3 py-2 text-sm";
  const base = `flex items-center justify-center gap-1.5 rounded-xl ${pad} transition-colors`;
  const toneCls = active ? SEGMENT_TONE_ACTIVE[tone] : SEGMENT_TONE_IDLE[tone];
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      aria-label={iconOnly ? label : undefined}
      className={`${base} ${toneCls} disabled:cursor-not-allowed disabled:opacity-50${iconOnly ? " group relative" : ""}`}
    >
      {iconOnly && (
        <span className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1.5 -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-800 px-2 py-1 text-[11px] text-white opacity-0 group-hover:opacity-100">
          {label}
        </span>
      )}
      {icon}
      {!iconOnly && <span className="truncate">{label}</span>}
    </button>
  );
}

/** Icon glyph for each guest group tag. Crown for the groom side, Gem for
 *  the bride side — mirrors `PartnerRoleIcon` so a household card chip and
 *  the bride/groom row glyph read as the same visual language. The earlier
 *  User / User2 silhouettes were near-identical at chip size and made the
 *  two "családja" chips indistinguishable in the household list. */
function GroupIcon({ group }: { group: GuestGroupTag }) {
  const size = 16;
  switch (group) {
    case "his_family":
      return <Crown size={size} aria-hidden />;
    case "her_family":
      return <Gem size={size} aria-hidden />;
    case "his_friends":
      return (
        <>
          <Crown size={size} aria-hidden />
          <Users size={size} aria-hidden />
        </>
      );
    case "her_friends":
      return (
        <>
          <Gem size={size} aria-hidden />
          <Users size={size} aria-hidden />
        </>
      );
    case "shared_friends":
      return <Heart size={size} aria-hidden />;
    case "work":
      return <Briefcase size={size} aria-hidden />;
    case "other":
      return <MoreHorizontal size={size} aria-hidden />;
  }
}

/** Compact group picker rendered inline in a household header. Shows the
 *  icon + label as a button; the actual dropdown is a transparent native
 *  <select> overlaying the chip — that side-steps positioning + z-index
 *  inside the card's overflow-clipped container, and gets keyboard support
 *  for free. Below `md` the card stacks (see the header's own comment on the
 *  metadata block), and the label used to keep the chip wide enough to push
 *  itself onto its own row under the household code; the label there is
 *  icon + chevron only, same collapse the sort/filter toolbar controls use,
 *  so the code and the category share one line. */
function HouseholdGroupChip({
  value,
  onChange,
}: {
  value: GuestGroupTag;
  onChange: (g: GuestGroupTag) => void;
}) {
  const { t } = useT();
  return (
    <span
      className={`relative inline-flex items-center gap-1.5 rounded-xl border px-2 py-1 text-xs font-medium transition-colors ${GROUP_TAG_TONE[value]}`}
    >
      <GroupIcon group={value} />
      <span className="hidden truncate md:inline">{t(`guests.group_${value}`)}</span>
      <ChevronDown size={12} aria-hidden className="opacity-70" />
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as GuestGroupTag)}
        className="absolute inset-0 cursor-pointer opacity-0"
        aria-label={t("guests.group")}
      >
        {GROUPS.map((g) => (
          <option key={g} value={g}>
            {t(`guests.group_${g}`)}
          </option>
        ))}
      </select>
    </span>
  );
}

/** Per-household toggle for "ask this household if they need accommodation
 *  in the RSVP form". When ON, the public RSVP form for this household
 *  shows the "needs accommodation?" checkbox (gated on
 *  `view.rsvp_offers_accommodation`); when OFF, the question is hidden.
 *  Renders as a Bed icon button — a clearly-green, ringed pill when on, and
 *  the same Bed glyph crossed out with an X when off, both drawn in the one
 *  neutral gray — so "not offered" reads at a glance instead of needing a
 *  hover to notice the icon is even there. */
function AccommodationToggle({
  on,
  onChange,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
}) {
  const { t } = useT();
  const label = on
    ? t("guests.household_accommodation_on")
    : t("guests.household_accommodation_off");
  return (
    <button
      type="button"
      onClick={() => onChange(!on)}
      aria-pressed={on}
      aria-label={label}
      title={label}
      className={
        on
          ? "btn-ghost btn-sm text-sage-700 ring-1 ring-inset ring-sage-300 dark:text-sage-200 dark:ring-sage-400/40"
          : "btn-ghost btn-sm text-ink-300 dark:text-umber-500"
      }
    >
      <span className="relative inline-flex h-[14px] w-[14px]">
        <Bed size={14} aria-hidden className="absolute inset-0" />
        {!on && <X size={14} aria-hidden className="absolute inset-0" />}
      </span>
    </button>
  );
}

function RsvpGlyph({ status }: { status: RsvpStatus }) {
  // Same glyph language as RsvpBadge, sized to sit next to the label text.
  const ch = rsvpIcon(status);
  return (
    <span aria-hidden className="text-sm font-semibold leading-none">
      {ch}
    </span>
  );
}

function MealIcon({ meal }: { meal: MealSlotKey }) {
  const size = 16;
  // A couple's own option means whatever its label says, so it gets the
  // neutral cutlery glyph rather than one of the six that would imply a
  // meaning it does not have.
  if (isCustomMealKey(meal)) return <Utensils size={size} aria-hidden />;
  switch (meal) {
    case "meat":
      return <Beef size={size} aria-hidden />;
    case "fish":
      return <Fish size={size} aria-hidden />;
    case "vegetarian":
      return <Leaf size={size} aria-hidden />;
    case "vegan":
      return <Sprout size={size} aria-hidden />;
    case "child":
      return <Cookie size={size} aria-hidden />;
    case "none":
      return <Ban size={size} aria-hidden />;
  }
}

// Pill-shaped allergen chip. Mirrors the chip in HouseholdRsvpForm so admin-
// side and guest-side selectors look identical.
function DietaryChip({
  on,
  onClick,
  icon,
  label,
  tone,
}: {
  on: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  /** Optional semantic colour family — see DIETARY_TAG_TONE. */
  tone?: DietaryTone;
}) {
  const base = "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs transition-colors";
  const neutral = on
    ? "border-2 border-ink-700 bg-ink-700 font-medium text-paper-100 dark:border-paper-50 dark:bg-paper-50 dark:text-umber-900"
    : "border border-paper-300 bg-paper-50 text-ink-700 hover:border-ink-400 dark:border-umber-700 dark:bg-umber-800 dark:text-paper-100 dark:hover:border-umber-600";
  const toned = tone ? (on ? DIETARY_TONE_ACTIVE[tone] : DIETARY_TONE_IDLE[tone]) : neutral;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      onClick={onClick}
      className={`${base} ${tone && on ? "font-medium" : ""} ${toned}`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

// Idiomatic helper: toggle membership in a Set held in a React useState.
function toggleSetMember<T>(setter: (updater: (prev: Set<T>) => Set<T>) => void, value: T) {
  setter((prev) => {
    const next = new Set(prev);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  });
}

/** Pre-event roll-up surfaced via the toolbar "Étkezés" button. Counts meal
 *  selections + allergen tags across every guest who answered yes, so the
 *  couple can hand the caterer one clean tally instead of scrolling the
 *  list. "Copy as text" exports a plain summary suitable for email/Slack.
 *  Babies (`kind === "baby"`) are excluded from the meal pending count —
 *  they don't get a wedding-menu plate. `MEAL_ORDER` is imported from
 *  shared/meals so the dialog, the RSVP form and the backend agree on the
 *  slot set + order. */

function MealsDialog({
  guests,
  households,
  couple,
  onCoupleUpdate,
  onBulkRsvpToggle,
  onClose,
}: {
  guests: Guest[];
  households: Household[];
  /** The active couple — carries the editable `meal_menu` (custom labels +
   *  offered flags). Null only during the initial load. */
  couple: Couple | null;
  /** Bubble the saved couple back up so the page state (and the RSVP form's
   *  view) pick up the new menu without a refetch. */
  onCoupleUpdate: (next: Couple) => void;
  /** Flips the meal-collection flag on every household in one fan-out.
   *  `mealOn` reflects "ALL households have this on?" — mixed state renders
   *  as off, since toggling once will pull every household into a consistent
   *  state anyway. Accommodation is intentionally NOT here; that flag is set
   *  per-household via the Bed icon on each household card. */
  onBulkRsvpToggle: (field: "rsvp_collects_meal", next: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const mealOn = households.length > 0 && households.every((h) => h.rsvp_collects_meal);

  // Editable menu state. We seed a local draft from the couple and only PATCH
  // on Save, so typing a custom label never spams the API. `menu` is always the
  // canonical six slots in MEAL_ORDER (the couple mapper guarantees it).
  const savedMenu = couple?.meal_menu;
  const [editing, setEditing] = useState(false);
  const [draftMenu, setDraftMenu] = useState<MealMenu>(() =>
    savedMenu ? savedMenu.map((m) => ({ ...m })) : [],
  );
  const [savingMenu, setSavingMenu] = useState(false);
  // Re-seed the draft whenever the saved menu changes (e.g. a cross-tab edit)
  // and we're not mid-edit, so the view always reflects server truth.
  useEffect(() => {
    if (!editing && savedMenu) setDraftMenu(savedMenu.map((m) => ({ ...m })));
  }, [savedMenu, editing]);
  // The menu the read-only stats + labels resolve against: the live draft while
  // editing, otherwise the saved menu.
  const activeMenu: MealMenu = editing ? draftMenu : (savedMenu ?? draftMenu);
  /** The slots the stats + legend iterate: the six, then this couple's own.
   *  Derived from the ACTIVE menu so adding an option in the editor shows its
   *  (empty) row immediately rather than after a save. */
  const slots = useMemo(() => mealSlots(activeMenu), [activeMenu]);
  const mealLabel = useCallback(
    (m: MealSlotKey): string => slotLabel(activeMenu, m, t) || t("guests.meal_custom_unnamed"),
    [activeMenu, t],
  );

  function patchSlot(
    choice: MealSlotKey,
    patch: Partial<{ label: string | null; enabled: boolean }>,
  ) {
    setDraftMenu((prev) => prev.map((m) => (m.choice === choice ? { ...m, ...patch } : m)));
  }

  async function saveMenu() {
    setSavingMenu(true);
    try {
      const normalized = normalizeMealMenuInput(draftMenu);
      const res = await coupleApi.update({ meal_menu: normalized });
      onCoupleUpdate(res.couple);
      setDraftMenu(res.couple.meal_menu.map((m) => ({ ...m })));
      setEditing(false);
      toast.success(t("guests.meals_menu_saved"));
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setSavingMenu(false);
    }
  }

  function cancelEdit() {
    if (savedMenu) setDraftMenu(savedMenu.map((m) => ({ ...m })));
    setEditing(false);
  }

  const stats = useMemo(() => {
    // Keyed by slot rather than by the six, so a couple's own option is
    // counted instead of silently vanishing from the caterer's tally.
    const mealCounts: Record<string, number> = {};
    for (const slot of slots) mealCounts[slot] = 0;
    const dietaryCounts: Record<DietaryTag, number> = {
      lactose: 0,
      milk_protein: 0,
      gluten: 0,
      nut: 0,
      egg: 0,
      fish_shellfish: 0,
    };
    let pending = 0;
    let totalYes = 0;
    for (const g of guests) {
      if (g.rsvp_status !== "yes") continue;
      totalYes += 1;
      if (g.meal_choice) {
        // A guest may still hold a slot the couple has since deleted; count it
        // rather than dropping a real person off the catering order.
        mealCounts[g.meal_choice] = (mealCounts[g.meal_choice] ?? 0) + 1;
      } else if (g.kind !== "baby") {
        pending += 1;
      }
      const { tags } = parseDietaryTags(g.dietary);
      for (const tag of tags) dietaryCounts[tag] += 1;
    }
    return { mealCounts, dietaryCounts, pending, totalYes };
  }, [guests, slots]);

  // Babies don't eat from the wedding menu, so the meals chart only counts
  // adults + children. Surface the count separately so the caterer still
  // knows how many infants to expect (high-chair / changing-room signal).
  const babyYes = useMemo(
    () => guests.filter((g) => g.rsvp_status === "yes" && g.kind === "baby").length,
    [guests],
  );
  // Denominator for the stacked bar and per-meal percentages: meals picked +
  // pending. Babies are excluded so percentages describe "what's on the
  // catering order", not "headcount at the venue".
  const mealsDenominator =
    slots.reduce((acc, m) => acc + (stats.mealCounts[m] ?? 0), 0) + stats.pending;
  // Allergens count against the full "yes" cohort (including babies — they
  // can be lactose-intolerant just like adults).
  const dietaryMax = Math.max(0, ...DIETARY_TAG_KEYS.map((tag) => stats.dietaryCounts[tag]));

  async function copySummary() {
    const lines: string[] = [];
    lines.push(t("guests.meals_summary_header"));
    lines.push("");
    lines.push(t("guests.meals_total_yes", { count: stats.totalYes }));
    lines.push("");
    lines.push(`${t("guests.meals_section_meals")}:`);
    for (const m of slots) {
      lines.push(`  ${mealLabel(m)}: ${stats.mealCounts[m] ?? 0}`);
    }
    if (stats.pending > 0) {
      lines.push(`  ${t("guests.meals_pending_label")}: ${stats.pending}`);
    }
    lines.push("");
    lines.push(`${t("guests.meals_section_dietary")}:`);
    for (const tag of DIETARY_TAG_KEYS) {
      lines.push(`  ${t(`rsvp.tag_${tag}`)}: ${stats.dietaryCounts[tag]}`);
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success(t("guests.meals_copy_success"));
    } catch {
      toast.error(t("common.error_generic"));
    }
  }

  // Spreadsheet export for the caterer: one row per meal + per allergen, with
  // a Category column so the two groups stay distinct when sorted. Quote every
  // cell + escape embedded quotes so translated labels with commas stay intact.
  function downloadCsv() {
    const cell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
    const rows: string[] = [];
    rows.push(
      [
        t("guests.meals_csv_col_category"),
        t("guests.meals_csv_col_item"),
        t("guests.meals_csv_col_count"),
      ]
        .map(cell)
        .join(","),
    );
    const mealCat = t("guests.meals_csv_cat_meal");
    for (const m of slots) {
      rows.push([mealCat, mealLabel(m), stats.mealCounts[m] ?? 0].map(cell).join(","));
    }
    if (stats.pending > 0) {
      rows.push([mealCat, t("guests.meals_pending_label"), stats.pending].map(cell).join(","));
    }
    const allergenCat = t("guests.meals_csv_cat_allergen");
    for (const tag of DIETARY_TAG_KEYS) {
      rows.push([allergenCat, t(`rsvp.tag_${tag}`), stats.dietaryCounts[tag]].map(cell).join(","));
    }
    // Prepend a UTF-8 BOM so Excel renders accented labels (Vegetáriánus,
    // Tojás) correctly instead of mojibake.
    const blob = new Blob([`﻿${rows.join("\r\n")}\r\n`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "weddly-meals-summary.csv";
    a.click();
    URL.revokeObjectURL(url);
    toast.success(t("guests.meals_download_success"));
  }

  return (
    <Dialog
      open
      title={t("guests.meals_title")}
      role="dialog"
      onClose={onClose}
      size="xl"
      closeOnBackdrop
      footer={
        editing ? (
          // Edit mode: reset on the left, cancel / save on the right.
          <div className="flex w-full items-center justify-between gap-2">
            <button
              type="button"
              className="btn-ghost btn-sm text-ink-500 dark:text-umber-300"
              onClick={() =>
                setDraftMenu(MEAL_ORDER.map((c) => ({ choice: c, label: null, enabled: true })))
              }
              disabled={savingMenu}
            >
              <RotateCcw size={14} aria-hidden /> {t("guests.meals_menu_reset")}
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                className="btn-outline"
                onClick={cancelEdit}
                disabled={savingMenu}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={saveMenu}
                disabled={savingMenu}
              >
                <Check size={16} aria-hidden />{" "}
                {savingMenu ? t("common.saving") : t("guests.meals_menu_save")}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              className="btn-outline"
              onClick={copySummary}
              disabled={stats.totalYes === 0}
            >
              <ClipboardCopy size={16} aria-hidden /> {t("guests.meals_copy_text")}
            </button>
            <button
              type="button"
              className="btn-outline"
              onClick={downloadCsv}
              disabled={stats.totalYes === 0}
            >
              <Download size={16} aria-hidden /> {t("guests.meals_download_text")}
            </button>
            <button type="button" className="btn-primary" onClick={onClose}>
              {t("guests.meals_close")}
            </button>
          </div>
        )
      }
    >
      {/* font-grotesk (General Sans) across the whole dialog so the meals
          summary speaks in the same voice as the landing page. Tightened to a
          single no-scroll view: a compact control bar, the meal panel (which
          flips between live stats and an inline editor), and a dense allergen
          grid. */}
      <div className="space-y-4 font-grotesk">
        {/* Control bar: icon, the question + its help + the live summary chips
            in one column, and the switch pinned to the right edge, centred
            on the whole box rather than trailing the text. */}
        <div className="flex items-center gap-3 rounded-xl border border-paper-200 bg-paper-50/70 px-3.5 py-2.5 dark:border-umber-700 dark:bg-umber-800/40">
          <span
            aria-hidden
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-paper-200/70 text-ink-600 dark:bg-umber-700 dark:text-paper-100 ${
              households.length === 0 ? "opacity-60" : ""
            }`}
          >
            <Utensils size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium leading-tight text-ink-800 dark:text-paper-100">
              {t("guests.rsvp_collects_meal_label")}
            </p>
            <p className="text-[11px] leading-snug text-ink-500 dark:text-umber-300">
              {t("guests.rsvp_collects_meal_help")}
            </p>
            {!editing && stats.totalYes > 0 && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-400/10 dark:text-emerald-200">
                  <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500 text-white dark:bg-emerald-400 dark:text-umber-900">
                    <Check size={9} strokeWidth={3} aria-hidden />
                  </span>
                  {t("guests.meals_total_yes", { count: stats.totalYes })}
                </span>
                {stats.pending > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-200">
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
                    {t("guests.meals_pending_chip", { count: stats.pending })}
                  </span>
                )}
                {babyYes > 0 && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-paper-300 bg-paper-50 px-2.5 py-1 text-xs font-medium text-ink-600 dark:border-umber-700 dark:bg-umber-800 dark:text-umber-200">
                    <Baby size={13} aria-hidden />
                    {t("guests.meals_baby_count", { count: babyYes })}
                  </span>
                )}
              </div>
            )}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={mealOn}
            aria-label={t("guests.rsvp_collects_meal_label")}
            disabled={households.length === 0}
            onClick={() => void onBulkRsvpToggle("rsvp_collects_meal", !mealOn)}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              mealOn ? "bg-sage-500 dark:bg-sage-400" : "bg-paper-300 dark:bg-umber-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                mealOn ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        {/* MEALS — the panel flips between live stats and the inline editor.
            View: a single stacked share-bar + a dense legend (custom labels,
            counts, share). Edit: each slot becomes a label field + an
            offered/hidden switch so couples publish their real menu. */}
        {/* Folds away while guests aren't being asked (same 0fr/1fr grid
            trick as the household cards), and stays open during an edit so
            flipping the switch can't swallow unsaved menu changes. */}
        <div
          className={`grid transition-[grid-template-rows,opacity,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            mealOn || editing ? "grid-rows-[1fr] opacity-100" : "!mt-0 grid-rows-[0fr] opacity-0"
          }`}
          inert={!(mealOn || editing)}
        >
          <div className="min-h-0 overflow-hidden">
            <section className="space-y-3">
              <header className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="font-grotesk text-base font-semibold tracking-tight text-ink-800 dark:text-paper-100">
                      {t("guests.meals_section_meals")}
                    </h3>
                    {!editing && isCustomMealMenu(activeMenu) && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-blush-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-blush-600 dark:bg-blush-400/15 dark:text-blush-300">
                        {t("guests.meals_menu_custom_badge")}
                      </span>
                    )}
                  </div>
                  <span className="text-xs text-ink-500 dark:text-umber-300">
                    {editing
                      ? t("guests.meals_menu_edit_help")
                      : t("guests.meals_section_meals_help")}
                  </span>
                </div>
                {!editing && couple && (
                  <button
                    type="button"
                    className="btn-outline btn-sm shrink-0"
                    onClick={() => setEditing(true)}
                  >
                    <Pencil size={14} aria-hidden /> {t("guests.meals_edit_menu")}
                  </button>
                )}
              </header>

              {editing ? (
                <>
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {MEAL_ORDER.map((m) => {
                      const item = draftMenu.find((x) => x.choice === m);
                      return (
                        <MealEditRow
                          key={m}
                          meal={m}
                          value={item?.label ?? ""}
                          enabled={item?.enabled ?? true}
                          placeholder={t(`guests.meal_${m}`)}
                          offeredLabel={t("guests.meals_menu_offered")}
                          onLabel={(label) => patchSlot(m, { label })}
                          onToggle={() => patchSlot(m, { enabled: !(item?.enabled ?? true) })}
                        />
                      );
                    })}
                    {/* The couple's own options. Same row, one difference: the
                    label is the whole option rather than an override, so it
                    has no placeholder default to fall back on and the row can
                    be deleted. */}
                    {draftMenu
                      .filter((x) => isCustomMealKey(x.choice))
                      .map((item) => (
                        <MealEditRow
                          key={item.choice}
                          meal={item.choice}
                          value={item.label ?? ""}
                          enabled={item.enabled}
                          placeholder={t("guests.meals_menu_custom_placeholder")}
                          offeredLabel={t("guests.meals_menu_offered")}
                          onLabel={(label) => patchSlot(item.choice, { label })}
                          onToggle={() => patchSlot(item.choice, { enabled: !item.enabled })}
                          onRemove={() =>
                            setDraftMenu((prev) => prev.filter((x) => x.choice !== item.choice))
                          }
                          removeLabel={t("guests.meals_menu_remove_option")}
                        />
                      ))}
                  </ul>
                  {/* Six was not enough for real weddings: halal, a gluten-free
                  plate, a second main. The cap keeps the RSVP a tap grid
                  rather than a form to read. */}
                  <button
                    type="button"
                    className="btn-outline btn-sm mt-3"
                    disabled={customMealCount(draftMenu) >= MEAL_MAX_CUSTOM}
                    onClick={() =>
                      setDraftMenu((prev) => [
                        ...prev,
                        { choice: nextCustomMealKey(prev), label: "", enabled: true },
                      ])
                    }
                  >
                    <Plus size={14} aria-hidden /> {t("guests.meals_menu_add_option")}
                  </button>
                </>
              ) : (
                // The switch above decides whether guests are asked at all. Off:
                // the tiles go grey so nobody reads them as a live question. On:
                // they take their meal's tint so "this is being asked" shows.
                <div
                  className={`transition-[filter,opacity] duration-300 ${mealOn ? "" : "opacity-50 grayscale"}`}
                >
                  {stats.totalYes > 0 ? (
                    <>
                      <MealsStackedBar
                        mealCounts={stats.mealCounts}
                        slots={slots}
                        pending={stats.pending}
                        total={mealsDenominator}
                      />
                      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {slots.map((m) => (
                          <MealLegendRow
                            key={m}
                            meal={m}
                            label={mealLabel(m)}
                            count={stats.mealCounts[m] ?? 0}
                            total={mealsDenominator}
                            tinted={mealOn}
                          />
                        ))}
                      </ul>
                    </>
                  ) : (
                    // No responses yet — show the menu as read-only chips so couples
                    // still see what they'll offer, with a nudge to personalise it.
                    <div className="rounded-xl border border-dashed border-paper-300 bg-paper-50/60 px-3 py-3 dark:border-umber-700 dark:bg-umber-800/30">
                      <ul className="flex flex-wrap gap-1.5">
                        {MEAL_ORDER.filter(
                          (m) => activeMenu.find((x) => x.choice === m)?.enabled ?? true,
                        ).map((m) => (
                          <li
                            key={m}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium text-ink-700 dark:text-paper-100 ${mealToneText(m)} ${
                              mealOn
                                ? `border-transparent ${mealToneSoft(m)}`
                                : "border-paper-200 bg-paper-50 dark:border-umber-700 dark:bg-umber-800"
                            }`}
                          >
                            <MealIcon meal={m} />
                            <span className="text-ink-700 dark:text-paper-100">{mealLabel(m)}</span>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 text-xs text-ink-500 dark:text-umber-300">
                        {t("guests.meals_no_yes_yet")}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>

        {/* ALLERGENS — dense two-column grid of tinted bars, hidden while
            editing the menu so the editor owns the whole view. */}
        {!editing && stats.totalYes > 0 && (
          <section className="space-y-2 rounded-2xl border border-paper-200 bg-paper-100/40 p-3.5 dark:border-umber-700 dark:bg-umber-700/30">
            <header className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-2">
              <h3 className="font-grotesk text-base font-semibold tracking-tight text-ink-800 dark:text-paper-100">
                {t("guests.meals_section_dietary")}
              </h3>
              <span className="text-xs text-ink-500 dark:text-umber-300">
                {t("guests.meals_section_dietary_help")}
              </span>
            </header>
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {DIETARY_TAG_KEYS.map((tag) => (
                <AllergenRow
                  key={tag}
                  tag={tag}
                  label={t(`rsvp.tag_${tag}`)}
                  count={stats.dietaryCounts[tag]}
                  max={dietaryMax}
                  totalYes={stats.totalYes}
                />
              ))}
            </ul>
          </section>
        )}
      </div>
    </Dialog>
  );
}

/** Meal segment colours. Each meal gets a distinct palette swatch so the
 *  stacked bar's segments are decodable without reading the legend, AND
 *  the legend row's icon dot reuses the same swatch so the eye can match
 *  segment ↔ legend row instantly. Pending uses paper-400 (very muted) so
 *  the "unanswered" share reads as missing data rather than a sixth meal. */
const MEAL_SEGMENT_BG: Record<MealChoice, string> = {
  meat: "bg-blush-500 dark:bg-blush-400",
  fish: "bg-sky-500 dark:bg-sky-400",
  vegetarian: "bg-sage-500 dark:bg-sage-400",
  vegan: "bg-sage-700 dark:bg-sage-300",
  child: "bg-amber-400 dark:bg-amber-300",
  none: "bg-ink-400 dark:bg-umber-400",
};
const MEAL_SEGMENT_DOT: Record<MealChoice, string> = {
  meat: "bg-blush-500 dark:bg-blush-400",
  fish: "bg-sky-500 dark:bg-sky-400",
  vegetarian: "bg-sage-500 dark:bg-sage-400",
  vegan: "bg-sage-700 dark:bg-sage-300",
  child: "bg-amber-400 dark:bg-amber-300",
  none: "bg-ink-400 dark:bg-umber-400",
};
/** Soft tints for the legend card's icon badge — same hue as the bar segment
 *  but at low opacity so the icon (in MEAL_TONE_TEXT) reads on top. */
const MEAL_TONE_SOFT: Record<MealChoice, string> = {
  meat: "bg-blush-500/10 dark:bg-blush-400/15",
  fish: "bg-sky-500/10 dark:bg-sky-400/15",
  vegetarian: "bg-sage-500/10 dark:bg-sage-400/15",
  vegan: "bg-sage-700/10 dark:bg-sage-300/15",
  child: "bg-amber-400/15 dark:bg-amber-300/15",
  none: "bg-ink-400/10 dark:bg-umber-400/15",
};
const MEAL_TONE_TEXT: Record<MealChoice, string> = {
  meat: "text-blush-600 dark:text-blush-300",
  fish: "text-sky-600 dark:text-sky-300",
  vegetarian: "text-sage-700 dark:text-sage-300",
  vegan: "text-sage-800 dark:text-sage-200",
  child: "text-amber-600 dark:text-amber-300",
  none: "text-ink-500 dark:text-umber-300",
};

/** Tones for the couple's OWN options. Three project families none of the six
 *  use, rotated by the slot's own number so two custom options are never the
 *  same colour in the same bar. Repeats past three, which is fine: a couple
 *  with four custom meals has bigger problems than a colour clash. */
const CUSTOM_MEAL_TONES = [
  {
    seg: "bg-eucalyptus-500 dark:bg-eucalyptus-400",
    soft: "bg-eucalyptus-500/10 dark:bg-eucalyptus-400/15",
    text: "text-eucalyptus-700 dark:text-eucalyptus-300",
  },
  {
    seg: "bg-steel-500 dark:bg-steel-400",
    soft: "bg-steel-500/10 dark:bg-steel-400/15",
    text: "text-steel-700 dark:text-steel-300",
  },
  {
    seg: "bg-umber-500 dark:bg-umber-400",
    soft: "bg-umber-500/10 dark:bg-umber-400/15",
    text: "text-umber-700 dark:text-umber-300",
  },
] as const;

function customTone(choice: MealSlotKey) {
  const n = Number(String(choice).slice(1));
  const i = (Number.isFinite(n) && n > 0 ? n - 1 : 0) % CUSTOM_MEAL_TONES.length;
  return CUSTOM_MEAL_TONES[i] ?? CUSTOM_MEAL_TONES[0];
}

function mealSegmentBg(choice: MealSlotKey): string {
  return isCustomMealKey(choice) ? customTone(choice).seg : MEAL_SEGMENT_BG[choice];
}
function mealToneSoft(choice: MealSlotKey): string {
  return isCustomMealKey(choice) ? customTone(choice).soft : MEAL_TONE_SOFT[choice];
}
function mealToneText(choice: MealSlotKey): string {
  return isCustomMealKey(choice) ? customTone(choice).text : MEAL_TONE_TEXT[choice];
}

function MealsStackedBar({
  mealCounts,
  slots,
  pending,
  total,
}: {
  mealCounts: Record<string, number>;
  slots: MealSlotKey[];
  pending: number;
  total: number;
}) {
  const { t } = useT();
  if (total === 0) {
    return (
      <div className="h-4 w-full rounded-full bg-paper-200 dark:bg-umber-900/60" aria-hidden />
    );
  }
  // gap-0.5 lets the paper track show through between segments, so the bar
  // reads as distinct slices rather than one smeared gradient.
  return (
    <div
      className="flex h-4 w-full gap-0.5 overflow-hidden rounded-full bg-paper-200 dark:bg-umber-900/60"
      role="presentation"
    >
      {slots.map((m) => {
        const c = mealCounts[m] ?? 0;
        if (c === 0) return null;
        const pct = (c / total) * 100;
        return (
          <div
            key={m}
            className={`${mealSegmentBg(m)} h-full`}
            style={{ width: `${pct}%` }}
            title={`${t(`guests.meal_${m}`)}: ${c}`}
            aria-hidden
          />
        );
      })}
      {pending > 0 && (
        <div
          className="h-full bg-paper-400 dark:bg-umber-500"
          style={{ width: `${(pending / total) * 100}%` }}
          title={`${t("guests.meals_pending_label")}: ${pending}`}
          aria-hidden
        />
      )}
    </div>
  );
}

function MealLegendRow({
  meal,
  label,
  count,
  total,
  tinted = false,
}: {
  meal: MealSlotKey;
  label: string;
  count: number;
  total: number;
  /** Menu choice is switched on: the card takes its meal's tint, zero count
   *  or not, since the tint says "offered" rather than "chosen". */
  tinted?: boolean;
}) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  const dim = count === 0;
  return (
    <li
      className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${
        tinted
          ? `border-transparent ${mealToneSoft(meal)}`
          : dim
            ? "border-paper-200 bg-paper-50/50 dark:border-umber-700/60 dark:bg-umber-800/30"
            : "border-paper-200 bg-paper-50 dark:border-umber-700 dark:bg-umber-800"
      }`}
    >
      <span
        aria-hidden
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
          tinted
            ? `bg-paper-50/80 dark:bg-umber-900/40 ${mealToneText(meal)}`
            : dim
              ? "bg-paper-200 text-ink-400 dark:bg-umber-700 dark:text-umber-400"
              : `${mealToneSoft(meal)} ${mealToneText(meal)}`
        }`}
      >
        <MealIcon meal={meal} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span
            className={`truncate text-sm font-medium ${
              dim ? "text-ink-400 dark:text-umber-400" : "text-ink-800 dark:text-paper-100"
            }`}
          >
            {label}
          </span>
          <span
            className={`text-base font-semibold tabular-nums ${
              dim ? "text-ink-400 dark:text-umber-400" : "text-ink-900 dark:text-paper-50"
            }`}
          >
            {count}
          </span>
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-paper-200 dark:bg-umber-900/60">
            {!dim && (
              <div
                aria-hidden
                className={`h-full rounded-full ${mealSegmentBg(meal)}`}
                style={{ width: `${Math.max(pct, 4)}%` }}
              />
            )}
          </div>
          <span className="w-9 shrink-0 text-right text-[11px] tabular-nums text-ink-500 dark:text-umber-300">
            {dim ? "-" : `${pct}%`}
          </span>
        </div>
      </div>
    </li>
  );
}

/** Inline editor row for one meal slot: the slot's icon, a label field
 *  (placeholder = the localised default, so an empty field still "works"),
 *  and an offered/hidden switch. The choice key never changes — only the
 *  couple-facing label + whether it appears on the RSVP form. */
function MealEditRow({
  meal,
  value,
  enabled,
  placeholder,
  offeredLabel,
  onLabel,
  onToggle,
  onRemove,
  removeLabel,
}: {
  meal: MealSlotKey;
  value: string;
  enabled: boolean;
  placeholder: string;
  offeredLabel: string;
  onLabel: (label: string) => void;
  onToggle: () => void;
  /** Present only for the couple's OWN options. The six canonical slots are
   *  hidden with the switch instead of deleted, because everything downstream
   *  (the caterer buckets, existing guests' answers) keys on them. */
  onRemove?: () => void;
  removeLabel?: string;
}) {
  return (
    <li
      className={`flex items-center gap-2.5 rounded-xl border px-2.5 py-2 transition-opacity ${
        enabled
          ? "border-paper-200 bg-paper-50 dark:border-umber-700 dark:bg-umber-800"
          : "border-paper-200 bg-paper-50/50 opacity-70 dark:border-umber-700/60 dark:bg-umber-800/30"
      }`}
    >
      <span
        aria-hidden
        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${mealToneSoft(meal)} ${mealToneText(meal)}`}
      >
        <MealIcon meal={meal} />
      </span>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        maxLength={MEAL_LABEL_MAX}
        disabled={!enabled}
        aria-label={placeholder}
        onChange={(e) => onLabel(e.target.value)}
        className="min-w-0 flex-1 rounded-lg border border-paper-200 bg-paper-50 px-2.5 py-1.5 text-sm text-ink-900 placeholder:text-ink-400 focus:border-ink-400 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 dark:border-umber-700 dark:bg-umber-900 dark:text-paper-50 dark:placeholder:text-umber-400"
      />
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label={offeredLabel}
        title={offeredLabel}
        onClick={onToggle}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          enabled ? "bg-sage-500 dark:bg-sage-400" : "bg-paper-300 dark:bg-umber-700"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
            enabled ? "translate-x-6" : "translate-x-1"
          }`}
        />
      </button>
      {onRemove && (
        <button
          type="button"
          className="btn-ghost btn-sm shrink-0 text-blush-700 dark:text-blush-300"
          onClick={onRemove}
          aria-label={removeLabel}
          title={removeLabel}
        >
          <Trash2 size={14} aria-hidden />
        </button>
      )}
    </li>
  );
}

/** Allergens get their own visual language: a tinted left rail + filled
 *  bar in the same colour family, on top of a paper-100 surface. The
 *  section as a whole sits inside its own container so it never reads as
 *  the same kind of grid as the meals section above. */
function AllergenRow({
  tag,
  label,
  count,
  max,
  totalYes,
}: {
  tag: DietaryTag;
  label: string;
  count: number;
  max: number;
  totalYes: number;
}) {
  const tone = DIETARY_TAG_TONE[tag];
  // Solid filled-bar colour per tone (matches the active chip palette).
  const fillCls: Record<DietaryTone, string> = {
    dairy: "bg-sky-500 dark:bg-sky-400",
    wheat: "bg-amber-500 dark:bg-amber-400",
    nut: "bg-orange-500 dark:bg-orange-400",
    egg: "bg-yellow-400 dark:bg-yellow-300",
    seafood: "bg-cyan-600 dark:bg-cyan-400",
  };
  const rail: Record<DietaryTone, string> = {
    dairy: "bg-sky-400 dark:bg-sky-400",
    wheat: "bg-amber-400 dark:bg-amber-400",
    nut: "bg-orange-400 dark:bg-orange-400",
    egg: "bg-yellow-300 dark:bg-yellow-300",
    seafood: "bg-cyan-500 dark:bg-cyan-400",
  };
  const dim = count === 0;
  // Widths normalised to the section max so a "1" next to a "20" still
  // shows a visible nub. 4% floor for any non-zero.
  const fillPct = max > 0 ? Math.max((count / max) * 100, count > 0 ? 4 : 0) : 0;
  const sharePct = totalYes > 0 ? Math.round((count / totalYes) * 100) : 0;
  return (
    <li
      className={`flex items-center gap-3 overflow-hidden rounded-lg border bg-paper-50 transition-opacity dark:bg-umber-800 ${
        dim
          ? "border-paper-200 opacity-60 dark:border-umber-700/60"
          : "border-paper-300 dark:border-umber-700"
      }`}
    >
      <span
        aria-hidden
        className={`h-9 w-1 shrink-0 ${dim ? "bg-paper-300 dark:bg-umber-700" : rail[tone]}`}
      />
      <span
        aria-hidden
        className={
          dim
            ? "shrink-0 text-ink-400 dark:text-umber-400"
            : "shrink-0 text-ink-700 dark:text-paper-100"
        }
      >
        <DietaryTagIcon tag={tag} />
      </span>
      <span
        className={`min-w-[5rem] flex-shrink-0 truncate text-sm ${
          dim ? "text-ink-400 dark:text-umber-400" : "text-ink-700 dark:text-paper-100"
        }`}
      >
        {label}
      </span>
      <div
        className="relative flex h-2 flex-1 items-center overflow-hidden rounded-full bg-paper-200 dark:bg-umber-900/60"
        role="presentation"
      >
        <div
          aria-hidden
          className={`h-full rounded-full transition-[width] ${dim ? "bg-paper-300 dark:bg-umber-700" : fillCls[tone]}`}
          style={{ width: `${fillPct}%` }}
        />
      </div>
      <span
        className={`w-10 shrink-0 text-right text-sm font-semibold tabular-nums ${
          dim ? "text-ink-400 dark:text-umber-400" : "text-ink-900 dark:text-paper-50"
        }`}
      >
        {count}
      </span>
      <span className="mr-3 hidden w-12 shrink-0 text-right text-[11px] tabular-nums text-ink-500 sm:inline dark:text-umber-300">
        {dim ? "-" : `${sharePct}%`}
      </span>
    </li>
  );
}

function ImportResultDialog({
  result,
  onClose,
}: {
  result: ImportResult;
  onClose: () => void;
}) {
  const { t } = useT();
  return (
    <Dialog
      open
      title={t("guests.import_errors_title")}
      role="dialog"
      onClose={onClose}
      footer={
        <button type="button" className="btn-primary" onClick={onClose}>
          {t("guests.import_errors_close")}
        </button>
      }
    >
      <div className="space-y-3">
        <p className="text-ink-700 dark:text-paper-100">
          <strong>{t("guests.import_imported_label")}:</strong> {result.created_count}
          {" · "}
          <strong>{t("guests.import_errors_label")}:</strong> {result.errors.length}
        </p>
        {result.errors.length > 0 && (
          <>
            <p className="text-ink-700 dark:text-paper-100">{t("guests.import_errors_body")}</p>
            <ul className="max-h-64 space-y-1 overflow-y-auto rounded-xl border border-paper-200 bg-paper-100/40 p-3 text-sm dark:border-umber-700 dark:bg-umber-700/60">
              {result.errors.map((err) => (
                <li key={`${err.row}-${err.reason}`} className="text-ink-700 dark:text-paper-100">
                  <span className="font-mono text-ink-500 dark:text-umber-300">
                    {t("guests.import_row_label")} {err.row}:
                  </span>{" "}
                  {err.reason}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Dialog>
  );
}

function CopyFallbackDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const { t } = useT();
  return (
    <Dialog
      open
      title={t("guests.copy_failed_title")}
      role="dialog"
      onClose={onClose}
      footer={
        <button type="button" className="btn-primary" onClick={onClose}>
          {t("guests.copy_failed_close")}
        </button>
      }
    >
      <div className="space-y-3">
        <p className="text-ink-700 dark:text-paper-100">{t("guests.copy_failed_body")}</p>
        <input
          readOnly
          value={url}
          className="input font-mono text-base sm:text-sm"
          onFocus={(e) => e.currentTarget.select()}
        />
      </div>
    </Dialog>
  );
}

// Page-header stat block: a big tabular-nums number stacked over a small
// uppercase caption. `primary` gives the headline metric a touch more weight
// (heavier number colour) so guests-count still reads as the lead figure.
// The guest-list filter toolbar: search box, sort control, an expandable
// panel of stackable filter chips (RSVP / side & group / invited / needs-room
// / grouped-households lens), and an active-filter summary row with per-chip ×
// and a single "Clear all". All state is owned by the page (URL-backed); this
// component is purely presentational.
/** Certainty levels in the order the couple thinks of them: sure first. */
const CERTAINTY_OPTIONS: readonly GuestCertainty[] = ["definite", "likely", "unsure", "unlikely"];

function GuestFilterBar({
  query,
  onQueryChange,
  rsvpSet,
  certaintySet,
  groupSet,
  guestCountByGroup,
  guestCountByRsvp,
  guestCountByCertainty,
  guestCountInvited,
  invited,
  accommodation,
  householdView,
  tableView,
  sortKey,
  activeFilterCount,
  onSetTableView,
  onToggleRsvp,
  onToggleCertainty,
  onToggleGroup,
  onToggleInvited,
  onToggleAccommodation,
  onToggleHousehold,
  onSetSort,
  onClearAll,
  trailing,
}: {
  query: string;
  onQueryChange: (v: string) => void;
  rsvpSet: Set<RsvpStatus>;
  certaintySet: Set<GuestCertainty>;
  /** Per certainty level, same convention as the RSVP counts below. */
  guestCountByCertainty: Map<GuestCertainty, number>;
  groupSet: Set<GuestGroupTag>;
  /** Guest count per side/group tag, shown on each chip so a couple can see
   *  e.g. "His family (12)" before ever opening the grouped view. */
  guestCountByGroup: Map<GuestGroupTag, number>;
  /** Same, per RSVP answer. An option nobody holds is hidden: a filter that
   *  can only ever return an empty list is noise. A selected one stays so it
   *  can still be switched off. */
  guestCountByRsvp: Map<RsvpStatus, number>;
  /** Listable guests already invited (`invited_at` set). */
  guestCountInvited: number;
  invited: boolean;
  accommodation: boolean;
  householdView: boolean;
  tableView: boolean;
  sortKey: SortKey;
  activeFilterCount: number;
  onSetTableView: (on: boolean) => void;
  onToggleRsvp: (s: RsvpStatus) => void;
  onToggleCertainty: (c: GuestCertainty) => void;
  onToggleGroup: (g: GuestGroupTag) => void;
  onToggleInvited: () => void;
  onToggleAccommodation: () => void;
  onToggleHousehold: () => void;
  onSetSort: (k: SortKey) => void;
  onClearAll: () => void;
  /** Rendered at the end of the control row (the collapse-all toggle). */
  trailing?: ReactNode;
}) {
  const { t } = useT();
  // Auto-open the panel when a filter is already applied (e.g. arriving via a
  // shared URL) so the active selection is visible, not hidden behind a chip.
  // Closed on arrival even with filters applied: the active-chip row below
  // already names each one, and an open panel on a phone pushed the list
  // (and the invites center under the invited lens) a whole screen down.
  const [open, setOpen] = useState(false);
  const rsvpOptions: RsvpStatus[] = ["pending", "yes", "maybe", "no"];
  const sortOptions: SortKey[] = ["default", "name", "added", "rsvp", "certainty", "group"];
  const chip = (on: boolean) =>
    [
      "inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 py-1 text-sm transition-[scale,background-color,color] duration-150 ease-out active:scale-[0.97] sm:min-h-0 [touch-action:manipulation]",
      on
        ? "bg-umber-900 text-paper-50 dark:bg-paper-100 dark:text-umber-900"
        : "bg-paper-100 text-ink-700 ring-1 ring-paper-200 hover:bg-paper-200 dark:bg-umber-800 dark:text-paper-100 dark:ring-umber-700 dark:hover:bg-umber-700",
    ].join(" ");
  // A SELECTED side/group chip takes its tag's own colour, matching the
  // grouped view's section headers. Unselected ones stay neutral like every
  // other chip, so the colour marks what is on rather than painting the row.
  const groupChip = (g: GuestGroupTag, on: boolean) =>
    on
      ? `inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition-[scale,background-color,color] duration-150 ease-out active:scale-[0.97] sm:min-h-0 [touch-action:manipulation] ${GROUP_TAG_TONE_ACTIVE[g]}`
      : chip(false);
  const hasActive = activeFilterCount > 0 || householdView;

  return (
    <div className="mb-4 space-y-3">
      {/* Three columns on sm+: search fills the left, the view switch owns the
          exact centre, sort / filters / collapse sit right. A grid rather than
          `mx-auto` because the right group changes width (the collapse toggle
          only exists in the card lens), and a centred-in-leftover-space switch
          jumped every time the couple flipped views. */}
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-3">
        <ExpandingSearch
          tourTarget="guests-search"
          value={query}
          onChange={onQueryChange}
          placeholder={t("guests.search_placeholder")}
          ariaLabel={t("guests.search_label")}
          clearLabel={t("guests.search_clear")}
        />
        {/* Cards ↔ table lens. Two icon segments, mirrored to `?view=table`.
            Centred by the grid column, not by leftover space. */}
        <div
          role="group"
          aria-label={t("guests.view_label")}
          className="inline-flex shrink-0 overflow-hidden rounded-full border border-paper-300 dark:border-umber-700"
        >
          <button
            type="button"
            className={`flex h-9 w-9 items-center justify-center transition-colors ${
              !tableView
                ? "bg-umber-900 text-paper-50 dark:bg-paper-100 dark:text-umber-900"
                : "bg-white text-ink-500 hover:text-ink-900 dark:bg-umber-800 dark:text-umber-300 dark:hover:text-paper-100"
            }`}
            aria-pressed={!tableView}
            title={t("guests.view_cards")}
            aria-label={t("guests.view_cards")}
            onClick={() => onSetTableView(false)}
          >
            <LayoutGrid size={14} aria-hidden />
          </button>
          <button
            type="button"
            className={`flex h-9 w-9 items-center justify-center transition-colors ${
              tableView
                ? "bg-umber-900 text-paper-50 dark:bg-paper-100 dark:text-umber-900"
                : "bg-white text-ink-500 hover:text-ink-900 dark:bg-umber-800 dark:text-umber-300 dark:hover:text-paper-100"
            }`}
            aria-pressed={tableView}
            title={t("guests.view_table")}
            aria-label={t("guests.view_table")}
            onClick={() => onSetTableView(true)}
          >
            <TableIcon size={14} aria-hidden />
          </button>
        </div>
        <div className="flex items-center justify-end gap-1.5 sm:gap-2">
          <ViewSelect
            value={sortKey}
            options={sortOptions.map((k) => ({
              value: k,
              label: t(`guests.sort_${k}`),
              icon: SORT_ICON[k],
            }))}
            onChange={onSetSort}
            ariaLabel={t("guests.sort_label")}
            iconOnly
            solid
            tone="mono"
            className="shrink-0"
          />
          <button
            type="button"
            className={`flex h-9 min-w-9 shrink-0 items-center justify-center gap-1 rounded-full border px-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-400 ${
              open
                ? "border-umber-900 bg-umber-900 text-paper-50 dark:border-paper-100 dark:bg-paper-100 dark:text-umber-900"
                : "border-paper-300 bg-white text-ink-600 hover:border-paper-400 hover:text-ink-900 dark:border-umber-700 dark:bg-umber-800 dark:text-paper-200 dark:hover:border-umber-600"
            }`}
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-label={t("guests.filters_button")}
            title={t("guests.filters_button")}
          >
            <Filter size={14} aria-hidden />
            {activeFilterCount > 0 && (
              <span
                className={`inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full px-1.5 text-xs ${
                  open
                    ? "bg-paper-50 text-umber-900 dark:bg-umber-900 dark:text-paper-50"
                    : "bg-umber-900 text-paper-50 dark:bg-paper-100 dark:text-umber-900"
                }`}
              >
                {activeFilterCount}
              </span>
            )}
          </button>
          {trailing}
        </div>
      </div>

      {open && (
        <div className="filter-panel-in space-y-3 rounded-xl border border-paper-200 bg-white p-3 dark:border-umber-700 dark:bg-umber-900/40">
          <FilterGroup label={t("guests.filter_group_rsvp")}>
            {rsvpOptions
              .filter((s) => rsvpSet.has(s) || (guestCountByRsvp.get(s) ?? 0) > 0)
              .map((s) => (
                <button
                  key={s}
                  type="button"
                  className={chip(rsvpSet.has(s))}
                  aria-pressed={rsvpSet.has(s)}
                  onClick={() => onToggleRsvp(s)}
                >
                  {t(`guests.rsvp_${s}`)}
                  <span className="opacity-70">({guestCountByRsvp.get(s) ?? 0})</span>
                </button>
              ))}
          </FilterGroup>
          <FilterGroup label={t("guests.filter_group_certainty")}>
            {CERTAINTY_OPTIONS.filter(
              (c) => certaintySet.has(c) || (guestCountByCertainty.get(c) ?? 0) > 0,
            ).map((c) => (
              <button
                key={c}
                type="button"
                className={chip(certaintySet.has(c))}
                aria-pressed={certaintySet.has(c)}
                onClick={() => onToggleCertainty(c)}
              >
                {t(`guests.certainty_${c}`)}
                <span className="opacity-70">({guestCountByCertainty.get(c) ?? 0})</span>
              </button>
            ))}
          </FilterGroup>
          {(invited || guestCountInvited > 0) && (
            <FilterGroup label={t("guests.filter_group_invited")}>
              <button
                type="button"
                className={chip(invited)}
                aria-pressed={invited}
                onClick={onToggleInvited}
              >
                <Send size={13} aria-hidden /> {t("guests.filter_invited_chip")}
                <span className="opacity-70">({guestCountInvited})</span>
              </button>
            </FilterGroup>
          )}
          <FilterGroup label={t("guests.filter_group_side")}>
            {GROUPS.filter((g) => groupSet.has(g) || (guestCountByGroup.get(g) ?? 0) > 0).map(
              (g) => (
                <button
                  key={g}
                  type="button"
                  className={groupChip(g, groupSet.has(g))}
                  aria-pressed={groupSet.has(g)}
                  onClick={() => onToggleGroup(g)}
                >
                  <GroupIcon group={g} />
                  {t(`guests.group_${g}`)}
                  <span className="opacity-70">({guestCountByGroup.get(g) ?? 0})</span>
                </button>
              ),
            )}
          </FilterGroup>
          <FilterGroup label={t("guests.filter_group_more")}>
            <button
              type="button"
              className={chip(accommodation)}
              aria-pressed={accommodation}
              onClick={onToggleAccommodation}
            >
              <Bed size={13} aria-hidden /> {t("guests.filter_accommodation_chip")}
            </button>
            <button
              type="button"
              className={chip(householdView)}
              aria-pressed={householdView}
              onClick={onToggleHousehold}
            >
              <Home size={13} aria-hidden /> {t("guests.household_filter_label")}
            </button>
          </FilterGroup>
        </div>
      )}

      {hasActive && (
        <div className="flex flex-wrap items-center gap-2">
          {[...rsvpSet].map((s) => (
            <ActiveChip
              key={`r-${s}`}
              label={t(`guests.rsvp_${s}`)}
              onRemove={() => onToggleRsvp(s)}
            />
          ))}
          {[...certaintySet].map((c) => (
            <ActiveChip
              key={`c-${c}`}
              label={t(`guests.certainty_${c}`)}
              onRemove={() => onToggleCertainty(c)}
            />
          ))}
          {[...groupSet].map((g) => (
            <ActiveChip
              key={`g-${g}`}
              icon={<GroupIcon group={g} />}
              label={t(`guests.group_${g}`)}
              onRemove={() => onToggleGroup(g)}
              tone={GROUP_TAG_TONE[g]}
            />
          ))}
          {invited && (
            <ActiveChip
              icon={<Send size={13} aria-hidden />}
              label={t("guests.filter_invited_chip")}
              onRemove={onToggleInvited}
            />
          )}
          {accommodation && (
            <ActiveChip
              icon={<Bed size={13} aria-hidden />}
              label={t("guests.filter_accommodation_chip")}
              onRemove={onToggleAccommodation}
            />
          )}
          {householdView && (
            <ActiveChip
              icon={<Home size={13} aria-hidden />}
              label={t("guests.household_filter_label")}
              onRemove={onToggleHousehold}
            />
          )}
          <button
            type="button"
            className="text-sm text-ink-500 underline underline-offset-2 hover:text-ink-900 dark:text-umber-300 dark:hover:text-paper-50"
            onClick={onClearAll}
          >
            {t("guests.filters_clear_all")}
          </button>
        </div>
      )}
    </div>
  );
}

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-1 text-xs font-semibold uppercase tracking-widest text-ink-400 dark:text-umber-500">
        {label}
      </span>
      {children}
    </div>
  );
}

function ActiveChip({
  icon,
  label,
  onRemove,
  tone,
}: {
  icon?: ReactNode;
  label: string;
  onRemove: () => void;
  /** Overrides the default neutral pill with a group tag's own colour — see
   *  `GROUP_TAG_TONE` — so a side/group filter still reads as its colour once
   *  it drops out of the panel and into the active-filter summary row. */
  tone?: string;
}) {
  const { t } = useT();
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-sm ${tone ?? "border-paper-200 bg-paper-100 text-ink-700 dark:border-umber-700 dark:bg-umber-800 dark:text-paper-100"}`}
    >
      {icon && <span className="inline-flex shrink-0 items-center gap-0.5 opacity-80">{icon}</span>}
      <span className="font-medium">{label}</span>
      <button
        type="button"
        className="ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full text-ink-500 hover:bg-paper-200 hover:text-ink-900 dark:text-umber-300 dark:hover:bg-umber-700 dark:hover:text-paper-50"
        onClick={onRemove}
        aria-label={t("guests.search_clear")}
      >
        <X size={12} />
      </button>
    </span>
  );
}

function GuestStat({
  value,
  label,
  icon,
  tone = "secondary",
  onClick,
  actionTitle,
  active = false,
  dimmed = false,
}: {
  value: number | string;
  label: string;
  /** Icon shown inline after the number, inheriting its color (lucide, aria-hidden). */
  icon: ReactNode;
  tone?: "primary" | "secondary";
  /** When set, the stat becomes a button that filters / jumps the guest list. */
  onClick?: () => void;
  /** Tooltip + accessible name describing the click action (used with onClick). */
  actionTitle?: string;
  /** This stat owns the current view: gets a highlight ring and stays bright. */
  active?: boolean;
  /** Faded out because a sibling stat is the active view — number + icon both
   *  drop opacity so the active filter reads at a glance. */
  dimmed?: boolean;
}) {
  // One cool navy family per stat; the icon inherits the number's colour so
  // it can't drift to a mismatched shade. The colour is picked EXCLUSIVELY:
  // stacking an active blush class on top of the ink one left the winner to
  // stylesheet order, and the ink one won, so the active stat never lit up.
  const color = active
    ? "text-paper-50 dark:text-umber-900"
    : tone === "primary"
      ? "text-ink-900 dark:text-paper-50"
      : "text-ink-600 dark:text-umber-300";
  // The active view gets the same solid fill as an active filter chip, so the
  // filter that is on reads as a selection from across the page.
  const surface = active ? "rounded-md bg-umber-900 dark:bg-paper-100" : "";
  const cls = `text-2xl font-semibold tabular-nums ${color} ${surface}`;
  const fade = dimmed ? "opacity-35 hover:opacity-100" : "";
  // The number + icon read as a glyph pair; the icon alone is ambiguous, so an
  // INSTANT styled tooltip names it on hover/focus (the native `title` only
  // shows after a ~1s OS delay and can't be styled). Screen readers get the
  // name from the sr-only label instead.
  const tip = actionTitle ?? label;
  const inner = (
    <>
      <span>{value}</span>
      {icon}
      <span className="sr-only">{label}</span>
    </>
  );
  const tooltip = (
    <span
      aria-hidden
      className="pointer-events-none absolute left-1/2 top-full z-30 mt-2 -translate-x-1/2 whitespace-nowrap rounded-lg bg-umber-900 px-2.5 py-1.5 text-xs font-normal normal-case leading-none tracking-normal text-paper-50 opacity-0 shadow-pop transition-opacity duration-100 group-hover:opacity-100 peer-hover:opacity-100 peer-focus-visible:opacity-100 dark:bg-umber-950"
    >
      {tip}
    </span>
  );
  if (onClick) {
    return (
      <div className="group relative inline-flex">
        <button
          type="button"
          onClick={onClick}
          aria-pressed={active}
          className={`peer -mx-1 inline-flex items-center gap-1 rounded-md px-1 leading-none transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blush-400 ${cls} ${
            active ? "" : "hover:text-blush-600 dark:hover:text-blush-300"
          } ${fade}`}
        >
          {inner}
          <span className="sr-only">{`, ${tip}`}</span>
        </button>
        {tooltip}
      </div>
    );
  }
  return (
    <div
      className={`group relative inline-flex items-center gap-1 leading-none transition ${cls} ${fade}`}
    >
      {inner}
      {tooltip}
    </div>
  );
}

const MEAL_INTENT_KEY = "weddly.guests.first_run_meals";

function downloadCsvTemplate(locale: Locale) {
  // Sample rows follow the couple's own language, never a fixed Hungarian
  // cast. The column names stay the canonical English keys (the importer
  // normalizes the header row and requires `full_name`), so only the example
  // names/phones/households change per locale. "Anna Kis + Bence Nagy, +36"
  // inside an English workspace reads as a template for someone else's guest
  // list, and the same is true the other way round.
  //
  // The second row is a child in the SAME household: it is the only way the
  // file can show that one `household` label folds several rows into one
  // invitation, and that `kind` is where a child is marked. The columns are
  // the export's own keys (minus the RSVP answers, which are the guests' to
  // give), so an exported list re-imports without losing kind or certainty.
  const samples: Record<Locale, readonly [string, string, string, string, string, string, string]> =
    {
      hu: [
        "Anna Kis",
        "anna@example.com",
        "+36301234567",
        "his_family",
        "Kis család",
        "Bence Nagy",
        "Lili Kis",
      ],
      en: [
        "Emily Johnson",
        "emily@example.com",
        "+12025550123",
        "his_family",
        "The Johnson family",
        "Michael Smith",
        "Lily Johnson",
      ],
      es: [
        "Sofía García",
        "sofia@example.com",
        "+34612345678",
        "his_family",
        "La familia García",
        "Pablo Martínez",
        "Lucía García",
      ],
      hr: [
        "Ana Horvat",
        "ana@example.com",
        "+38591234567",
        "his_family",
        "Obitelj Horvat",
        "Marko Kovač",
        "Lana Horvat",
      ],
      de: [
        "Anna Müller",
        "anna@example.com",
        "+4915123456789",
        "his_family",
        "Familie Müller",
        "Jonas Weber",
        "Mia Müller",
      ],
    } as const;
  const [name, email, phone, group, household, plusOne, child] = samples[locale];
  const header =
    "full_name,email,phone,group_tag,kind,household,certainty,plus_one_name,dietary,notes";
  const rows = [
    header,
    `${name},${email},${phone},${group},adult,${household},definite,${plusOne},vegetarian,VIP`,
    `${child},,,${group},child,${household},definite,,,`,
  ];
  // BOM so Excel on Windows opens the accented sample names as UTF-8, same as
  // the export; the importer strips it.
  const blob = new Blob([`﻿${rows.join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "weddly-guests-template.csv";
  a.click();
  URL.revokeObjectURL(url);
}
