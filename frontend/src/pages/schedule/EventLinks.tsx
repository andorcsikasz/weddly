// The "linked events" block of the beat editor. A tie joins one point of this
// beat (its start or end) to one point of another beat. Creating a tie keeps
// this beat where it is and moves the other to meet it; moving either one later
// carries the other (the server does the re-fit, the page merges the result).

import type { ScheduleEvent, ScheduleLink, ScheduleLinkPoint } from "@shared/schedule";
import { X } from "lucide-react";
import { useState } from "react";
import { useToast } from "../../components/ui";
import { ApiError } from "../../lib/api";
import { scheduleApi } from "../../lib/endpoints";
import { useT } from "../../lib/i18n";
import { localizeKnownLabel } from "../../lib/schedule_templates";

function formatHHMM(minutes: number): string {
  const wall = ((Math.floor(minutes) % 1440) + 1440) % 1440;
  const h = Math.floor(wall / 60);
  const m = wall % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function EventLinks({
  event,
  events,
  links,
  onCreated,
  onRemoved,
}: {
  event: ScheduleEvent;
  events: ScheduleEvent[];
  links: ScheduleLink[];
  onCreated: (link: ScheduleLink, moved: ScheduleEvent[]) => void;
  onRemoved: (id: number) => void;
}) {
  const { t, locale } = useT();
  const toast = useToast();
  const [mine, setMine] = useState<ScheduleLinkPoint>("end");
  const [other, setOther] = useState("");
  const [theirs, setTheirs] = useState<ScheduleLinkPoint>("start");
  const [busy, setBusy] = useState(false);

  const byId = new Map(events.map((e) => [e.id, e]));
  const myLinks = links.filter((l) => l.a_event_id === event.id || l.b_event_id === event.id);
  const candidates = events.filter((e) => e.id !== event.id);
  // An open-ended beat has no end to tie to.
  const hasEnd = event.duration_minutes !== null && event.duration_minutes > 0;

  const pointName = (p: ScheduleLinkPoint) =>
    p === "end" ? t("schedule.link_point_end") : t("schedule.link_point_start");

  async function add() {
    if (!other || busy) return;
    setBusy(true);
    try {
      const r = await scheduleApi.createLink({
        a_event_id: event.id,
        a_point: mine,
        b_event_id: Number(other),
        b_point: theirs,
      });
      onCreated(r.link, r.moved);
      setOther("");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("common.error_generic"));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: number) {
    try {
      await scheduleApi.removeLink(id);
      onRemoved(id);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t("common.error_generic"));
    }
  }

  return (
    <section className="mt-5 border-t border-paper-200 pt-4 dark:border-umber-700">
      <h3 className="field-label">{t("schedule.link_section")}</h3>
      <p className="mb-3 text-xs leading-relaxed text-ink-500 dark:text-umber-300">
        {t("schedule.link_help")}
      </p>

      {myLinks.length === 0 ? (
        <p className="mb-3 text-sm text-ink-400 dark:text-umber-300">{t("schedule.link_none")}</p>
      ) : (
        <ul className="mb-3 divide-y divide-paper-200 dark:divide-umber-700">
          {myLinks.map((l) => {
            const isA = l.a_event_id === event.id;
            const otherId = isA ? l.b_event_id : l.a_event_id;
            const otherEvent = byId.get(otherId);
            if (!otherEvent) return null;
            const myPoint = isA ? l.a_point : l.b_point;
            const theirPoint = isA ? l.b_point : l.a_point;
            return (
              <li key={l.id} className="flex items-center gap-2 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate text-ink-800 dark:text-paper-100">
                  {pointName(myPoint)} · {localizeKnownLabel(otherEvent.label, locale)} ·{" "}
                  {pointName(theirPoint)}{" "}
                  <span className="stat-num text-xs text-ink-400 dark:text-umber-300">
                    {formatHHMM(otherEvent.starts_at_minutes)}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn-ghost btn-sm min-h-tap"
                  onClick={() => void remove(l.id)}
                  aria-label={t("schedule.link_remove")}
                  title={t("schedule.link_remove")}
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {candidates.length > 0 && (
        <div className="grid grid-cols-[5.5rem_minmax(0,1fr)_5.5rem] gap-2">
          <select
            className="input"
            aria-label={t("schedule.link_section")}
            value={mine}
            onChange={(e) => setMine(e.target.value as ScheduleLinkPoint)}
          >
            <option value="start">{pointName("start")}</option>
            <option value="end" disabled={!hasEnd}>
              {pointName("end")}
            </option>
          </select>
          <select
            className="input min-w-0"
            aria-label={t("schedule.link_pick")}
            value={other}
            onChange={(e) => setOther(e.target.value)}
          >
            <option value="">{t("schedule.link_pick")}</option>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {localizeKnownLabel(c.label, locale)} · {formatHHMM(c.starts_at_minutes)}
              </option>
            ))}
          </select>
          <select
            className="input"
            aria-label={t("schedule.link_section")}
            value={theirs}
            onChange={(e) => setTheirs(e.target.value as ScheduleLinkPoint)}
          >
            <option value="start">{pointName("start")}</option>
            <option value="end">{pointName("end")}</option>
          </select>
          <button
            type="button"
            className="btn-ghost col-span-3 min-h-tap"
            onClick={() => void add()}
            disabled={!other || busy}
          >
            {t("schedule.link_add")}
          </button>
        </div>
      )}
    </section>
  );
}
