// Manage the lanes of the run of show. The general timeline is shown but is not
// editable: it is the couple's own track and has no row to rename or delete.
// Every other lane is a name plus an optional link to one of the couple's
// suppliers (the photographer's lane). Changes are saved as they are made and
// reported upward so the Gantt and the drawer's lane picker update at once.

import type { CoupleSupplier } from "@shared/couple_suppliers";
import {
  type ScheduleCategory,
  SCHEDULE_MAX_CATEGORIES,
  SCHEDULE_MAX_CATEGORY_NAME_LEN,
  type UpsertScheduleCategoryInput,
} from "@shared/schedule";
import { Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Dialog, useConfirm, useToast } from "../../components/ui";
import { ApiError } from "../../lib/api";
import { scheduleApi } from "../../lib/endpoints";
import { useT } from "../../lib/i18n";

export function ScheduleLanesDialog({
  categories,
  suppliers,
  onClose,
  onCreated,
  onUpdated,
  onDeleted,
}: {
  categories: ScheduleCategory[];
  suppliers: CoupleSupplier[];
  onClose: () => void;
  onCreated: (category: ScheduleCategory) => void;
  onUpdated: (category: ScheduleCategory) => void;
  onDeleted: (id: number) => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const [newName, setNewName] = useState("");
  const [newSupplier, setNewSupplier] = useState("");
  const [busy, setBusy] = useState(false);
  const atCap = categories.length >= SCHEDULE_MAX_CATEGORIES;

  function errorText(err: unknown): string {
    return err instanceof ApiError ? err.message : t("common.error_generic");
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) {
      toast.error(t("schedule.lane_name_required"));
      return;
    }
    setBusy(true);
    try {
      const body: UpsertScheduleCategoryInput = {
        name: name.slice(0, SCHEDULE_MAX_CATEGORY_NAME_LEN),
        couple_supplier_id: newSupplier || null,
      };
      const r = await scheduleApi.createCategory(body);
      onCreated(r.category);
      setNewName("");
      setNewSupplier("");
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function save(category: ScheduleCategory, body: Partial<UpsertScheduleCategoryInput>) {
    try {
      const r = await scheduleApi.updateCategory(category.id, body);
      onUpdated(r.category);
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  async function remove(category: ScheduleCategory) {
    const ok = await confirm({
      title: t("schedule.lane_delete_confirm_title"),
      body: t("schedule.lane_delete_confirm_body"),
      confirmLabel: t("common.confirm_delete"),
      cancelLabel: t("common.cancel"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await scheduleApi.removeCategory(category.id);
      onDeleted(category.id);
    } catch (err) {
      toast.error(errorText(err));
    }
  }

  return (
    <Dialog
      open
      title={t("schedule.lanes_title")}
      role="dialog"
      size="lg"
      closeOnBackdrop
      onClose={onClose}
      footer={
        <button type="button" className="btn-ghost w-full" onClick={onClose}>
          {t("common.done")}
        </button>
      }
    >
      <p className="mb-4 text-sm leading-relaxed text-ink-600 dark:text-umber-200">
        {t("schedule.lanes_intro")}
      </p>

      <ul className="divide-y divide-paper-200 border-y border-paper-200 dark:divide-umber-700 dark:border-umber-700">
        <li className="flex items-center gap-3 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-grotesk text-sm font-semibold text-ink-900 dark:text-paper-50">
              {t("schedule.lane_general")}
            </p>
            <p className="text-xs text-ink-500 dark:text-umber-300">
              {t("schedule.lane_general_hint")}
            </p>
          </div>
        </li>
        {categories.map((c) => (
          <LaneRow
            key={c.id}
            category={c}
            suppliers={suppliers}
            onSave={(body) => save(c, body)}
            onDelete={() => void remove(c)}
          />
        ))}
      </ul>

      {atCap ? (
        <p className="mt-4 text-sm text-ink-500 dark:text-umber-300">
          {t("schedule.lane_max", { n: SCHEDULE_MAX_CATEGORIES })}
        </p>
      ) : (
        <form onSubmit={add} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <div>
            <label className="field-label" htmlFor="schedule-lane-new-name">
              {t("schedule.lane_name_label")}
            </label>
            <input
              id="schedule-lane-new-name"
              className="input"
              type="text"
              value={newName}
              maxLength={SCHEDULE_MAX_CATEGORY_NAME_LEN}
              placeholder={t("schedule.lane_name_placeholder")}
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>
          <div>
            <label className="field-label" htmlFor="schedule-lane-new-supplier">
              {t("schedule.lane_supplier_label")}
            </label>
            <select
              id="schedule-lane-new-supplier"
              className="input"
              value={newSupplier}
              onChange={(e) => setNewSupplier(e.target.value)}
            >
              <option value="">{t("schedule.lane_supplier_none")}</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="btn-primary inline-flex min-h-tap items-center justify-center gap-2"
            disabled={busy}
          >
            <Plus size={16} aria-hidden="true" />
            {t("schedule.lane_add")}
          </button>
        </form>
      )}
    </Dialog>
  );
}

function LaneRow({
  category,
  suppliers,
  onSave,
  onDelete,
}: {
  category: ScheduleCategory;
  suppliers: CoupleSupplier[];
  onSave: (body: Partial<UpsertScheduleCategoryInput>) => void;
  onDelete: () => void;
}) {
  const { t } = useT();
  const [name, setName] = useState(category.name);

  // Pick up a rename that arrived from elsewhere (a refetch) without losing
  // what the user is typing right now.
  useEffect(() => {
    setName(category.name);
  }, [category.name]);

  function commitName() {
    const trimmed = name.trim();
    if (!trimmed) {
      setName(category.name);
      return;
    }
    if (trimmed !== category.name) onSave({ name: trimmed });
  }

  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <div className="min-w-[10rem] flex-1">
        <label className="sr-only" htmlFor={`lane-name-${category.id}`}>
          {t("schedule.lane_name_label")}
        </label>
        <input
          id={`lane-name-${category.id}`}
          className="input"
          type="text"
          value={name}
          maxLength={SCHEDULE_MAX_CATEGORY_NAME_LEN}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      </div>
      <div className="min-w-[10rem] flex-1">
        <label className="sr-only" htmlFor={`lane-supplier-${category.id}`}>
          {t("schedule.lane_supplier_label")}
        </label>
        <select
          id={`lane-supplier-${category.id}`}
          className="input"
          value={category.couple_supplier_id ?? ""}
          onChange={(e) => onSave({ couple_supplier_id: e.target.value || null })}
        >
          <option value="">{t("schedule.lane_supplier_none")}</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>
      <button
        type="button"
        className="btn-ghost btn-sm min-h-tap"
        onClick={onDelete}
        aria-label={t("schedule.lane_delete_label")}
        title={t("schedule.lane_delete_label")}
      >
        <Trash2 size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </li>
  );
}
