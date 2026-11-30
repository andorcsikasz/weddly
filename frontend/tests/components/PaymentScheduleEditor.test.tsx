// The supplier's payment schedule is the one place a payment lands, whether the
// couple opens it from the DIY card or from the budget row. Partial payments are
// the case that matters: a paid installment for part of the price has to be
// created as PAID, with the typed amount, so the server's mirror moves the
// budget row by exactly that much.

import type { CoupleSupplier } from "@shared/couple_suppliers";
import { describe, expect, it, mock } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PaymentScheduleEditor } from "@/components/DiyEntryModal";
import { coupleSupplierApi } from "@/lib/endpoints";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { I18nProvider } from "@/lib/i18n";

function supplierWith(price: number): CoupleSupplier {
  return {
    id: "s1",
    source: "self",
    name: "Egyházi Anna",
    category: "cake_dessert",
    notes: null,
    price_huf: price,
    paid: false,
    budget_line_id: null,
    installments: [],
    next_step: null,
    probability: null,
    city: null,
    address: null,
    lat: null,
    lng: null,
    contact_email: null,
    contact_phone: null,
    listing_id: null,
    photo_url: null,
    directory_match: null,
    created_at: 0,
    updated_at: 0,
  } as CoupleSupplier;
}

describe("PaymentScheduleEditor: record a partial payment", () => {
  it("creates a PAID installment for the typed amount", async () => {
    const supplier = supplierWith(100_000);
    const after = { ...supplier, installments: [] } as CoupleSupplier;
    const addInstallment = mock(async () => ({ supplier: after }));
    const original = coupleSupplierApi.addInstallment;
    coupleSupplierApi.addInstallment = addInstallment as typeof original;
    const onChange = mock((_s: CoupleSupplier) => {});
    try {
      render(
        <I18nProvider>
          <ToastProvider>
            <PaymentScheduleEditor supplier={supplier} currency="HUF" onChange={onChange} />
          </ToastProvider>
        </I18nProvider>,
      );
      // Nothing typed yet: the record button is inert.
      const button = screen.getByRole("button", { name: /record payment/i });
      expect((button as HTMLButtonElement).disabled).toBe(true);

      fireEvent.change(screen.getByLabelText(/amount paid/i), { target: { value: "30000" } });
      fireEvent.click(button);

      await waitFor(() => expect(addInstallment).toHaveBeenCalledTimes(1));
      expect(addInstallment).toHaveBeenCalledWith("s1", { amount_huf: 30_000, paid: true });
      await waitFor(() => expect(onChange).toHaveBeenCalledWith(after));
    } finally {
      coupleSupplierApi.addInstallment = original;
    }
  });
});
