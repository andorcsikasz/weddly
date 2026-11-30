// Regressions around the cost-planning panel:
//   * the total at the bottom of the card needs to track the slider DURING
//     a drag — not just on release — otherwise the headline number drifts
//     out of sync with the per-row displays while the user is sliding.
//   * stale row-level drag state used to leak past commits and contradict
//     the source-of-truth `lines`. Lifting the drag map up to the card and
//     retiring each entry when its own commit lands is what we're guarding.
//   * a released slider has to SAVE. It used to commit only on mouseup over
//     the track, so releasing outside it (or a cancelled touch) dropped the
//     edit entirely while the preview still showed the new amount — the
//     "it looked saved, then jumped back" report.
//   * one row's pending edit must survive another row's drag.

import type { BudgetCategory, BudgetLine } from "@shared/types";
import { describe, expect, it, mock } from "bun:test";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { CostPlanningCard } from "@/components/CostPlanningCard";
import { I18nProvider } from "@/lib/i18n";

function line(
  id: number,
  category: BudgetCategory,
  planned: number,
  actual = 0,
  paid = 0,
): BudgetLine {
  return {
    id,
    couple_id: 1,
    category,
    label: category,
    planned_huf: planned,
    actual_huf: actual,
    paid_huf: paid,
    supplier_id: null,
    couple_supplier_id: null,
    listing_id: null,
    notes: null,
    per_guest: false,
    icon: null,
    created_at: 0,
    updated_at: 0,
  };
}

function setup({
  lines,
  count = 100,
  baseline = 100,
  frozen = new Set<BudgetCategory>(),
  onEditPlanned = mock(async () => {}),
  onToggleFreeze,
  onCountLockToggle,
  countLocked = false,
  showActualToggle = false,
  onEditCustomRowPlanned,
  onRemoveCustomRow,
  onAddCustomRow,
}: {
  lines: BudgetLine[];
  count?: number;
  baseline?: number;
  frozen?: Set<BudgetCategory>;
  onEditPlanned?: (cat: BudgetCategory, planned: number) => Promise<void>;
  onToggleFreeze?: (cat: BudgetCategory) => void;
  onCountLockToggle?: () => void;
  countLocked?: boolean;
  /** Matches the component default. BudgetPage passes it; the dashboard
   *  deliberately doesn't, so the toggle is absent there. */
  showActualToggle?: boolean;
  /** Only BudgetPage wires the custom-row handlers; left undefined the rows
   *  render read-only, which is the dashboard's shape. */
  onEditCustomRowPlanned?: (lineId: number, planned: number) => void;
  onRemoveCustomRow?: (lineId: number) => void;
  onAddCustomRow?: (
    label: string,
    plannedHuf: number,
    options?: { perGuest?: boolean; icon?: string | null },
    category?: BudgetCategory,
  ) => void;
}) {
  return render(
    <MemoryRouter>
      <I18nProvider>
        <CostPlanningCard
          lines={lines}
          baseline={baseline}
          boundsMin={50}
          boundsMax={200}
          cap={null}
          count={count}
          onCountChange={mock(() => {})}
          onEditPlanned={onEditPlanned}
          frozenCategories={frozen}
          onToggleFreeze={onToggleFreeze}
          onCountLockToggle={onCountLockToggle}
          countLocked={countLocked}
          showActualToggle={showActualToggle}
          onEditCustomRowPlanned={onEditCustomRowPlanned}
          onRemoveCustomRow={onRemoveCustomRow}
          onAddCustomRow={onAddCustomRow}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
}

function totalDigits(): string {
  // Strip non-digits so locale-formatted ("1 000 000") and raw ("1000000")
  // both compare cleanly.
  return (screen.getByTestId("cost-planning-total").textContent ?? "").replace(/\D/g, "");
}

describe("<CostPlanningCard> live total", () => {
  it("updates the total during a category slider drag, not just on release", () => {
    // Venue at 2M anchors `widthAnchor` so the catering slider has room to
    // be dragged up to 500k without being clamped by its own scale.
    const lines = [line(1, "venue", 2_000_000), line(2, "catering", 200_000)];
    setup({ lines, count: 100, baseline: 100 });

    // Pre-drag total: 2M + 200k = 2,200,000.
    expect(totalDigits()).toContain("2200000");

    // Drag the catering slider. fireEvent.change on a range fires the React
    // onChange — same path a real drag step takes.
    const cateringSlider = screen.getByRole("slider", { name: /catering/i });
    fireEvent.change(cateringSlider, { target: { value: 500_000 } });

    // Without the lifted drag state the total stayed at 2.2M until commit.
    // With the fix the total reflects the drag immediately: 2M + 500k = 2.5M.
    expect(totalDigits()).toContain("2500000");
  });

  it("rescales per-guest displays live as the headcount slider moves", () => {
    const lines = [line(1, "catering", 200_000)];
    const { rerender } = setup({ lines, count: 100, baseline: 100 });

    // At count == baseline the display equals the baseline planned amount.
    expect(totalDigits()).toContain("200000");

    // Parent owns the count state, so simulate the slider commit by
    // re-rendering with count=200 (factor=2). Per-guest scaling should
    // double the display.
    rerender(
      <MemoryRouter>
        <I18nProvider>
          <CostPlanningCard
            lines={lines}
            baseline={100}
            boundsMin={50}
            boundsMax={200}
            cap={null}
            count={200}
            onCountChange={mock(() => {})}
            onEditPlanned={mock(async () => {})}
          />
        </I18nProvider>
      </MemoryRouter>,
    );
    expect(totalDigits()).toContain("400000");
  });
});

/** Slightly longer than the panel's COMMIT_DELAY_MS so a scheduled save has
 *  definitely fired. Kept as a literal rather than importing the constant —
 *  the point of the test is the observable behaviour, not the exact delay. */
const AFTER_DEBOUNCE_MS = 500;
// Wrapped in act() because the timer that fires inside the window settles the
// row's drag preview, i.e. it updates state outside an event handler.
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

describe("<CostPlanningCard> slider commits", () => {
  it("saves a drag that never gets a pointerup on the track", async () => {
    // Typed params so `.mock.calls[0]` keeps the real tuple shape asserted below.
    const onEditPlanned = mock(async (_cat: BudgetCategory, _planned: number) => {});
    setup({ lines: [line(1, "venue", 300_000)], onEditPlanned });

    // No pointerup/keyup: the gesture ended off the slider, which used to
    // mean the amount was never persisted at all.
    fireEvent.change(screen.getByRole("slider", { name: /venue/i }), {
      target: { value: 500_000 },
    });
    expect(onEditPlanned).not.toHaveBeenCalled();

    await wait(AFTER_DEBOUNCE_MS);
    expect(onEditPlanned).toHaveBeenCalledTimes(1);
    expect(onEditPlanned.mock.calls[0]).toEqual(["venue", 500_000]);
  });

  it("flushes on pointerup instead of waiting out the debounce", async () => {
    const onEditPlanned = mock(async () => {});
    setup({ lines: [line(1, "venue", 300_000)], onEditPlanned });

    const slider = screen.getByRole("slider", { name: /venue/i });
    fireEvent.change(slider, { target: { value: 500_000 } });
    fireEvent.pointerUp(slider);
    expect(onEditPlanned).toHaveBeenCalledTimes(1);

    // The flush cancels the pending timer — no duplicate PATCH afterwards.
    await wait(AFTER_DEBOUNCE_MS);
    expect(onEditPlanned).toHaveBeenCalledTimes(1);
  });

  it("ignores a pointerup that follows no change", () => {
    const onEditPlanned = mock(async () => {});
    setup({ lines: [line(1, "venue", 300_000)], onEditPlanned });
    fireEvent.pointerUp(screen.getByRole("slider", { name: /venue/i }));
    expect(onEditPlanned).not.toHaveBeenCalled();
  });

  it("keeps a pending row's amount when another row's drag starts", () => {
    // The regression: drag state was a single {category, value} slot, so
    // touching a second slider erased the first row's uncommitted value and
    // it snapped back to `lines` — visibly "jumping back" mid-edit.
    const lines = [line(1, "venue", 300_000), line(2, "photo_video", 400_000)];
    setup({ lines, count: 100, baseline: 100 });

    const venue = screen.getByRole("slider", { name: /venue/i }) as HTMLInputElement;
    const photo = screen.getByRole("slider", { name: /photo/i }) as HTMLInputElement;
    fireEvent.change(venue, { target: { value: 1_000_000 } });
    fireEvent.change(photo, { target: { value: 600_000 } });

    expect(venue.value).toBe("1000000");
    expect(photo.value).toBe("600000");
    // …and the card total reflects both, not one of them reverted.
    expect(totalDigits()).toContain("1600000");
  });
});

describe("<CostPlanningCard> freeze affordance", () => {
  // The row's category icon used to BE the freeze toggle. Below `sm:` the
  // label is hidden, so the entire control was a bare 14px glyph that looked
  // like decoration, and the hover-swap meant to advertise it cannot fire on
  // a touch screen: tapping what reads as a category icon silently froze the
  // category. Freezing now has its own control, and the identity tile is
  // inert.
  it("does not freeze anything when the category identity tile is clicked", () => {
    const onToggleFreeze = mock((_cat: BudgetCategory) => {});
    setup({ lines: [line(1, "venue", 300_000)], onToggleFreeze });

    // The label is the identity tile. If it still sits inside a button, this
    // click reaches the freeze handler.
    fireEvent.click(screen.getByText(/venue/i));
    expect(onToggleFreeze).not.toHaveBeenCalled();
  });

  it("freezes from a dedicated per-row control", () => {
    const onToggleFreeze = mock((_cat: BudgetCategory) => {});
    setup({
      lines: [line(1, "venue", 300_000), line(2, "catering", 200_000)],
      onToggleFreeze,
    });

    fireEvent.click(screen.getByRole("button", { name: /freeze venue/i }));
    expect(onToggleFreeze).toHaveBeenCalledTimes(1);
    expect(onToggleFreeze.mock.calls[0]).toEqual(["venue"]);
  });

  it("reports frozen state on the control itself, not just as a tint", () => {
    setup({
      lines: [line(1, "venue", 300_000)],
      frozen: new Set<BudgetCategory>(["venue"]),
      onToggleFreeze: mock(() => {}),
    });

    // A frozen row offers the inverse action, and says so to assistive tech
    // rather than relying on the blush colour alone.
    const control = screen.getByRole("button", { name: /unfreeze venue/i });
    expect(control.getAttribute("aria-pressed")).toBe("true");
  });

  it("offers no freeze control when the card has no freeze handler", () => {
    // The dashboard-style read-only case: nothing should imply the row can
    // be pinned.
    setup({ lines: [line(1, "venue", 300_000)] });
    expect(screen.queryByRole("button", { name: /freeze/i })).toBeNull();
  });

  it("keeps the category name in the row at every width", () => {
    // The name used to carry `hidden sm:inline`, so a phone got a bare 14px
    // glyph and no way to tell which of thirteen bar charts it was looking
    // at. The row wraps on mobile now, which pays for the label outright.
    setup({ lines: [line(1, "venue", 300_000)] });
    const label = screen.getByText(/venue/i);
    expect(label.className).not.toContain("hidden");
  });
});

describe("<CostPlanningCard> headcount lock", () => {
  // Same defect as the category icon, one row up: the giant headcount number
  // WAS the toggle, and the only hint was an open-lock badge revealed on
  // hover. Hover does not exist on a phone, so tapping the number silently
  // pinned the count and collapsed the slider underneath it.
  it("does not pin the headcount when the number itself is clicked", () => {
    const onCountLockToggle = mock(() => {});
    setup({ lines: [line(1, "venue", 300_000)], count: 120, onCountLockToggle });

    fireEvent.click(screen.getByRole("textbox", { name: /edit the headcount/i }));
    expect(onCountLockToggle).not.toHaveBeenCalled();
  });

  it("pins the headcount from a dedicated control", () => {
    const onCountLockToggle = mock(() => {});
    setup({ lines: [line(1, "venue", 300_000)], count: 120, onCountLockToggle });

    const control = screen.getByRole("button", { name: /pin the headcount/i });
    expect(control.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(control);
    expect(onCountLockToggle).toHaveBeenCalledTimes(1);
  });

  it("offers the inverse action once pinned", () => {
    setup({
      lines: [line(1, "venue", 300_000)],
      count: 120,
      countLocked: true,
      onCountLockToggle: mock(() => {}),
    });
    expect(
      screen.getByRole("button", { name: /unpin the headcount/i }).getAttribute("aria-pressed"),
    ).toBe("true");
  });
});

describe("<CostPlanningCard> supplier-managed rows", () => {
  // A line mirroring a booked supplier is owned by that supplier's card: the
  // server answers 409 to every PATCH on one. The planned slider used to be
  // offered anyway, so dragging a category whose lines all came from a booked
  // supplier could only ever produce a failed save.
  function mirrored(l: BudgetLine, supplierId = "sup-1"): BudgetLine {
    return { ...l, couple_supplier_id: supplierId };
  }

  it("offers no planned drag for a category a supplier owns outright", async () => {
    const onEditPlanned = mock(async (_cat: BudgetCategory, _planned: number) => {});
    setup({ lines: [mirrored(line(1, "venue", 300_000))], onEditPlanned });

    const slider = screen.getByRole("slider", { name: /venue/i }) as HTMLInputElement;
    expect(slider.disabled).toBe(true);

    // And nothing reaches the parent even if an event does land on it — the
    // whole point is that no write is attempted for this category.
    fireEvent.change(slider, { target: { value: 900_000 } });
    fireEvent.pointerUp(slider);
    await wait(AFTER_DEBOUNCE_MS);
    expect(onEditPlanned).not.toHaveBeenCalled();
  });

  it("says why the row is not draggable", () => {
    // A dead control with no explanation reads as a broken page; this one is a
    // decision, and the couple needs to know where the number lives instead.
    const { container } = setup({ lines: [mirrored(line(1, "venue", 300_000))] });
    expect(container.querySelector('[data-testid="supplier-managed-venue"]')).not.toBeNull();
  });

  it("locks the category as soon as ONE of its lines is a supplier's", () => {
    // The bucket slider writes a category TOTAL. With a mirrored row held back
    // the free rows would absorb the whole new total and the category would
    // settle above where the thumb was released, so a mixed category is no
    // more draggable than a fully mirrored one.
    const lines = [mirrored(line(1, "venue", 300_000)), line(2, "venue", 100_000)];
    const { container } = setup({ lines });
    expect((screen.getByRole("slider", { name: /venue/i }) as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(container.querySelector('[data-testid="supplier-managed-venue"]')).not.toBeNull();
  });

  it("leaves every other category alone", () => {
    const lines = [mirrored(line(1, "venue", 300_000)), line(2, "catering", 900_000)];
    const { container } = setup({ lines });
    const catering = screen.getByRole("slider", { name: /catering/i }) as HTMLInputElement;
    expect(catering.disabled).toBe(false);
    expect(container.querySelector('[data-testid="supplier-managed-catering"]')).toBeNull();
  });

  it("locks a supplier's own custom row without locking the Egyéb bucket", async () => {
    // A supplier category with no budget bucket of its own (planner fee,
    // celebrant, equipment hire) mirrors into `other` under the business's own
    // name, which is exactly the shape the panel renders as a custom row.
    const supplierRow = { ...mirrored(line(7, "other", 400_000)), label: "Kis Anna Events" };
    // The default label is what puts a row in the "Egyéb" bucket rather than
    // on a row of its own — see `defaultOtherLabels` in the component.
    const bucketRow = { ...line(8, "other", 50_000), label: "Other" };
    const onEditCustomRowPlanned = mock((_id: number, _planned: number) => {});
    const onRemoveCustomRow = mock((_id: number) => {});
    const { container } = setup({
      lines: [supplierRow, bucketRow],
      onEditCustomRowPlanned,
      onRemoveCustomRow,
    });

    const rowSlider = screen.getByRole("slider", { name: /Kis Anna Events/i }) as HTMLInputElement;
    expect(rowSlider.disabled).toBe(true);
    expect(container.querySelector('[data-testid="supplier-managed-line-7"]')).not.toBeNull();
    // DELETE is refused for the same reason PATCH is, so the handle is gone.
    expect(screen.queryByRole("button", { name: /Kis Anna Events/i })).toBeNull();

    fireEvent.change(rowSlider, { target: { value: 900_000 } });
    await wait(AFTER_DEBOUNCE_MS);
    expect(onEditCustomRowPlanned).not.toHaveBeenCalled();

    // The line lives outside the "other" bucket, so it must not lock it.
    expect((screen.getByRole("slider", { name: /other/i }) as HTMLInputElement).disabled).toBe(
      false,
    );
  });
});

describe("<CostPlanningCard> actual-spend overlay", () => {
  // Planned-against-actual is the reason this panel is sliders and not a
  // table, and it used to arrive switched off behind an unlabelled Receipt
  // glyph — so the question the page exists to answer was the one thing it
  // did not show on load.
  function overlayCount(container: HTMLElement): number {
    // Counted by its own attribute rather than by class: the honeymoon row
    // draws a static `range-fill` lookalike bar too, so a class selector
    // matches whether or not the overlay is on and proves nothing.
    return container.querySelectorAll("[data-actual-overlay]").length;
  }

  it("draws the actual bar on arrival, without being switched on", () => {
    const { container } = setup({
      lines: [line(1, "venue", 300_000, 120_000)],
    });
    expect(overlayCount(container)).toBe(1);
  });

  it("still lets the couple hide it", () => {
    const { container } = setup({
      lines: [line(1, "venue", 300_000, 120_000)],
      showActualToggle: true,
    });
    // Starting visible, the control reads as "hide this" rather than as a
    // mystery button — which is the whole reason it can stay.
    fireEvent.click(screen.getByRole("button", { name: /hide actual/i }));
    expect(overlayCount(container)).toBe(0);
  });

  it("shows no overlay control at all when nothing has been spent", () => {
    // Toggling would change nothing visible, so the control would read as a
    // dead chip.
    setup({ lines: [line(1, "venue", 300_000)], showActualToggle: true });
    expect(screen.queryByRole("button", { name: /actual/i })).toBeNull();
  });

  // The bar carries TWO facts, not one: what the row cost, and how much of it
  // the couple still owes. All-red said "this money is gone" about an amount
  // they may have settled in full, so a row needing nothing from them looked
  // exactly like one with an invoice still open.
  function overlayBackground(container: HTMLElement): string {
    const el = container.querySelector<HTMLElement>("[data-actual-overlay]");
    return el?.style.background ?? "";
  }

  it("colours the settled share of the actual bar green", () => {
    const { container } = setup({
      lines: [line(1, "venue", 300_000, 200_000, 50_000)],
    });
    const bg = overlayBackground(container);
    // Green head, red tail, and the green must stop before the red starts —
    // a proportion, not a flag.
    expect(bg).toContain("--range-paid-amount");
    expect(bg).toContain("--range-actual-amount");
    expect(bg.indexOf("--range-paid-amount")).toBeLessThan(bg.indexOf("--range-actual-amount"));
  });

  it("leaves a fully settled row with no red at all", () => {
    const { container } = setup({
      lines: [line(1, "venue", 300_000, 200_000, 200_000)],
    });
    const bg = overlayBackground(container);
    // The red stop is still emitted, at the same x the green ends, so the
    // segment has zero width. What matters is that nothing paints red.
    const paidStop = bg.split("--range-paid-amount")[2]?.split(",")[0]?.trim();
    const actualStop = bg.split("--range-actual-amount")[2]?.split(",")[0]?.trim();
    expect(paidStop).toBeTruthy();
    expect(actualStop).toBe(paidStop);
  });

  it("keeps an unpaid row entirely red, with no stray green cap", () => {
    // At 0 the thumb-aware offset is +6 px, so a zero-width green segment
    // would still paint a 6 px head on a row nobody has paid anything on.
    const { container } = setup({
      lines: [line(1, "venue", 300_000, 200_000, 0)],
    });
    expect(overlayBackground(container)).not.toContain("--range-paid-amount");
  });
});

describe("<CostPlanningCard> sub-item drawer", () => {
  function expand(category: BudgetCategory) {
    const catLabel = tCatLabel(category);
    fireEvent.click(screen.getByRole("button", { name: `Show ${catLabel} items` }));
  }

  function tCatLabel(category: BudgetCategory): string {
    switch (category) {
      case "photo_video":
        return "Photo & video";
      case "venue":
        return "Venue";
      case "other":
        return "Other";
      default:
        return category;
    }
  }

  it("offers the defined subcategories as quick-adds while the category owns no sub-items", () => {
    const onAddCustomRow = mock((..._args: unknown[]) => {});
    setup({ lines: [], onAddCustomRow });
    expand("photo_video");

    // Clicking a chip creates the real line via the same add-row path the
    // form uses — amount 0, explicitly scoped to this category.
    fireEvent.click(screen.getByRole("button", { name: "Quick add: Photo" }));
    expect(onAddCustomRow).toHaveBeenCalledWith("Photo", 0, {}, "photo_video");
    fireEvent.click(screen.getByRole("button", { name: "Quick add: Video" }));
    expect(onAddCustomRow).toHaveBeenCalledWith("Video", 0, {}, "photo_video");
  });

  it("offers no suggestions for a category with none defined", () => {
    setup({ lines: [], onAddCustomRow: mock(() => {}) });
    expand("venue");
    expect(screen.queryByText("Quick add:")).not.toBeInTheDocument();
    // The manual affordance is still there — suggestions supplement it.
    expect(screen.getAllByRole("button", { name: /Add row/i }).length).toBeGreaterThan(0);
  });

  it("hides the category's own anonymous hold-over row, and stops suggesting once a real sub-item exists", () => {
    // Auto-created by the aggregate edit on a line-less category and labelled
    // with the category's own localized name — it IS the aggregate, so it must
    // not read as one of its own subcategories.
    const holder = { ...line(1, "photo_video", 300_000), label: "Photo & video" };
    const real = { ...line(2, "photo_video", 100_000), label: "Fotó" };
    setup({ lines: [holder, real], onAddCustomRow: mock(() => {}) });
    expand("photo_video");

    // Only the real sub-item renders inside the drawer; the category's own
    // "Photo & video" label appears exactly once (the aggregate row), i.e. the
    // hold-over row is not repeated as one of its own subcategories.
    expect(screen.getByText("Fotó")).toBeInTheDocument();
    expect(screen.getAllByText("Photo & video")).toHaveLength(1);
    // A category the couple has already split is past its quick-adds.
    expect(screen.queryByText("Quick add:")).not.toBeInTheDocument();
  });
});

describe("<CostPlanningCard> guest-list index", () => {
  // The planning headcount can drift from the guest list (a couple plans for
  // 92 while 120 are invited). The small index beside the big number names
  // the list total, and only when it actually differs from the planning count.
  function renderWithList(guestListCount: number | null, count = 92) {
    return render(
      <MemoryRouter>
        <I18nProvider>
          <CostPlanningCard
            lines={[line(1, "venue", 300_000)]}
            baseline={100}
            boundsMin={50}
            boundsMax={200}
            cap={null}
            count={count}
            guestListCount={guestListCount}
            onCountChange={mock(() => {})}
            onEditPlanned={mock(async () => {})}
          />
        </I18nProvider>
      </MemoryRouter>,
    );
  }

  it("shows the guest-list total when it differs from the planning count", () => {
    renderWithList(120);
    expect(screen.getByLabelText(/120 on the guest list/i)).toBeTruthy();
  });

  it("leads the guest-list index to the guests page", () => {
    renderWithList(120);
    const link = screen.getByLabelText(/120 on the guest list/i);
    expect(link.getAttribute("href")).toBe("/app/guests");
  });

  it("shows nothing extra when the two counts match", () => {
    renderWithList(92);
    expect(screen.queryByLabelText(/on the guest list/i)).toBeNull();
  });

  it("shows nothing when the guest list has not loaded", () => {
    renderWithList(null);
    expect(screen.queryByLabelText(/on the guest list/i)).toBeNull();
  });
});

describe("<CostPlanningCard> overspend cue follows the actual toggle", () => {
  // An overspent row used to show its red bar and "Over by" callout even with
  // actuals hidden. Those warnings are part of the actual overlay now.
  it("shows the overspend cue while actuals are visible", () => {
    const { container } = setup({
      lines: [line(1, "catering", 100_000, 150_000)],
      showActualToggle: true,
    });
    expect(container.querySelectorAll("[data-actual-overlay]").length).toBe(1);
    expect(screen.getByText(/over by/i)).toBeTruthy();
  });

  it("hides the red bar and the over-by callout when actuals are hidden", () => {
    const { container } = setup({
      lines: [line(1, "catering", 100_000, 150_000)],
      showActualToggle: true,
    });
    fireEvent.click(screen.getByRole("button", { name: /hide actual/i }));
    expect(container.querySelectorAll("[data-actual-overlay]").length).toBe(0);
    expect(screen.queryByText(/over by/i)).toBeNull();
  });
});

describe("<CostPlanningCard> typed headcount", () => {
  // The big number is a field now. Typing must never reprice the budget on the
  // way to the final number, and a stray tap must change nothing.
  function renderCount(opts: { count?: number; boundsMax?: number; countLocked?: boolean } = {}) {
    const onCountChange = mock((_n: number) => {});
    render(
      <MemoryRouter>
        <I18nProvider>
          <CostPlanningCard
            lines={[line(1, "venue", 300_000)]}
            baseline={100}
            boundsMin={50}
            boundsMax={opts.boundsMax ?? 200}
            cap={null}
            count={opts.count ?? 92}
            countLocked={opts.countLocked ?? false}
            onCountLockToggle={opts.countLocked ? mock(() => {}) : undefined}
            onCountChange={onCountChange}
            onEditPlanned={mock(async () => {})}
          />
        </I18nProvider>
      </MemoryRouter>,
    );
    const input = screen.getByRole("textbox", { name: /edit the headcount/i }) as HTMLInputElement;
    return { input, onCountChange };
  }

  it("types a number and commits it on Enter, unsnapped", () => {
    const { input, onCountChange } = renderCount();
    input.focus();
    fireEvent.change(input, { target: { value: "117" } });
    expect(onCountChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCountChange).toHaveBeenCalledTimes(1);
    expect(onCountChange.mock.calls[0]?.[0]).toBe(117);
  });

  it("reverts on Escape without saving", () => {
    const { input, onCountChange } = renderCount();
    input.focus();
    fireEvent.change(input, { target: { value: "300" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    expect(onCountChange).not.toHaveBeenCalled();
    expect(input.value).toBe("92");
  });

  it("reverts an emptied field instead of saving zero", () => {
    const { input, onCountChange } = renderCount();
    input.focus();
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onCountChange).not.toHaveBeenCalled();
    expect(input.value).toBe("92");
  });

  it("keeps a typed value above the saved bounds instead of snapping it back", () => {
    const { input, onCountChange } = renderCount({ boundsMax: 200 });
    input.focus();
    fireEvent.change(input, { target: { value: "240" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCountChange.mock.calls.map((c) => c[0])).toContain(240);
    expect(onCountChange.mock.calls.map((c) => c[0])).not.toContain(200);
  });

  it("is read-only while the headcount is pinned", () => {
    const { input } = renderCount({ countLocked: true });
    expect(input.readOnly).toBe(true);
  });
});

describe("<CostPlanningCard> declared-over planning", () => {
  // Once actual spend reaches 80% of the plan the couple may declare planning
  // over. Then the actuals are the main figure and the planned figures step
  // back. Nothing stored changes, and reopening restores the plan view.
  function renderPlan(opts: {
    planned: number;
    actual: number;
    planningClosed?: boolean;
    onPlanningClosedChange?: (next: boolean) => void;
    showActualToggle?: boolean;
  }) {
    const onPlanningClosedChange = opts.onPlanningClosedChange ?? mock((_n: boolean) => {});
    const result = render(
      <MemoryRouter>
        <I18nProvider>
          <CostPlanningCard
            lines={[line(1, "venue", opts.planned, opts.actual)]}
            baseline={100}
            boundsMin={50}
            boundsMax={200}
            cap={null}
            count={100}
            onCountChange={mock(() => {})}
            onEditPlanned={mock(async () => {})}
            showActualToggle={opts.showActualToggle ?? false}
            planningClosed={opts.planningClosed ?? false}
            onPlanningClosedChange={onPlanningClosedChange}
          />
        </I18nProvider>
      </MemoryRouter>,
    );
    return { ...result, onPlanningClosedChange };
  }

  it("offers the declare button once actuals reach 80% of the plan", () => {
    renderPlan({ planned: 100_000, actual: 80_000 });
    expect(screen.getByRole("button", { name: /declare planning over/i })).toBeTruthy();
  });

  it("does not offer it below 80%", () => {
    renderPlan({ planned: 100_000, actual: 79_000 });
    expect(screen.queryByRole("button", { name: /declare planning over/i })).toBeNull();
  });

  it("declares planning over only after the button is held for one and a half seconds", async () => {
    const { onPlanningClosedChange } = renderPlan({ planned: 100_000, actual: 90_000 });
    const btn = screen.getByRole("button", { name: /declare planning over/i });
    // A tap, and a hold released early, both leave the plan alone.
    fireEvent.pointerDown(btn, { pointerType: "mouse", button: 0 });
    fireEvent.pointerUp(btn);
    await new Promise((r) => setTimeout(r, 200));
    expect(onPlanningClosedChange).not.toHaveBeenCalled();
    // A full hold confirms.
    fireEvent.pointerDown(btn, { pointerType: "mouse", button: 0 });
    await new Promise((r) => setTimeout(r, 1700));
    expect(onPlanningClosedChange).toHaveBeenCalledWith(true);
  }, 10_000);

  it("mutes the planned rails and keeps actuals drawn once declared over", () => {
    const { container } = renderPlan({
      planned: 100_000,
      actual: 90_000,
      planningClosed: true,
      showActualToggle: true,
    });
    const section = container.querySelector("section");
    expect(section?.className).toContain("planning-closed");
    expect(section?.className).not.toContain("planning-hidden");
    // Actuals stay on even though the card never offers the receipt toggle now.
    expect(container.querySelectorAll("[data-actual-overlay]").length).toBe(1);
    expect(screen.getByText(/total actual/i)).toBeTruthy();
  });

  it("hides the planned rails and figures from the hide-planning button", () => {
    const { container } = renderPlan({
      planned: 100_000,
      actual: 90_000,
      planningClosed: true,
      showActualToggle: true,
    });
    const hide = screen.getByRole("button", { name: /hide planning/i });
    expect(hide.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(hide);
    expect(container.querySelector("section")?.className).toContain("planning-hidden");
    expect(
      screen.getByRole("button", { name: /show planning/i }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("reopens planning from the reopen button", () => {
    const { onPlanningClosedChange } = renderPlan({
      planned: 100_000,
      actual: 90_000,
      planningClosed: true,
    });
    fireEvent.click(screen.getByRole("button", { name: /reopen planning/i }));
    expect(onPlanningClosedChange).toHaveBeenCalledWith(false);
  });
});
