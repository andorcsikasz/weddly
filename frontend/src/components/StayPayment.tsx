// "Who pays" for a stay: the payer chooser used on a lodging and on each room,
// and the extras list (early check-in, late check-out, breakfast, other) that
// each room or flat lodging carries. Stateless: the parent owns the data and
// calls the API, so the logistics board stays the single place that writes.

import type {
  AccommodationExtra,
  AccommodationExtraKind,
  AccommodationExtraPayer,
  AccommodationPayer,
} from "@shared/types";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useT } from "../lib/i18n";

type Translate = (key: string) => string;

/** Radio-style segmented control. Tapping the active option clears it back to
 *  "not decided", which is the only way to return a payer to undecided. */
export function PayerChoice<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: V | null;
  options: { value: V; label: string }[];
  onChange: (next: V | null) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-1.5">
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(active ? null : o.value)}
            className={`min-h-tap rounded-full border px-3 text-sm transition-colors [touch-action:manipulation] ${
              active
                ? "border-ink-900 bg-ink-900 text-paper-50 dark:border-paper-100 dark:bg-paper-100 dark:text-ink-900"
                : "border-paper-300 text-ink-700 dark:border-umber-700 dark:text-umber-200"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** The payer options a unit offers. A lodging or room is paid by the couple or
 *  by guests; an extra can also follow the room it sits on. The overloads keep
 *  a lodging's chooser from ever being offered a value it cannot store. */
export function usePayerOptions(includeUnit: false): { value: AccommodationPayer; label: string }[];
export function usePayerOptions(
  includeUnit: boolean,
): { value: AccommodationExtraPayer; label: string }[];
export function usePayerOptions(includeUnit: boolean) {
  const { t } = useT();
  const base: { value: AccommodationExtraPayer; label: string }[] = [
    { value: "couple", label: t("logistics.payer_couple") },
    { value: "guests", label: t("logistics.payer_guests") },
  ];
  if (!includeUnit) return base;
  return [...base, { value: "unit", label: t("logistics.payer_unit") }];
}

const PRESET_KINDS: AccommodationExtraKind[] = ["early_checkin", "late_checkout", "breakfast"];

/** The words for one extra: a preset is translated on read, an "other" is
 *  whatever the couple wrote. */
export function extraLabel(extra: AccommodationExtra, t: Translate): string {
  if (extra.kind === "other") return extra.label ?? t("logistics.extra_other");
  return t(`logistics.extra_${extra.kind}`);
}

/** The extras on one unit, plus the row that adds another with its own payer. */
export function ExtrasEditor({
  extras,
  includeUnit,
  onAdd,
  onChangePayer,
  onRemove,
  busy,
}: {
  extras: AccommodationExtra[];
  /** True on a room (its extras may follow the room's payer). A flat lodging
   *  has no separate unit payer to follow, so its extras pick one or the other. */
  includeUnit: boolean;
  onAdd: (input: {
    kind: AccommodationExtraKind;
    label: string | null;
    payer: AccommodationExtraPayer;
  }) => Promise<void>;
  onChangePayer: (extra: AccommodationExtra, payer: AccommodationExtraPayer | null) => void;
  onRemove: (extra: AccommodationExtra) => void;
  busy: boolean;
}) {
  const { t } = useT();
  const payerOptions = usePayerOptions(includeUnit);
  const [kind, setKind] = useState<AccommodationExtraKind>("early_checkin");
  const [text, setText] = useState("");
  const [payer, setPayer] = useState<AccommodationExtraPayer | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setError(null);
    if (!payer) return;
    const label = kind === "other" ? text.trim() : "";
    if (kind === "other" && !label) {
      setError(t("logistics.extra_label_required"));
      return;
    }
    await onAdd({ kind, label: kind === "other" ? label : null, payer });
    setText("");
    setPayer(null);
  }

  const kindOptions: AccommodationExtraKind[] = [...PRESET_KINDS, "other"];

  return (
    <div className="space-y-2">
      {extras.length > 0 && (
        <ul className="space-y-1.5">
          {extras.map((extra) => (
            <li
              key={extra.id}
              className="flex flex-wrap items-center gap-2 rounded-lg bg-paper-100 px-2.5 py-2 dark:bg-umber-800/40"
            >
              <span className="min-w-0 flex-1 truncate text-sm text-ink-900 dark:text-paper-50">
                {extraLabel(extra, t)}
              </span>
              <PayerChoice
                label={`${t("logistics.who_pays")}: ${extraLabel(extra, t)}`}
                value={extra.payer}
                options={payerOptions}
                onChange={(next) => onChangePayer(extra, next)}
                disabled={busy}
              />
              <button
                type="button"
                onClick={() => onRemove(extra)}
                disabled={busy}
                aria-label={t("common.delete")}
                className="btn-ghost btn-sm shrink-0"
              >
                <Trash2 size={14} strokeWidth={1.5} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-2 rounded-lg border border-dashed border-paper-300 p-2.5 dark:border-umber-700">
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label={t("logistics.extras_title")}
            className="input min-w-0 flex-1"
            value={kind}
            onChange={(e) => setKind(e.target.value as AccommodationExtraKind)}
          >
            {kindOptions.map((k) => (
              <option key={k} value={k}>
                {k === "other" ? t("logistics.extra_other") : t(`logistics.extra_${k}`)}
              </option>
            ))}
          </select>
          {kind === "other" && (
            <input
              type="text"
              className="input min-w-0 flex-1"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t("logistics.extra_other_label")}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PayerChoice
            label={t("logistics.who_pays")}
            value={payer}
            options={payerOptions}
            onChange={setPayer}
            disabled={busy}
          />
          <button
            type="button"
            onClick={add}
            disabled={busy || !payer}
            className="btn-outline btn-sm ml-auto"
          >
            <Plus size={14} aria-hidden /> {t("logistics.extra_add")}
          </button>
        </div>
        {error && (
          <p role="alert" className="text-xs text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
