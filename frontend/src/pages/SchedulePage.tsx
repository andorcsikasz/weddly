// Day-of run-of-show. CRUD over the `schedule_events` table — rows are
// sorted by `starts_at_minutes`, and the page prints to a single-column A4
// PDF via `schedulePdfUrl`. Times are stored as minutes-from-midnight so a
// last-minute date shift doesn't rewrite every row.

import type { CoupleSupplier } from "@shared/couple_suppliers";
import type { DirectorySupplier } from "@shared/suppliers";
import { intlLocale } from "../lib/format";
import type {
  ScheduleCategory,
  ScheduleEvent,
  ScheduleLink,
  UpsertScheduleEventInput,
} from "@shared/schedule";
import type { Couple } from "@shared/types";
import {
  MAX_KEY_MOMENTS,
  SCHEDULE_DAY_TWO_MINUTES,
  SCHEDULE_MAX_CATEGORY_NAME_LEN,
  SCHEDULE_MAX_DURATION,
  SCHEDULE_MAX_LABEL_LEN,
  SCHEDULE_MAX_LOCATION_LEN,
  SCHEDULE_MAX_NOTES_LEN,
  SCHEDULE_MAX_RESPONSIBLE_LEN,
  SCHEDULE_MIN_DURATION,
} from "@shared/schedule";
import {
  AlertTriangle,
  AlignJustify,
  Briefcase,
  Cake,
  CalendarClock,
  Camera,
  Clock,
  DoorOpen,
  Download,
  GanttChart,
  Gem,
  Infinity,
  Layers,
  MapPin,
  Milestone,
  Moon,
  Music2,
  PartyPopper,
  Pencil,
  Plus,
  Star,
  Trash2,
  User,
  Users,
  UtensilsCrossed,
  Wand2,
  Wine,
  X,
} from "lucide-react";
import {
  type ComponentType,
  Fragment,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SVGProps,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import { Dialog, SegmentedControl, Skeleton, useConfirm, useToast } from "../components/ui";
import { PlanningRouteLinks } from "../components/PlanningRouteLinks";
import { ApiError } from "../lib/api";
import {
  coupleApi,
  coupleSupplierApi,
  fetchPdfBlob,
  picksApi,
  scheduleApi,
  schedulePdfUrl,
  supplierApi,
} from "../lib/endpoints";
import { contentLocale, type Locale, useT } from "../lib/i18n";
import {
  SCHEDULE_TEMPLATE,
  buildScheduleProposal,
  localizeKnownLabel,
} from "../lib/schedule_templates";
import { useDocumentMeta } from "../lib/seo";
import { venueDetachedFromPick, venueVendorHref } from "../lib/venue_link";
import { EventLinks } from "./schedule/EventLinks";
import { ScheduleLanesDialog } from "./schedule/ScheduleLanesDialog";
import {
  GANTT_DRAG_THRESHOLD_PX,
  dragDeltaMinutes,
  groupIntoLanes,
  mergeScheduleEvents,
  movedStart,
} from "./schedule/ganttLanes";

interface DrawerInit {
  /** Existing event being edited, or `null` for "create new". */
  event: ScheduleEvent | null;
}

/** Wedding-day clock formatter. Day-2 minutes (>= 1440) wrap back to a 0-23
 *  clock value — callers render the "next day" badge alongside. */
function formatHHMM(minutes: number): string {
  const safe = Math.max(0, Math.floor(minutes));
  const wall = safe % 1440;
  const h = Math.floor(wall / 60);
  const m = wall % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** True for any minutes value that belongs to the post-midnight half of the
 *  2-day timeline. Used to decide when to render the day-2 badge. */
function isDayTwo(minutes: number): boolean {
  return minutes >= SCHEDULE_DAY_TWO_MINUTES;
}

type IconCmp = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string }>;

/** Accent-fold for the keyword match, mirroring `pickKeyMoments` in
 *  shared/schedule.ts so "Szertartás" and "szertartas" both hit. */
function foldBeatLabel(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Keyword → icon for a wedding-day beat, most-specific bucket first. A
 *  hand-edited label that matches nothing falls through to the neutral clock
 *  node. HU + EN stems are both covered. Order matters: "dance" must beat
 *  "end" so a "Záró tánc" (last dance) reads as music, not moon. */
const BEAT_ICON_BUCKETS: readonly { kws: readonly string[]; Icon: IconCmp }[] = [
  { kws: ["szertart", "ceremon", "vows", "esku", "gyuru", "ring"], Icon: Gem },
  { kws: ["csoportkep", "foto", "photo", "kep", "picture", "portre"], Icon: Camera },
  { kws: ["vacsor", "dinner", "feast", "supper", "etel", "menu", "food"], Icon: UtensilsCrossed },
  { kws: ["torta", "cake", "dessert"], Icon: Cake },
  { kws: ["tanc", "dance"], Icon: Music2 },
  { kws: ["fogad", "koccint", "cocktail", "pezsgo", "aperitif", "welcome drink"], Icon: Wine },
  { kws: ["erkez", "arriv", "gather", "gyulekez"], Icon: DoorOpen },
  {
    kws: ["meglepetes", "surprise", "ejfel", "midnight", "buli", "party", "tuzijatek", "firework"],
    Icon: PartyPopper,
  },
  { kws: ["vege", "zaras", "zaro", "close", "bucsu", "farewell"], Icon: Moon },
];

function iconForBeat(label: string): IconCmp {
  const folded = foldBeatLabel(label);
  for (const bucket of BEAT_ICON_BUCKETS) {
    if (bucket.kws.some((kw) => folded.includes(kw))) return bucket.Icon;
  }
  return Clock;
}

/** Parse a `YYYY-MM-DD` literal into a local-midnight Date, or null. Avoids
 *  `new Date(str)` ISO quirks. */
function parseISODate(s: string | null): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** Parse a single `<input type="time">` value into wall-clock minutes
 *  (0..1439). The day-2 offset is applied separately by the caller via
 *  a checkbox or the wand's overnight detection — we never infer it
 *  from the text alone. */
function parseHHMM(text: string): number | null {
  if (!/^\d{1,2}:\d{2}$/.test(text)) return null;
  const [hRaw, mRaw] = text.split(":");
  const h = Number(hRaw);
  const m = Number(mRaw);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  const value = h * 60 + m;
  if (value >= SCHEDULE_DAY_TWO_MINUTES) return null;
  return value;
}

/** End of an event's booked span. Zero-duration / null events occupy a single
 *  minute, so two distinct events at the same minute still register as a
 *  collision via the `===` branch in `findConflictingEvent`. */
function eventEndMinutes(e: { starts_at_minutes: number; duration_minutes: number | null }) {
  return e.starts_at_minutes + (e.duration_minutes ?? 0);
}

/** Returns the first event that already covers `startMinutes`. Used by both
 *  the create/edit form (to reject saves on a busy slot) and the wand
 *  proposal (to skip suggesting items that would collide with an existing
 *  row). Pass the event currently being edited as `excludeId` so a no-op
 *  resave doesn't flag the row as overlapping with itself. */
function findConflictingEvent(
  startMinutes: number,
  events: ScheduleEvent[],
  excludeId: number | null,
): ScheduleEvent | null {
  for (const ev of events) {
    if (excludeId !== null && ev.id === excludeId) continue;
    const start = ev.starts_at_minutes;
    const end = eventEndMinutes(ev);
    if (end > start) {
      if (startMinutes >= start && startMinutes < end) return ev;
    } else if (startMinutes === start) {
      return ev;
    }
  }
  return null;
}

/** A beat's booked span as a half-open minute range. A beat with no duration
 *  still takes one minute, so two beats starting at the same minute collide. */
function bookedWindow(startMinutes: number, durationMinutes: number | null) {
  const end = startMinutes + (durationMinutes ?? 0);
  return { start: startMinutes, end: end > startMinutes ? end : startMinutes + 1 };
}

function windowsOverlap(a: { start: number; end: number }, b: { start: number; end: number }) {
  return Math.max(a.start, b.start) < Math.min(a.end, b.end);
}

/** Every beat whose booked span overlaps another's, keyed by id, with the beats
 *  it overlaps. Saving never refuses a clash; the schedule shows it in red. */
function collisionsByEvent(events: ScheduleEvent[]): Map<number, ScheduleEvent[]> {
  const out = new Map<number, ScheduleEvent[]>();
  for (const [i, a] of events.entries()) {
    const wa = bookedWindow(a.starts_at_minutes, a.duration_minutes);
    for (const b of events.slice(i + 1)) {
      if (!windowsOverlap(wa, bookedWindow(b.starts_at_minutes, b.duration_minutes))) continue;
      out.set(a.id, [...(out.get(a.id) ?? []), b]);
      out.set(b.id, [...(out.get(b.id) ?? []), a]);
    }
  }
  return out;
}

/** Red line naming the beats a row overlaps. Rendered in every view so a clash
 *  reads the same whichever layout the couple is looking at. */
function CollisionNote({
  partners,
  locale,
}: {
  partners: ScheduleEvent[];
  locale: Locale;
}) {
  const { t } = useT();
  const names = partners.map((p) => localizeKnownLabel(p.label, locale)).join(", ");
  return (
    <span className="inline-flex min-w-0 items-center gap-1 font-medium text-red-600 dark:text-red-400">
      <AlertTriangle size={12} strokeWidth={1.5} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{t("schedule.collision_with", { labels: names })}</span>
    </span>
  );
}

/** The lane a typed name refers to: same name, ignoring case and outer space. */
function findLaneByName(
  categories: ScheduleCategory[],
  name: string,
  locale: Locale,
): ScheduleCategory | undefined {
  const wanted = name.trim().toLocaleLowerCase(locale);
  if (!wanted) return undefined;
  return categories.find((c) => c.name.trim().toLocaleLowerCase(locale) === wanted);
}

/** Height in pixels for a proportional gap spacer. 1.5 px per minute,
 *  clamped to [12, 80] so tiny gaps stay visible and huge ones stay compact. */
function gapPx(minutes: number): number {
  return Math.min(64, Math.max(20, Math.round(minutes * 1.5)));
}

/** Height in pixels for a timed event row in proportional view.
 *  Same 1.5 px/min scale as gapPx so events and gaps read on a shared axis.
 *  Minimum 48 px so even a very short event has room for its label. */
function eventRowPx(minutes: number): number {
  return Math.max(48, Math.round(minutes * 1.5));
}

/** The four ways a run of show can be read. Named once so the view switcher
 *  and the page's own state cannot drift apart on the string values. */
type ViewMode = "timeline" | "list" | "proportional" | "gantt";

export default function SchedulePage() {
  const { t, locale } = useT();
  useDocumentMeta("seo.schedule_title", "seo.schedule_description");
  const toast = useToast();
  const confirm = useConfirm();
  const [events, setEvents] = useState<ScheduleEvent[]>([]);
  const [categories, setCategories] = useState<ScheduleCategory[]>([]);
  const [links, setLinks] = useState<ScheduleLink[]>([]);
  const [lanesOpen, setLanesOpen] = useState(false);
  const [suppliers, setSuppliers] = useState<CoupleSupplier[]>([]);
  const [couple, setCouple] = useState<Couple | null>(null);
  // The directory vendor behind the couple's venue pick, or null when they
  // picked a DIY venue / nothing. Only the header's venue link needs it.
  const [venueVendor, setVenueVendor] = useState<DirectorySupplier | null>(null);
  // Whether that lookup has settled. Until it has we can't know where the venue
  // label should point, and a link that resolves to the hub for its first
  // moment would send an early click to the wrong page — so the label stays
  // plain text until we know the answer.
  const [venueResolved, setVenueResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<DrawerInit | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [wandOpen, setWandOpen] = useState(false);
  const [wandApplying, setWandApplying] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("timeline");

  async function refresh() {
    try {
      const r = await scheduleApi.list();
      setEvents(r.events);
      setCategories(r.categories ?? []);
      setLinks(r.links ?? []);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    } finally {
      setLoading(false);
    }
    // Suppliers power the run-sheet "supplier" select only — best-effort, so a
    // failure here never blanks the schedule itself.
    try {
      const s = await coupleSupplierApi.list();
      setSuppliers(s.suppliers ?? []);
    } catch {
      // ignore — the select just stays empty
    }
    // Couple powers the day-summary header (names, date, venue, headcount).
    // Best-effort — a failure just hides the summary, the schedule still loads.
    try {
      const c = await coupleApi.current();
      setCouple(c.couple);
    } catch {
      // ignore — summary card stays hidden
    }
    // The venue pick + venue-category directory turn the header's venue label
    // into a link to that vendor's card. Best-effort and last: without them the
    // label still renders, it just falls back to the vendors hub.
    try {
      const [p, d] = await Promise.all([picksApi.list(), supplierApi.list("venue")]);
      const pick = (p.picks ?? []).find((x) => x.category === "venue");
      const dir = pick ? (d.suppliers ?? []).find((s) => s.id === pick.supplier_id) : undefined;
      setVenueVendor(dir ?? null);
    } catch {
      // ignore — venue label links to the hub
    } finally {
      setVenueResolved(true);
    }
  }

  // id → name for rendering the supplier a run-sheet beat belongs to.
  const supplierNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of suppliers) m.set(s.id, s.name);
    return m;
  }, [suppliers]);

  useEffect(() => {
    void refresh();
  }, []);

  async function onDelete(event: ScheduleEvent) {
    const ok = await confirm({
      title: t("schedule.delete_confirm_title"),
      body: t("schedule.delete_confirm_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    const snapshot = events;
    setEvents((prev) => prev.filter((e) => e.id !== event.id));
    setLinks((prev) => prev.filter((l) => l.a_event_id !== event.id && l.b_event_id !== event.id));
    try {
      await scheduleApi.remove(event.id);
    } catch (e) {
      setEvents(snapshot);
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Flip a beat's "key moment" flag — these are the (max 4) events the public
   *  wedding site shows in its one-row "A nap menete". Optimistic, with a
   *  client-side cap check so we don't even round-trip a doomed 5th. */
  async function onToggleKey(event: ScheduleEvent) {
    const turningOn = !event.is_key_moment;
    if (turningOn && events.filter((e) => e.is_key_moment).length >= MAX_KEY_MOMENTS) {
      toast.error(t("schedule.key_moment_max", { n: MAX_KEY_MOMENTS }));
      return;
    }
    const snapshot = events;
    setEvents((prev) =>
      prev.map((e) => (e.id === event.id ? { ...e, is_key_moment: turningOn } : e)),
    );
    try {
      const r = await scheduleApi.update(
        event.id,
        { is_key_moment: turningOn },
        { ifMatch: event.updated_at },
      );
      setEvents((prev) => prev.map((e) => (e.id === event.id ? r.event : e)));
    } catch (e) {
      setEvents(snapshot);
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Drag-to-reschedule from the Gantt. A clash is allowed and shown in red
   *  rather than refused. Optimistic, rolled back on failure, and guarded by
   *  the row's own updated_at like every other write. */
  async function onMove(event: ScheduleEvent, startsAt: number) {
    if (startsAt === event.starts_at_minutes) return;
    const snapshot = events;
    setEvents((prev) =>
      prev.map((e) => (e.id === event.id ? { ...e, starts_at_minutes: startsAt } : e)),
    );
    try {
      const r = await scheduleApi.update(
        event.id,
        { starts_at_minutes: startsAt },
        { ifMatch: event.updated_at },
      );
      // Beats tied to this one moved with it; take their new positions too.
      setEvents((prev) => mergeScheduleEvents(prev, [r.event, ...r.moved]));
    } catch (e) {
      setEvents(snapshot);
      if (e instanceof ApiError && e.status === 409) {
        toast.error(t("schedule.save_conflict"));
        await refresh();
        return;
      }
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
    }
  }

  /** Bulk-create wand picks sequentially. Mirrors PlanningPage's pattern so
   *  a mid-run failure still leaves a coherent prefix behind, and the
   *  successful rows still land in state. */
  async function onApplyWand(
    picks: { label: string; starts_at_minutes: number; duration_minutes: number | null }[],
  ): Promise<number> {
    if (picks.length === 0) return 0;
    setWandApplying(true);
    let added = 0;
    const created: ScheduleEvent[] = [];
    try {
      for (const pick of picks) {
        const r = await scheduleApi.create({
          label: pick.label,
          starts_at_minutes: pick.starts_at_minutes,
          duration_minutes: pick.duration_minutes,
        });
        created.push(r.event);
        added += 1;
      }
      setEvents((prev) => [...prev, ...created]);
      if (added > 0) {
        toast.success(t("schedule.wand_apply_done", { count: added }));
        setWandOpen(false);
      }
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t("common.error_generic"));
      if (created.length > 0) setEvents((prev) => [...prev, ...created]);
    } finally {
      setWandApplying(false);
    }
    return added;
  }

  async function onDownloadPdf() {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    try {
      const blob = await fetchPdfBlob(schedulePdfUrl);
      const typed =
        blob.type === "application/pdf" ? blob : blob.slice(0, blob.size, "application/pdf");
      const url = URL.createObjectURL(typed);
      const a = document.createElement("a");
      a.href = url;
      a.download = "weddly-schedule.pdf";
      a.click();
      // Give the browser a beat to actually start the download before we
      // revoke — Safari otherwise occasionally drops the click.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error(t("common.error_generic"));
    } finally {
      setDownloadingPdf(false);
    }
  }

  const sortedEvents = useMemo(
    () =>
      [...events].sort((a, b) => {
        if (a.starts_at_minutes !== b.starts_at_minutes) {
          return a.starts_at_minutes - b.starts_at_minutes;
        }
        if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
        return a.id - b.id;
      }),
    [events],
  );
  const collisions = useMemo(() => collisionsByEvent(sortedEvents), [sortedEvents]);

  return (
    <>
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <PlanningRouteLinks />
        {/* Labelled actions, not a row of unlabelled glyphs: the toolbar used
            to be five icon-only buttons whose labels only existed as browser
            tooltips, which is the least discoverable control shape there is.
            The tour's two steps (build a run of show / export a PDF) point at
            this row, so it keeps the `schedule-toolbar` target. */}
        <div
          data-tour-target="schedule-toolbar"
          className="flex flex-wrap items-center gap-2 sm:ml-auto"
        >
          <ToolbarButton
            icon={<Download size={16} aria-hidden="true" />}
            label={t("schedule.download_pdf")}
            onClick={onDownloadPdf}
            disabled={downloadingPdf || sortedEvents.length === 0}
          />
          <ToolbarButton
            icon={<Wand2 size={16} aria-hidden="true" />}
            label={t("schedule.wand_button")}
            title={t("schedule.wand_button_hint")}
            onClick={() => setWandOpen(true)}
          />
          <button
            type="button"
            className="btn-primary inline-flex min-h-tap items-center gap-2"
            onClick={() => setEditing({ event: null })}
          >
            <Plus size={16} aria-hidden="true" />
            {t("schedule.add_event")}
          </button>
        </div>
      </header>

      {!loading && sortedEvents.length > 0 && (
        <ScheduleHero
          couple={couple}
          events={sortedEvents}
          locale={locale}
          venueVendor={venueVendor}
          venueResolved={venueResolved}
          viewMode={viewMode}
          onViewMode={setViewMode}
        />
      )}

      {loading ? (
        <ScheduleListSkeleton />
      ) : sortedEvents.length === 0 ? (
        <div className="card stationery overflow-hidden p-0">
          <div className="flex flex-col items-center px-6 py-12 text-center">
            <span
              aria-hidden="true"
              className="flex h-14 w-14 items-center justify-center rounded-full bg-paper-100 text-ink-700 ring-1 ring-paper-300 dark:bg-umber-700 dark:text-paper-100 dark:ring-umber-600"
            >
              <CalendarClock size={24} strokeWidth={1.5} />
            </span>
            <h3 className="mt-4 font-grotesk text-xl font-semibold tracking-tight text-ink-900 dark:text-paper-50">
              {t("schedule.empty_title")}
            </h3>
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-ink-600 dark:text-umber-200">
              {t("schedule.empty_body")}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                className="btn-primary inline-flex min-h-tap items-center gap-2"
                onClick={() => setWandOpen(true)}
              >
                <Wand2 size={16} aria-hidden="true" />
                {t("schedule.wand_button")}
              </button>
            </div>
          </div>
        </div>
      ) : viewMode === "timeline" ? (
        <ScheduleTimelineView
          events={sortedEvents}
          collisions={collisions}
          locale={locale}
          supplierNameById={supplierNameById}
          onEdit={(event) => setEditing({ event })}
        />
      ) : viewMode === "gantt" ? (
        <ScheduleGanttView
          events={sortedEvents}
          collisions={collisions}
          categories={categories}
          locale={locale}
          supplierNameById={supplierNameById}
          onEdit={(event) => setEditing({ event })}
          onMove={(event, startsAt) => void onMove(event, startsAt)}
          onOpenLanes={() => setLanesOpen(true)}
        />
      ) : (
        <ul
          data-tour-target="schedule-events"
          className={`card p-0 ${viewMode === "list" ? "divide-y divide-paper-200 dark:divide-umber-700" : ""}`}
        >
          {sortedEvents.map((event, i) => {
            const prev = i > 0 ? (sortedEvents[i - 1] ?? null) : null;
            const gapMinutes =
              viewMode === "proportional" && prev !== null
                ? Math.max(0, event.starts_at_minutes - eventEndMinutes(prev))
                : 0;
            // In proportional mode, timed events get a height scaled to their
            // duration; open-ended events stay at the natural py-3 row height.
            const propH =
              viewMode === "proportional" && event.duration_minutes !== null
                ? eventRowPx(event.duration_minutes)
                : null;
            const BeatIcon = iconForBeat(event.label);
            const partners = collisions.get(event.id) ?? [];
            return (
              <Fragment key={event.id}>
                {viewMode === "proportional" &&
                  i > 0 &&
                  (gapMinutes === 0 ? (
                    <li
                      aria-hidden="true"
                      className="border-t border-paper-200 dark:border-umber-700"
                    />
                  ) : (
                    <li
                      aria-hidden="true"
                      style={{ height: `${gapPx(gapMinutes)}px` }}
                      className="relative flex items-center justify-center"
                    >
                      <span className="absolute inset-x-4 top-1/2 h-px -translate-y-1/2 bg-paper-200 dark:bg-umber-700" />
                      <span className="relative select-none rounded-full bg-paper-100 px-2.5 py-0.5 text-[10px] font-medium tabular-nums text-ink-400 dark:bg-umber-700 dark:text-umber-300">
                        {t("schedule.gap_label", { n: gapMinutes })}
                      </span>
                    </li>
                  ))}
                <li
                  className={`group relative flex items-center gap-3 px-4 transition-colors hover:bg-paper-100/60 dark:hover:bg-umber-700 sm:gap-4 ${propH === null ? "py-3" : ""} ${partners.length > 0 ? "bg-red-50 hover:bg-red-100 dark:bg-red-950/40 dark:hover:bg-red-950/60" : ""}`}
                  style={propH !== null ? { height: `${propH}px` } : undefined}
                >
                  {/* A key moment is a beat the wedding site shows, so the row
                  says so with a blush spine rather than only a filled star. */}
                  {event.is_key_moment && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 left-0 w-[3px] bg-blush-400"
                    />
                  )}
                  {/* Same beat glyph the timeline draws, so the two views read
                  as one document. Decorative: the row button carries the name. */}
                  <span
                    aria-hidden="true"
                    className={`hidden h-9 w-9 shrink-0 items-center justify-center rounded-full ring-1 sm:inline-flex ${
                      event.is_key_moment
                        ? "bg-blush-100 text-blush-600 ring-blush-200 dark:bg-blush-400/20 dark:text-blush-300 dark:ring-blush-400/40"
                        : "bg-paper-100 text-ink-600 ring-paper-300 dark:bg-umber-700 dark:text-paper-100 dark:ring-umber-600"
                    }`}
                  >
                    <BeatIcon size={15} strokeWidth={1.5} />
                  </span>
                  {/* The big edit hit-area is a `<button>` so keyboard users get
                  a real Tab stop. We keep the delete action as a sibling
                  button rather than nesting inside it (nested interactive
                  controls break a11y trees + violate HTML semantics). */}
                  <button
                    type="button"
                    onClick={() => setEditing({ event })}
                    aria-label={t("schedule.edit_event")}
                    className="flex min-w-0 flex-1 items-center gap-4 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-300 focus-visible:ring-offset-2"
                  >
                    <span className="flex min-w-[4.5rem] shrink-0 flex-col items-start gap-1 leading-none">
                      <span className="stat-num text-base font-semibold tabular-nums text-ink-900 dark:text-paper-50">
                        {formatHHMM(event.starts_at_minutes)}
                        {isDayTwo(event.starts_at_minutes) && (
                          <sup className="ml-0.5 text-[9px] font-semibold text-blush-600 dark:text-blush-300">
                            +1
                          </sup>
                        )}
                      </span>
                      {event.duration_minutes !== null && event.duration_minutes > 0 && (
                        <span className="stat-num text-[11px] tabular-nums text-ink-400 dark:text-umber-300">
                          –{formatHHMM(event.starts_at_minutes + event.duration_minutes)}
                        </span>
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-grotesk text-[15px] font-semibold leading-snug text-ink-900 dark:text-paper-50">
                        {localizeKnownLabel(event.label, locale)}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500 dark:text-umber-300">
                        {event.duration_minutes !== null ? (
                          <span className="inline-flex items-center gap-1">
                            <Clock size={12} aria-hidden="true" />
                            {t("schedule.duration_unit", { n: event.duration_minutes })}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-ink-400 dark:text-umber-400">
                            <Infinity size={12} aria-hidden="true" />
                            {t("schedule.open_ended")}
                          </span>
                        )}
                        {event.location && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin size={12} aria-hidden="true" />
                            {event.location}
                          </span>
                        )}
                        {event.responsible && (
                          <span className="inline-flex items-center gap-1">
                            <User size={12} aria-hidden="true" />
                            {event.responsible}
                          </span>
                        )}
                        {event.couple_supplier_id &&
                          supplierNameById.get(event.couple_supplier_id) && (
                            <span className="inline-flex items-center gap-1 text-umber-600 dark:text-umber-300">
                              <Briefcase size={12} aria-hidden="true" />
                              {supplierNameById.get(event.couple_supplier_id)}
                            </span>
                          )}
                        {event.notes && (
                          <span className="truncate text-ink-400 dark:text-umber-400">
                            {event.notes.length > 80 ? `${event.notes.slice(0, 80)}…` : event.notes}
                          </span>
                        )}
                        {partners.length > 0 && (
                          <CollisionNote partners={partners} locale={locale} />
                        )}
                      </span>
                    </span>
                  </button>
                  <div className="ml-auto flex shrink-0 items-center gap-0 sm:gap-1 sm:[@media(hover:hover)]:opacity-0 sm:[@media(hover:hover)]:group-focus-within:opacity-100 sm:[@media(hover:hover)]:group-hover:opacity-100">
                    <button
                      type="button"
                      aria-label={t("schedule.key_moment_toggle")}
                      title={t("schedule.key_moment_toggle")}
                      aria-pressed={event.is_key_moment}
                      className={`inline-flex h-11 w-11 items-center justify-center rounded-full sm:h-7 sm:w-7 transition-colors ${
                        event.is_key_moment
                          ? "text-blush-600 hover:bg-blush-100 dark:text-blush-300 dark:hover:bg-blush-400/15"
                          : "text-ink-400 hover:bg-paper-200 hover:text-ink-700 dark:text-umber-400 dark:hover:bg-umber-700 dark:hover:text-paper-100"
                      }`}
                      onClick={() => void onToggleKey(event)}
                    >
                      <Star size={14} fill={event.is_key_moment ? "currentColor" : "none"} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("schedule.edit_event")}
                      title={t("schedule.edit_event")}
                      className="inline-flex h-11 w-11 items-center justify-center rounded-full sm:h-7 sm:w-7 text-ink-500 transition-colors hover:bg-paper-200 hover:text-ink-800 dark:text-umber-300 dark:hover:bg-umber-700 dark:hover:text-paper-100"
                      onClick={() => setEditing({ event })}
                    >
                      <Pencil size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label={t("schedule.delete_event")}
                      title={t("schedule.delete_event")}
                      className="inline-flex h-11 w-11 items-center justify-center rounded-full sm:h-7 sm:w-7 text-blush-700 transition-colors hover:bg-blush-100 dark:text-blush-300 dark:hover:bg-blush-400/15"
                      onClick={() => void onDelete(event)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </li>
              </Fragment>
            );
          })}
        </ul>
      )}

      {lanesOpen && (
        <ScheduleLanesDialog
          categories={categories}
          suppliers={suppliers}
          onClose={() => setLanesOpen(false)}
          onCreated={(c) => setCategories((prev) => [...prev, c])}
          onUpdated={(c) => setCategories((prev) => prev.map((x) => (x.id === c.id ? c : x)))}
          onDeleted={(id) => {
            // The server moves the lane's beats back to the general timeline;
            // mirror that here so the chart does not wait for a refetch.
            setCategories((prev) => prev.filter((x) => x.id !== id));
            setEvents((prev) =>
              prev.map((e) => (e.category_id === id ? { ...e, category_id: null } : e)),
            );
          }}
        />
      )}

      {editing && (
        <ScheduleEventDialog
          init={editing}
          events={events}
          suppliers={suppliers}
          categories={categories}
          onClose={() => setEditing(null)}
          links={links}
          onSaved={(saved, moved) => {
            setEditing(null);
            setEvents((prev) => mergeScheduleEvents(prev, [saved, ...moved]));
          }}
          onLinkCreated={(link, moved) => {
            setLinks((prev) => [...prev, link]);
            setEvents((prev) => mergeScheduleEvents(prev, moved));
          }}
          onLinkRemoved={(id) => setLinks((prev) => prev.filter((l) => l.id !== id))}
          onCategoryCreated={(c) => setCategories((prev) => [...prev, c])}
          onConflict={async () => {
            // Server-detected concurrent edit — refetch so the form reopens
            // against the freshest copy.
            await refresh();
          }}
        />
      )}

      {wandOpen && (
        <ScheduleWandDialog
          locale={locale}
          existingEvents={events}
          applying={wandApplying}
          onClose={() => {
            if (!wandApplying) setWandOpen(false);
          }}
          onApply={onApplyWand}
        />
      )}
    </>
  );
}

/** Run-of-show view: a time rail on the left and one card per beat. The old
 *  markup zig-zagged the beats either side of a centred spine, which read as a
 *  zigzag rather than as a day — and it gave the start/end pair nowhere but the
 *  card, so the eye had to re-parse it every row. Time lives in its own column
 *  (start over end, exactly like the list view), and the rail carries only the
 *  beat glyph. */
function ScheduleTimelineView({
  events,
  collisions,
  locale,
  supplierNameById,
  onEdit,
}: {
  events: ScheduleEvent[];
  collisions: Map<number, ScheduleEvent[]>;
  locale: Locale;
  supplierNameById: Map<string, string>;
  onEdit: (event: ScheduleEvent) => void;
}) {
  const { t } = useT();
  return (
    <ol data-tour-target="schedule-events" className="mx-auto mt-1 max-w-3xl space-y-2.5">
      {events.map((event, i) => {
        const isLast = i === events.length - 1;
        const durationMin = event.duration_minutes ?? 0;
        const timed = event.duration_minutes !== null && event.duration_minutes > 0;
        const end = timed ? formatHHMM(event.starts_at_minutes + durationMin) : null;
        const day2 = isDayTwo(event.starts_at_minutes);
        const Icon = iconForBeat(event.label);
        const supplierName = event.couple_supplier_id
          ? (supplierNameById.get(event.couple_supplier_id) ?? null)
          : null;
        const partners = collisions.get(event.id) ?? [];

        return (
          <li
            key={event.id}
            className="group grid grid-cols-[3rem_1.75rem_minmax(0,1fr)] items-start gap-x-2 sm:grid-cols-[4.25rem_2.25rem_minmax(0,1fr)] sm:gap-x-3"
          >
            {/* Time: start over end, tabular, right-aligned against the rail. */}
            <div className="pt-3 text-right">
              <div className="stat-num text-[15px] font-semibold leading-none text-ink-900 dark:text-paper-50">
                {formatHHMM(event.starts_at_minutes)}
                {day2 && (
                  <sup className="ml-0.5 text-[9px] font-semibold text-blush-600 dark:text-blush-300">
                    +1
                  </sup>
                )}
              </div>
              {end && (
                <div className="stat-num mt-1.5 text-[11px] leading-none text-ink-400 dark:text-umber-400">
                  –{end}
                </div>
              )}
            </div>

            {/* Rail: hairline spine, punched through by the beat's glyph. The
                ring is the page background, which is what cuts the line. */}
            <div className="relative flex justify-center">
              {!isLast && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-[-0.625rem] left-1/2 top-8 w-px -translate-x-1/2 bg-paper-300 dark:bg-umber-700"
                />
              )}
              <span
                aria-hidden="true"
                className={`relative z-10 mt-1.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-4 ring-paper-100 dark:ring-umber-900 ${
                  event.is_key_moment
                    ? "bg-blush-500 text-paper-50"
                    : "bg-paper-50 text-ink-700 ring-1 ring-paper-300 dark:bg-umber-700 dark:text-paper-100 dark:ring-umber-600"
                }`}
              >
                <Icon size={15} strokeWidth={1.5} />
              </span>
            </div>

            <button
              type="button"
              onClick={() => onEdit(event)}
              className={`w-full rounded-xl border p-3 text-left transition-colors hover:bg-paper-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-300 focus-visible:ring-offset-2 dark:bg-umber-800 dark:hover:bg-umber-700 ${
                partners.length > 0
                  ? "border-red-500 bg-red-50 dark:border-red-400 dark:bg-red-950/40"
                  : event.is_key_moment
                    ? "border-blush-200 bg-blush-50/40 dark:border-blush-400/40 dark:bg-umber-800"
                    : "border-paper-300 bg-paper-50 dark:border-umber-700"
              }`}
            >
              <div className="flex items-center gap-2">
                <span className="font-grotesk text-[15px] font-semibold leading-snug text-ink-900 dark:text-paper-50">
                  {localizeKnownLabel(event.label, locale)}
                </span>
                {event.is_key_moment && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-blush-100 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-blush-700 dark:bg-blush-400/20 dark:text-blush-300">
                    <Star size={9} fill="currentColor" aria-hidden="true" />
                    {t("schedule.guest_visible_badge")}
                  </span>
                )}
                <Pencil
                  size={12}
                  aria-hidden="true"
                  className="ml-auto shrink-0 text-ink-400 opacity-0 transition-opacity group-hover:opacity-60"
                />
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500 dark:text-umber-300">
                {timed ? (
                  <span className="inline-flex items-center gap-1">
                    <Clock size={11} aria-hidden="true" />
                    {t("schedule.duration_unit", { n: durationMin })}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-ink-400 dark:text-umber-400">
                    <Infinity size={11} aria-hidden="true" />
                    {t("schedule.open_ended")}
                  </span>
                )}
                {event.location && (
                  <span className="inline-flex items-center gap-1">
                    <MapPin size={11} aria-hidden="true" />
                    {event.location}
                  </span>
                )}
                {event.responsible && (
                  <span className="inline-flex items-center gap-1">
                    <User size={11} aria-hidden="true" />
                    {event.responsible}
                  </span>
                )}
                {supplierName && (
                  <span className="inline-flex items-center gap-1 text-umber-600 dark:text-umber-300">
                    <Briefcase size={11} aria-hidden="true" />
                    {supplierName}
                  </span>
                )}
              </div>
              {partners.length > 0 && (
                <div className="mt-2 text-xs">
                  <CollisionNote partners={partners} locale={locale} />
                </div>
              )}
              {event.notes && (
                <p className="mt-2 border-t border-paper-200 pt-2 text-xs leading-relaxed text-ink-500 dark:border-umber-700 dark:text-umber-300">
                  {event.notes}
                </p>
              )}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Axis for the Gantt view: the run's span, snapped outward to the hour so the
 *  tick labels land on the grid. A one-hour floor keeps a single short beat
 *  from stretching across the whole track. */
function ganttAxis(events: ScheduleEvent[]): { start: number; end: number } {
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const e of events) {
    const end =
      e.duration_minutes !== null && e.duration_minutes > 0
        ? e.starts_at_minutes + e.duration_minutes
        : e.starts_at_minutes;
    lo = Math.min(lo, e.starts_at_minutes);
    hi = Math.max(hi, end);
  }
  const start = Math.floor(lo / 60) * 60;
  let end = Math.ceil(hi / 60) * 60;
  if (end - start < 60) end = start + 60;
  return { start, end };
}

/** Tick spacing scales with the span so the labels never crowd: hourly for a
 *  working afternoon, two- and three-hourly for a full wedding day. */
function ganttTicks(axis: { start: number; end: number }): number[] {
  const span = axis.end - axis.start;
  const step = span <= 360 ? 60 : span <= 840 ? 120 : 180;
  const ticks: number[] = [];
  for (let m = axis.start; m <= axis.end; m += step) ticks.push(m);
  return ticks;
}

/** Gantt view of the run of show: one row per beat, each beat a bar on a
 *  shared clock. Where the list reads a sequence, this reads a span, so
 *  overlaps and dead air show up as shape rather than as arithmetic. Beats
 *  without a duration have no length to draw, so they render as a short
 *  marker at their start instead of disappearing.
 *
 *  Beats are grouped into lanes (the general timeline, then one per lane the
 *  couple made). A lane header only appears once there is at least one lane,
 *  so a schedule that never used lanes looks exactly as it always did. Drag a
 *  bar along the clock to move the beat; the move snaps to 5 minutes. */
function ScheduleGanttView({
  events,
  collisions,
  categories,
  locale,
  supplierNameById,
  onEdit,
  onMove,
  onOpenLanes,
}: {
  events: ScheduleEvent[];
  collisions: Map<number, ScheduleEvent[]>;
  categories: ScheduleCategory[];
  locale: Locale;
  supplierNameById: Map<string, string>;
  onEdit: (event: ScheduleEvent) => void;
  onMove: (event: ScheduleEvent, startsAt: number) => void;
  onOpenLanes: () => void;
}) {
  const { t } = useT();
  const axis = useMemo(() => ganttAxis(events), [events]);
  const ticks = useMemo(() => ganttTicks(axis), [axis]);
  const span = axis.end - axis.start;
  const pct = (minutes: number) => ((minutes - axis.start) / span) * 100;
  const lanes = useMemo(() => groupIntoLanes(events, categories), [events, categories]);
  const showLaneHeaders = categories.length > 0;

  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-xs text-ink-500 dark:text-umber-300">{t("schedule.lane_drag_hint")}</p>
        <ToolbarButton
          icon={<Layers size={14} strokeWidth={1.5} aria-hidden="true" />}
          label={t("schedule.lanes_button")}
          onClick={onOpenLanes}
        />
      </div>
      {/* overflow-x-clip, not auto: an auto/scroll ancestor would make this card
          its own scroll box, and the time axis would stick to a card that never
          scrolls. clip keeps the bars inside the rounded corners without creating
          one. The axis pins just under the app header (sticky top-0, ~69px). */}
      <div data-tour-target="schedule-events" className="card overflow-x-clip p-0">
        <div>
          <div className="sticky top-[4.5rem] z-10 grid grid-cols-[9rem_minmax(0,1fr)] border-b border-paper-200 bg-white dark:border-umber-700 dark:bg-umber-800">
            <span aria-hidden="true" />
            <div className="relative h-8">
              {ticks.map((m) => (
                <span
                  key={m}
                  className="stat-num absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-[10px] tabular-nums text-ink-400 dark:text-umber-300"
                  style={{ left: `${pct(m)}%` }}
                >
                  {formatHHMM(m)}
                </span>
              ))}
            </div>
          </div>

          {lanes.map((lane) => (
            <Fragment key={lane.key}>
              {showLaneHeaders && (
                <div className="grid grid-cols-[9rem_minmax(0,1fr)] border-b border-paper-200 bg-paper-100/60 dark:border-umber-700 dark:bg-umber-700/40">
                  <div className="flex min-w-0 flex-col justify-center gap-0.5 px-4 py-2">
                    <span className="truncate font-grotesk text-xs font-semibold text-ink-900 dark:text-paper-50">
                      {lane.category ? lane.category.name : t("schedule.lane_general")}
                    </span>
                    <span className="truncate text-[11px] text-ink-500 dark:text-umber-300">
                      {lane.category
                        ? (lane.category.couple_supplier_id &&
                            supplierNameById.get(lane.category.couple_supplier_id)) ||
                          t("schedule.lane_no_vendor")
                        : t("schedule.lane_general_hint")}
                    </span>
                  </div>
                </div>
              )}
              <ol>
                {lane.events.length === 0 ? (
                  <li className="grid grid-cols-[9rem_minmax(0,1fr)] border-b border-paper-200 last:border-b-0 dark:border-umber-700">
                    <span aria-hidden="true" />
                    <span className="px-3 py-3 text-xs text-ink-400 dark:text-umber-300">
                      {t("schedule.lane_empty")}
                    </span>
                  </li>
                ) : (
                  lane.events.map((event) => (
                    <GanttBeatRow
                      key={event.id}
                      event={event}
                      partners={collisions.get(event.id) ?? []}
                      locale={locale}
                      span={span}
                      ticks={ticks}
                      pct={pct}
                      onEdit={onEdit}
                      onMove={onMove}
                    />
                  ))
                )}
              </ol>
            </Fragment>
          ))}
        </div>
      </div>
    </>
  );
}

/** One beat as a Gantt row. The track is the drag handle: press and move
 *  horizontally to slide the bar along the clock, release to commit. A press
 *  that never travels past the threshold is a click and opens the editor, as
 *  the whole row always has. */
function GanttBeatRow({
  event,
  partners,
  locale,
  span,
  ticks,
  pct,
  onEdit,
  onMove,
}: {
  event: ScheduleEvent;
  /** Beats this one overlaps; non-empty paints the row red. */
  partners: ScheduleEvent[];
  locale: Locale;
  span: number;
  ticks: number[];
  pct: (minutes: number) => number;
  onEdit: (event: ScheduleEvent) => void;
  onMove: (event: ScheduleEvent, startsAt: number) => void;
}) {
  const { t } = useT();
  const trackRef = useRef<HTMLSpanElement>(null);
  const press = useRef<{ pointerId: number; startX: number; width: number; moved: boolean } | null>(
    null,
  );
  // Set when a drag ends so the click that follows the release does not also
  // open the editor. Cleared on the next tick in case no click follows.
  const swallowClick = useRef(false);
  // Snapped minutes the bar is currently displaced by, plus the track width it
  // was measured against. Null when not dragging.
  const [preview, setPreview] = useState<{ minutes: number; width: number } | null>(null);

  const duration = event.duration_minutes ?? 0;
  const timed = duration > 0;
  const shift = preview?.minutes ?? 0;
  const displayStart = movedStart(event.starts_at_minutes, shift);
  const endMinutes = displayStart + duration;
  const left = pct(event.starts_at_minutes);
  const width = timed ? (duration / span) * 100 : 0;
  const shiftPx = preview ? (preview.minutes / span) * preview.width : 0;

  function onPointerDown(e: ReactPointerEvent<HTMLSpanElement>) {
    if (e.button !== 0) return;
    const el = trackRef.current;
    if (!el) return;
    press.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      width: el.getBoundingClientRect().width,
      moved: false,
    };
  }

  function onPointerMove(e: ReactPointerEvent<HTMLSpanElement>) {
    const p = press.current;
    if (!p || p.pointerId !== e.pointerId) return;
    const dx = e.clientX - p.startX;
    if (!p.moved) {
      if (Math.abs(dx) < GANTT_DRAG_THRESHOLD_PX) return;
      p.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setPreview({ minutes: dragDeltaMinutes(dx, p.width, span), width: p.width });
  }

  function endPress(e: ReactPointerEvent<HTMLSpanElement>, commit: boolean) {
    const p = press.current;
    if (!p || p.pointerId !== e.pointerId) return;
    press.current = null;
    if (!p.moved) return;
    swallowClick.current = true;
    window.setTimeout(() => {
      swallowClick.current = false;
    }, 0);
    setPreview(null);
    if (!commit) return;
    const minutes = dragDeltaMinutes(e.clientX - p.startX, p.width, span);
    if (minutes !== 0) onMove(event, movedStart(event.starts_at_minutes, minutes));
  }

  return (
    <li className="border-b border-paper-200 last:border-b-0 dark:border-umber-700">
      <button
        type="button"
        onClick={() => {
          if (swallowClick.current) {
            swallowClick.current = false;
            return;
          }
          onEdit(event);
        }}
        aria-label={t("schedule.edit_event")}
        className="grid w-full grid-cols-[9rem_minmax(0,1fr)] text-left transition-colors hover:bg-paper-100/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink-300 dark:hover:bg-umber-700"
      >
        <span className="flex min-w-0 flex-col justify-center gap-0.5 px-4 py-2.5">
          <span className="truncate font-grotesk text-sm font-semibold leading-snug text-ink-900 dark:text-paper-50">
            {localizeKnownLabel(event.label, locale)}
          </span>
          <span className="stat-num text-[11px] tabular-nums text-ink-400 dark:text-umber-300">
            {formatHHMM(displayStart)}
            {isDayTwo(displayStart) && (
              <sup className="ml-0.5 text-[9px] font-semibold text-blush-600 dark:text-blush-300">
                +1
              </sup>
            )}
            {timed && `–${formatHHMM(endMinutes)}`}
          </span>
          {partners.length > 0 && (
            <span className="mt-0.5 text-[11px]">
              <CollisionNote partners={partners} locale={locale} />
            </span>
          )}
        </span>
        <span
          ref={trackRef}
          className="relative mr-3 h-12 touch-pan-y"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endPress(e, true)}
          onPointerCancel={(e) => endPress(e, false)}
        >
          {ticks.map((m) => (
            <span
              key={m}
              aria-hidden="true"
              className="absolute inset-y-0 w-px bg-paper-200 dark:bg-umber-700"
              style={{ left: `${pct(m)}%` }}
            />
          ))}
          <span
            aria-hidden="true"
            className={`absolute inset-y-2.5 cursor-grab rounded-md ${
              partners.length > 0
                ? "bg-red-600 dark:bg-red-400"
                : event.is_key_moment
                  ? "bg-blush-500"
                  : "bg-umber-600 dark:bg-umber-300"
            } ${preview ? "opacity-90 shadow-pop" : ""}`}
            style={{
              left: `${left}%`,
              width: `${width}%`,
              minWidth: "0.375rem",
              transform: shiftPx ? `translateX(${shiftPx}px)` : undefined,
            }}
          />
        </span>
      </button>
    </li>
  );
}

/** Toolbar action: an icon plus its label from sm up, icon-only below. The label
 *  is always the accessible name, so the collapsed form is never a mystery
 *  button. */
function ToolbarButton({
  icon,
  label,
  onClick,
  disabled,
  title,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title ?? label}
      aria-label={label}
      className="inline-flex min-h-tap items-center gap-2 rounded-full border border-paper-300 bg-paper-50 px-3 text-sm font-medium text-ink-700 transition-colors hover:border-ink-300 hover:bg-paper-100 hover:text-ink-900 disabled:cursor-not-allowed disabled:opacity-40 dark:border-umber-600 dark:bg-umber-800 dark:text-paper-200 dark:hover:border-umber-500 dark:hover:bg-umber-700 dark:hover:text-paper-50"
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

/** Day-of band above the schedule views: the couple and their date as an
 *  eyebrow, the page's own title + subtitle (a schedule page never had either),
 *  then the three read-outs a run of show is judged on — how many beats, the
 *  window they cover, how many guests — with the view switcher. Pure read-out
 *  over already-loaded couple + schedule data, so it costs no new fetch. */
function ScheduleHero({
  couple,
  events,
  locale,
  venueVendor,
  venueResolved,
  viewMode,
  onViewMode,
}: {
  couple: Couple | null;
  events: ScheduleEvent[];
  locale: Locale;
  venueVendor: DirectorySupplier | null;
  venueResolved: boolean;
  viewMode: ViewMode;
  onViewMode: (mode: ViewMode) => void;
}) {
  const { t } = useT();
  const first = events[0];
  if (!first) return null;

  const date = parseISODate(couple?.wedding_date ?? null);
  const dateLabel = date
    ? new Intl.DateTimeFormat(intlLocale(locale), {
        year: "numeric",
        month: "long",
        day: "numeric",
      }).format(date)
    : null;
  const venue = [couple?.venue_name, couple?.venue_city].filter(Boolean).join(", ");
  // The venue is where the whole day happens, so its name is the one label here
  // worth following: it opens the vendor's card (rates, phone, map) rather than
  // making the couple go hunt for it in the directory. A venue we can't tie to
  // a directory entry — DIY, free-text, or renamed off a stale pick — still
  // links, just to the vendors hub.
  const venueHref = venueVendorHref(
    venueDetachedFromPick(couple?.venue_name ?? "", venueVendor?.name) ? null : venueVendor?.id,
  );
  const guests = couple?.target_guest_count ?? null;
  return (
    <section className="relative mb-5 overflow-hidden rounded-2xl bg-paper-200 shadow-pop dark:bg-umber-800">
      {/* Two hairline clock rings behind the copy: the one piece of ornament a
          schedule earns. Behind the text at every width, never over it. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-28 -right-24 hidden h-80 w-80 rounded-full border border-paper-400/70 sm:block dark:border-umber-600/70"
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-20 -right-12 hidden h-56 w-56 rounded-full border border-paper-400/70 sm:block dark:border-umber-600/70"
      />

      <div className="relative px-5 py-6 sm:px-8 sm:py-7">
        {/* The visible couple/title lines were dropped to give the run of show room;
            the h1 stays for screen readers and the document outline. */}
        <h1 className="sr-only">{t("schedule.title")}</h1>
        {(dateLabel || venue) && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-600 dark:text-umber-200">
            {dateLabel && (
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock size={14} aria-hidden="true" className="text-ink-400" />
                {dateLabel}
              </span>
            )}
            {dateLabel && venue && (
              <span aria-hidden="true" className="text-paper-400 dark:text-umber-600">
                ·
              </span>
            )}
            {venue &&
              (venueResolved ? (
                <Link
                  to={venueHref}
                  title={t("schedule.summary_venue_link")}
                  className="inline-flex items-center gap-1.5 rounded-sm underline decoration-ink-300 underline-offset-2 transition-colors hover:text-blush-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink-700 dark:decoration-umber-500 dark:hover:text-blush-300 dark:focus-visible:ring-paper-100"
                >
                  <MapPin size={14} aria-hidden="true" className="text-ink-400" />
                  {venue}
                </Link>
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin size={14} aria-hidden="true" className="text-ink-400" />
                  {venue}
                </span>
              ))}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <SegmentedControl
            ariaLabel={t("schedule.view_mode")}
            value={viewMode}
            onChange={onViewMode}
            hideLabelsOnMobile
            options={[
              {
                value: "timeline",
                label: t("schedule.view_timeline"),
                icon: <Milestone size={14} aria-hidden="true" />,
              },
              {
                value: "list",
                label: t("schedule.view_list"),
                icon: <AlignJustify size={14} aria-hidden="true" />,
              },
              {
                value: "proportional",
                label: t("schedule.view_proportional"),
                icon: <Clock size={14} aria-hidden="true" />,
              },
              {
                value: "gantt",
                label: t("schedule.view_gantt"),
                icon: <GanttChart size={14} aria-hidden="true" />,
              },
            ]}
          />
          {guests !== null && guests > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-paper-50 px-3 py-1 text-xs font-medium text-ink-700 dark:bg-umber-700 dark:text-paper-100">
              <Users size={13} aria-hidden="true" />
              {t("schedule.summary_guests", { count: guests })}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

/** Loading placeholder for the list view: same row shape as the real thing
 *  (beat glyph · time pair · label + meta · trailing actions), so the layout
 *  does not jump when the rows land. */
function ScheduleListSkeleton() {
  const labelWidths = ["68%", "52%", "78%", "44%", "60%"];
  return (
    <ul className="card divide-y divide-paper-200 p-0 dark:divide-umber-700" aria-hidden="true">
      {labelWidths.map((w, i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3 sm:gap-4">
          <Skeleton variant="circle" width={36} height={36} />
          <div className="flex min-w-[4.5rem] shrink-0 flex-col gap-1">
            <Skeleton variant="block" width={56} height={16} rounded="md" />
            <Skeleton variant="block" width={44} height={11} rounded="md" />
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton variant="block" height={14} width={w} rounded="md" />
            <div className="flex items-center gap-3">
              <Skeleton variant="block" width={56} height={11} rounded="md" />
              <Skeleton variant="block" width={88} height={11} rounded="md" />
            </div>
          </div>
          <div className="ml-auto hidden shrink-0 items-center gap-1 sm:flex">
            <Skeleton variant="circle" width={28} />
            <Skeleton variant="circle" width={28} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function ScheduleEventDialog({
  init,
  events,
  suppliers,
  categories,
  links,
  onClose,
  onSaved,
  onConflict,
  onCategoryCreated,
  onLinkCreated,
  onLinkRemoved,
}: {
  init: DrawerInit;
  /** Ties in this couple's schedule; the editor shows the ones touching this beat. */
  links: ScheduleLink[];
  onLinkCreated: (link: ScheduleLink, moved: ScheduleEvent[]) => void;
  onLinkRemoved: (id: number) => void;
  /** All current rows, used to reject a new start time that lands inside
   *  another event's booked window. Excludes the row being edited via its id. */
  events: ScheduleEvent[];
  /** The couple's booked suppliers — offered in the run-sheet "supplier" select. */
  suppliers: CoupleSupplier[];
  /** Lanes the beat can be filed under. The general timeline is the empty choice. */
  categories: ScheduleCategory[];
  onClose: () => void;
  /** `moved` is the other beats a tie re-fitted as part of this save. */
  onSaved: (event: ScheduleEvent, moved: ScheduleEvent[]) => void;
  onConflict: () => Promise<void>;
  /** A lane typed into the editor that did not exist yet, once it is created. */
  onCategoryCreated: (category: ScheduleCategory) => void;
}) {
  const { t, locale } = useT();
  const toast = useToast();
  const existing = init.event;
  const [label, setLabel] = useState(existing?.label ?? "");
  const [time, setTime] = useState(existing ? formatHHMM(existing.starts_at_minutes) : "15:00");
  // Day-2 toggle. Stored separately from `time` (which is a wall-clock value
  // 00:00..23:59) because `<input type="time">` has no notion of which day.
  // Pre-populated from the existing row's `starts_at_minutes` so editing a
  // day-2 event opens with the box already ticked.
  const [nextDay, setNextDay] = useState<boolean>(
    existing !== null && existing.starts_at_minutes >= SCHEDULE_DAY_TWO_MINUTES,
  );
  const [duration, setDuration] = useState<string>(
    existing?.duration_minutes !== null && existing?.duration_minutes !== undefined
      ? String(existing.duration_minutes)
      : "",
  );
  const [location, setLocation] = useState(existing?.location ?? "");
  const [notes, setNotes] = useState(existing?.notes ?? "");
  const [responsible, setResponsible] = useState(existing?.responsible ?? "");
  const [coupleSupplierId, setCoupleSupplierId] = useState<string>(
    existing?.couple_supplier_id ?? "",
  );
  // The lane is typed, not picked: a name that matches an existing lane files
  // the beat there, and any other name creates the lane when the beat is saved.
  const [laneName, setLaneName] = useState<string>(
    () =>
      (existing?.category_id != null
        ? categories.find((c) => c.id === existing.category_id)?.name
        : undefined) ?? "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [timeError, setTimeError] = useState<string | null>(null);

  // Live clash check against the other beats, using the typed start AND
  // duration, so a long beat that swallows a later one is caught too. Warns
  // only; the save goes through.
  const wallNow = parseHHMM(time);
  const startNow = wallNow === null ? null : nextDay ? wallNow + SCHEDULE_DAY_TWO_MINUTES : wallNow;
  const durationNow = Number(duration.trim());
  const clashes =
    startNow === null
      ? []
      : events.filter(
          (e) =>
            e.id !== (existing?.id ?? null) &&
            windowsOverlap(
              bookedWindow(
                startNow,
                Number.isFinite(durationNow) && durationNow > 0 ? durationNow : null,
              ),
              bookedWindow(e.starts_at_minutes, e.duration_minutes),
            ),
        );

  /** The typed lane: an existing one matched by name (ignoring case), or a
   *  new lane created here. Blank is the general timeline. */
  async function resolveLane(typed: string): Promise<number | null> {
    const name = typed.trim().slice(0, SCHEDULE_MAX_CATEGORY_NAME_LEN);
    if (!name) return null;
    const match = findLaneByName(categories, name, locale);
    if (match) return match.id;
    const r = await scheduleApi.createCategory({ name, couple_supplier_id: null });
    onCategoryCreated(r.category);
    return r.category.id;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setLabelError(t("schedule.label_required"));
      return;
    }
    const wallMinutes = parseHHMM(time);
    if (wallMinutes === null) {
      setTimeError(t("schedule.time_required"));
      return;
    }
    const minutes = nextDay ? wallMinutes + SCHEDULE_DAY_TWO_MINUTES : wallMinutes;
    setLabelError(null);
    setTimeError(null);
    // Optional duration — parse to number, clamp into bounds, or leave null.
    let durationMinutes: number | null = null;
    const trimmedDuration = duration.trim();
    if (trimmedDuration !== "") {
      const parsed = Number(trimmedDuration);
      if (Number.isFinite(parsed) && parsed >= SCHEDULE_MIN_DURATION) {
        durationMinutes = Math.min(SCHEDULE_MAX_DURATION, Math.round(parsed));
      }
    }
    setSubmitting(true);
    try {
      const categoryIdResolved = await resolveLane(laneName);
      const body: UpsertScheduleEventInput = {
        label: trimmedLabel.slice(0, SCHEDULE_MAX_LABEL_LEN),
        starts_at_minutes: minutes,
        duration_minutes: durationMinutes,
        location: location.trim() ? location.trim().slice(0, SCHEDULE_MAX_LOCATION_LEN) : null,
        notes: notes.trim() ? notes.trim().slice(0, SCHEDULE_MAX_NOTES_LEN) : null,
        responsible: responsible.trim()
          ? responsible.trim().slice(0, SCHEDULE_MAX_RESPONSIBLE_LEN)
          : null,
        couple_supplier_id: coupleSupplierId || null,
        category_id: categoryIdResolved,
      };
      if (existing) {
        const r = await scheduleApi.update(existing.id, body, { ifMatch: existing.updated_at });
        onSaved(r.event, r.moved);
      } else {
        const r = await scheduleApi.create(body);
        onSaved(r.event, []);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast.error(t("schedule.save_conflict"));
        await onConflict();
        onClose();
        return;
      }
      toast.error(err instanceof ApiError ? err.message : t("schedule.save_failed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        className="flex w-full max-w-lg max-h-[85vh] flex-col overflow-hidden rounded-2xl bg-paper-50 shadow-pop dark:bg-umber-800"
        onSubmit={onSubmit}
      >
        <div className="flex items-center justify-between border-b border-paper-200 px-6 py-4 dark:border-umber-700">
          <h2 className="text-base font-semibold text-ink-900 dark:text-paper-50 font-grotesk">
            {existing ? t("schedule.edit_event") : t("schedule.add_event")}
          </h2>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={onClose}
            aria-label={t("common.cancel")}
          >
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">
          <FormRow label={t("schedule.field_label")} error={labelError}>
            <input
              className={`input ${labelError ? "input-invalid" : ""}`}
              type="text"
              value={label}
              maxLength={SCHEDULE_MAX_LABEL_LEN}
              placeholder={t("schedule.field_label_placeholder")}
              onChange={(e) => {
                setLabel(e.target.value);
                if (labelError) setLabelError(null);
              }}
              aria-invalid={labelError ? true : undefined}
              autoFocus
            />
          </FormRow>

          {/* Time, duration and the next-day toggle share one line. */}
          <div className="mb-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[6rem] flex-1">
                <TimeOfDayField
                  label={t("schedule.field_time")}
                  value={time}
                  minuteStep={5}
                  onChange={(next) => {
                    setTime(next);
                    if (timeError) setTimeError(null);
                  }}
                />
              </div>
              <div className="min-w-[6rem] flex-1">
                <label className="field-label">{t("schedule.field_duration")}</label>
                <input
                  className="input"
                  type="number"
                  min={SCHEDULE_MIN_DURATION}
                  max={SCHEDULE_MAX_DURATION}
                  inputMode="numeric"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  placeholder={t("schedule.field_duration_placeholder")}
                />
              </div>
              <label className="flex min-h-tap shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-sm text-ink-700 dark:text-paper-100">
                <input
                  type="checkbox"
                  checked={nextDay}
                  onChange={(e) => {
                    setNextDay(e.target.checked);
                    if (timeError) setTimeError(null);
                  }}
                  className="h-4 w-4 cursor-pointer rounded border-paper-300 text-ink-900 dark:border-umber-600"
                />
                <span>{t("schedule.field_next_day")}</span>
              </label>
            </div>
            {timeError && <p className="field-error mt-1">{timeError}</p>}
            {clashes.length > 0 && (
              <p className="mt-1 flex items-start gap-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                <AlertTriangle
                  size={13}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  className="mt-px shrink-0"
                />
                <span>
                  {t("schedule.collision_warning", {
                    labels: clashes.map((e) => localizeKnownLabel(e.label, locale)).join(", "),
                  })}
                </span>
              </p>
            )}
          </div>

          <FormRow label={t("schedule.field_location")}>
            <input
              className="input"
              type="text"
              value={location}
              maxLength={SCHEDULE_MAX_LOCATION_LEN}
              onChange={(e) => setLocation(e.target.value)}
              placeholder={t("schedule.field_location_placeholder")}
            />
          </FormRow>

          <FormRow label={t("schedule.field_notes")}>
            <textarea
              className="input"
              rows={3}
              value={notes}
              maxLength={SCHEDULE_MAX_NOTES_LEN}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t("schedule.field_notes_placeholder")}
            />
          </FormRow>

          {/* Lane: which track of the Gantt this beat sits on. Picking a lane
              that is linked to a vendor pre-fills the supplier, unless one is
              already chosen, so a photographer's beat is one tap, not two. */}
          <FormRow label={t("schedule.lane_field")}>
            <input
              className="input"
              type="text"
              list="schedule-lane-options"
              aria-label={t("schedule.lane_field")}
              value={laneName}
              maxLength={SCHEDULE_MAX_CATEGORY_NAME_LEN}
              placeholder={t("schedule.lane_field_placeholder")}
              onChange={(e) => {
                const next = e.target.value;
                setLaneName(next);
                const lane = findLaneByName(categories, next, locale);
                if (lane?.couple_supplier_id && !coupleSupplierId) {
                  setCoupleSupplierId(lane.couple_supplier_id);
                }
              }}
            />
            <datalist id="schedule-lane-options">
              {categories.map((c) => (
                <option key={c.id} value={c.name} />
              ))}
            </datalist>
          </FormRow>

          {/* Run-sheet fields: who runs this beat + which booked supplier. */}
          <div className="grid grid-cols-2 gap-3">
            <FormRow label={t("schedule.field_responsible")}>
              <input
                className="input"
                type="text"
                value={responsible}
                maxLength={SCHEDULE_MAX_RESPONSIBLE_LEN}
                onChange={(e) => setResponsible(e.target.value)}
                placeholder={t("schedule.field_responsible_placeholder")}
              />
            </FormRow>
            <FormRow label={t("schedule.field_supplier")}>
              <select
                className="input"
                value={coupleSupplierId}
                onChange={(e) => setCoupleSupplierId(e.target.value)}
              >
                <option value="">{t("schedule.field_supplier_none")}</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </FormRow>
          </div>
          {existing && (
            <EventLinks
              event={existing}
              events={events}
              links={links}
              onCreated={onLinkCreated}
              onRemoved={onLinkRemoved}
            />
          )}
        </div>
        <div className="flex gap-2 border-t border-paper-200 px-6 py-4 dark:border-umber-700">
          <button type="button" className="btn-ghost flex-1" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="btn-primary flex-1" disabled={submitting}>
            {submitting ? t("schedule.saving") : t("schedule.save")}
          </button>
        </div>
      </form>
    </div>
  );
}

function FormRow({
  label,
  error,
  children,
}: {
  label: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="mb-3">
      <label className="field-label">{label}</label>
      {children}
      {error ? <p className="field-error">{error}</p> : null}
    </div>
  );
}

/** Ask for start + end, scale the canonical milestone template across that
 *  window, let the couple uncheck what they don't want, then bulk-create. */
/** The wand's minute grid. A wedding run is planned in quarter hours, and a
 *  free-typed minute (14:37) is a value no one means. */
const WAND_HOURS = Array.from({ length: 24 }, (_, h) => h);

/** A time of day picked as two dropdowns, hour (00-23) and minute (00/15/30/45),
 *  instead of `<input type="time">`, whose picker accepts any minute. The value
 *  stays the `HH:MM` string the dialog already parses. */
function TimeOfDayField({
  label,
  value,
  onChange,
  trailing = null,
  minuteStep = 15,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  trailing?: ReactNode;
  minuteStep?: number;
}) {
  const [hourText, minuteText] = value.split(":");
  const hour = String(Number(hourText ?? 0)).padStart(2, "0");
  const minuteNum = Number(minuteText ?? 0);
  // A minute off the grid (a row saved before the picker existed) is kept as
  // an extra option rather than silently rounded on the next save.
  const minuteOptions = Array.from({ length: 60 / minuteStep }, (_, i) => i * minuteStep);
  if (!minuteOptions.includes(minuteNum)) {
    minuteOptions.push(minuteNum);
    minuteOptions.sort((a, b) => a - b);
  }
  const minute = String(minuteNum).padStart(2, "0");

  return (
    <div className="block text-sm">
      <span className="field-label">{label}</span>
      <div className="flex items-center gap-1.5">
        <select
          className="input"
          aria-label={`${label}, hour`}
          value={hour}
          onChange={(e) => onChange(`${e.target.value}:${minute}`)}
        >
          {WAND_HOURS.map((h) => {
            const hh = String(h).padStart(2, "0");
            return (
              <option key={hh} value={hh}>
                {hh}
              </option>
            );
          })}
        </select>
        <span aria-hidden="true" className="text-ink-500 dark:text-umber-300">
          :
        </span>
        <select
          className="input"
          aria-label={`${label}, minute`}
          value={minute}
          onChange={(e) => onChange(`${hour}:${e.target.value}`)}
        >
          {minuteOptions.map((m) => {
            const mm = String(m).padStart(2, "0");
            return (
              <option key={mm} value={mm}>
                {mm}
              </option>
            );
          })}
        </select>
        {trailing}
      </div>
    </div>
  );
}

function ScheduleWandDialog({
  locale,
  existingEvents,
  applying,
  onClose,
  onApply,
}: {
  locale: Locale;
  /** Already-saved schedule rows. Proposal entries whose start time falls
   *  inside one of these are excluded from the suggestion list. */
  existingEvents: ScheduleEvent[];
  applying: boolean;
  onClose: () => void;
  onApply: (
    picks: { label: string; starts_at_minutes: number; duration_minutes: number | null }[],
  ) => Promise<number>;
}) {
  const { t } = useT();
  const [startText, setStartText] = useState("15:00");
  const [endText, setEndText] = useState("23:00");
  // Default: nothing selected. The couple picks the milestones they actually
  // want — matches the planning task/idea wand behaviour and avoids the
  // "now uncheck 8 of 10" friction.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const startMinutes = parseHHMM(startText);
  const rawEndMinutes = parseHHMM(endText);
  // Overnight: if the user picks an end time at or before the start, treat
  // it as the small hours of the next day so the schedule scales across
  // the full party (e.g. 15:00 → 02:00 = 11h window, not "invalid").
  const overnight =
    startMinutes !== null && rawEndMinutes !== null && rawEndMinutes <= startMinutes;
  const endMinutes =
    rawEndMinutes === null || startMinutes === null
      ? rawEndMinutes
      : overnight
        ? rawEndMinutes + SCHEDULE_DAY_TWO_MINUTES
        : rawEndMinutes;
  const windowValid = startMinutes !== null && endMinutes !== null && endMinutes > startMinutes;

  const proposal = useMemo(() => {
    if (!windowValid || startMinutes === null || endMinutes === null) return [];
    return buildScheduleProposal(startMinutes, endMinutes).map((row) => ({
      ...row,
      conflictsWith: findConflictingEvent(row.starts_at_minutes, existingEvents, null),
    }));
  }, [windowValid, startMinutes, endMinutes, existingEvents]);

  const availableCount = proposal.filter((row) => row.conflictsWith === null).length;
  // "All selected" tracks the user-pickable slots only — conflicted items are
  // out of reach so they shouldn't bias the toggle's "fill / clear" affordance.
  const selectedAvailable = proposal.filter(
    (row) => row.conflictsWith === null && selected.has(row.item.key),
  ).length;
  const allSelected = availableCount > 0 && selectedAvailable === availableCount;

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function onConfirm() {
    if (!windowValid) return;
    const picks = proposal
      .filter((row) => row.conflictsWith === null && selected.has(row.item.key))
      .map((row) => ({
        label: row.item.title[contentLocale(locale)],
        starts_at_minutes: row.starts_at_minutes,
        duration_minutes: row.duration_minutes,
      }));
    await onApply(picks);
  }

  return (
    <Dialog
      open
      title={t("schedule.wand_dialog_title")}
      role="dialog"
      closeOnBackdrop
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose} disabled={applying}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={onConfirm}
            disabled={applying || !windowValid || selectedAvailable === 0}
          >
            {applying
              ? t("common.loading")
              : t("schedule.wand_apply", { count: selectedAvailable })}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-ink-700 dark:text-paper-100">{t("schedule.wand_dialog_body")}</p>
        <div className="grid grid-cols-2 gap-3">
          <TimeOfDayField
            label={t("schedule.wand_start_label")}
            value={startText}
            onChange={setStartText}
          />
          <TimeOfDayField
            label={t("schedule.wand_end_label")}
            value={endText}
            onChange={setEndText}
            trailing={
              windowValid && overnight ? (
                <span
                  aria-label={t("schedule.field_next_day")}
                  className="select-none rounded-full bg-blush-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-blush-700 dark:bg-blush-400/20 dark:text-blush-300"
                >
                  +1
                </span>
              ) : null
            }
          />
        </div>
        {!windowValid && (
          <p className="rounded-lg border border-blush-300 bg-blush-50 px-3 py-2 text-xs text-blush-700 dark:border-blush-400/40 dark:bg-blush-400/15 dark:text-blush-300">
            {t("schedule.wand_window_error")}
          </p>
        )}
        {windowValid && overnight && (
          <p className="rounded-lg border border-paper-300 bg-paper-100/60 px-3 py-2 text-xs text-ink-600 dark:border-umber-700 dark:bg-umber-700/60 dark:text-umber-200">
            {t("schedule.wand_overnight_hint")}
          </p>
        )}
        {existingEvents.length > 0 && (
          <p className="rounded-lg border border-paper-300 bg-paper-100/60 px-3 py-2 text-xs text-ink-600 dark:border-umber-700 dark:bg-umber-700/60 dark:text-umber-200">
            {t("schedule.wand_warning_existing")}
          </p>
        )}
        <div className="rounded-lg border border-paper-200 bg-paper-50 p-3 dark:border-umber-700 dark:bg-umber-800">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-ink-500 dark:text-umber-300">
              {t("schedule.wand_select_label", { count: selectedAvailable, total: availableCount })}
            </p>
            <button
              type="button"
              onClick={() =>
                setSelected(
                  allSelected
                    ? new Set()
                    : new Set(
                        proposal
                          .filter((row) => row.conflictsWith === null)
                          .map((row) => row.item.key),
                      ),
                )
              }
              className="text-xs text-ink-600 underline decoration-dotted underline-offset-2 hover:text-ink-900 dark:text-umber-200 dark:hover:text-paper-50"
            >
              {allSelected ? t("schedule.wand_select_none") : t("schedule.wand_select_all")}
            </button>
          </div>
          <ul className="space-y-0.5">
            {proposal.map((row) => {
              const conflict = row.conflictsWith;
              const on = conflict === null && selected.has(row.item.key);
              return (
                <li key={row.item.key}>
                  <button
                    type="button"
                    onClick={() => toggle(row.item.key)}
                    aria-pressed={on}
                    disabled={conflict !== null}
                    className={`flex w-full items-start gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${
                      conflict !== null
                        ? "cursor-not-allowed text-ink-300 dark:text-umber-300"
                        : on
                          ? "bg-paper-100 text-ink-900 hover:bg-paper-200 dark:bg-umber-700/60 dark:text-paper-50 dark:hover:bg-umber-700"
                          : "text-ink-400 hover:bg-paper-100 hover:text-ink-600 dark:text-umber-300 dark:hover:bg-umber-700 dark:hover:text-paper-100"
                    }`}
                  >
                    <span className="flex min-w-[5rem] shrink-0 flex-col items-start gap-0.5 leading-none tabular-nums">
                      <span>
                        {formatHHMM(row.starts_at_minutes)}
                        {isDayTwo(row.starts_at_minutes) && (
                          <sup className="ml-0.5 text-[9px] font-semibold text-ink-700 dark:text-paper-200">
                            +1
                          </sup>
                        )}
                      </span>
                    </span>
                    {/* Title + (conflict-badge OR duration) stacked in one
                     *  flex-1 column with min-w-0 so the title can shrink and
                     *  the conflict pill never overflows the dialog edge. */}
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span>{row.item.title[contentLocale(locale)]}</span>
                      {conflict !== null ? (
                        <span
                          className="inline-flex w-fit max-w-full rounded-full bg-paper-200 px-2 py-0.5 text-[10px] uppercase tracking-wide text-ink-500 dark:bg-umber-700 dark:text-umber-300"
                          title={localizeKnownLabel(conflict.label, locale)}
                        >
                          <span className="truncate">{t("schedule.wand_item_conflict")}</span>
                        </span>
                      ) : (
                        row.duration_minutes !== null &&
                        on && (
                          <span className="text-xs text-ink-500 dark:text-umber-300">
                            {t("schedule.duration_unit", { n: row.duration_minutes })}
                          </span>
                        )
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </Dialog>
  );
}
