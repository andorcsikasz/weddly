// The guest-page setup wizard. The body it sends is the contract that matters:
// a blank step must never blank a date or venue that was already on the couple,
// and a look must carry the whole pack, not a single colour.

import { beforeAll, describe, expect, it } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { applyStylePreset, DEFAULT_DESIGN } from "@shared/design";
import { I18nProvider, _preloadHuForTests } from "@/lib/i18n";
import {
  buildGuestSiteSetupBody,
  GuestSiteWizard,
  isGuestSiteSetupDone,
  markGuestSiteSetupDone,
  suggestedCoverSlug,
} from "@/components/GuestSiteWizard";
import type { Couple } from "@shared/types";

beforeAll(async () => {
  await _preloadHuForTests();
  localStorage.setItem("weddly.locale", "hu");
});

const couple = {
  id: 7,
  slug: "MIALUCAS",
  display_name: "Mia & Lucas",
  bride_name: "Mia",
  groom_name: "Lucas",
  wedding_date: "2026-09-12",
  venue_name: "Sári Udvar",
  venue_city: "Dunakiliti",
  cover_image_url: null,
  is_public: false,
  design: DEFAULT_DESIGN,
} as unknown as Couple;

describe("buildGuestSiteSetupBody", () => {
  it("publishes with no field changes when every step is left blank", () => {
    const body = buildGuestSiteSetupBody({
      couple,
      style: null,
      weddingDate: "",
      venueName: "",
      venueCity: "",
      publish: true,
    });
    expect(body).toEqual({ is_public: true });
  });

  it("never blanks an existing date or venue with an empty step", () => {
    const body = buildGuestSiteSetupBody({
      couple,
      style: null,
      weddingDate: "   ",
      venueName: "",
      venueCity: "",
      publish: false,
    });
    expect("wedding_date" in body).toBe(false);
    expect("venue_name" in body).toBe(false);
    expect("venue_city" in body).toBe(false);
    expect(body.is_public).toBe(false);
  });

  it("writes only the fields the couple actually changed", () => {
    const body = buildGuestSiteSetupBody({
      couple,
      style: null,
      weddingDate: "2027-05-01",
      venueName: "Sári Udvar",
      venueCity: " Eger ",
      publish: true,
    });
    expect(body.wedding_date).toBe("2027-05-01");
    expect("venue_name" in body).toBe(false);
    expect(body.venue_city).toBe("Eger");
  });

  it("applies the whole look when one is picked", () => {
    const body = buildGuestSiteSetupBody({
      couple,
      style: "riviera",
      weddingDate: "",
      venueName: "",
      venueCity: "",
      publish: true,
    });
    expect(body.design).toEqual(applyStylePreset(couple.design, "riviera"));
  });
});

describe("suggestedCoverSlug", () => {
  it("offers the look's own photo when the couple has no cover", () => {
    expect(suggestedCoverSlug("tuscan_villa", null)).not.toBeNull();
  });

  it("never replaces a cover the couple already chose", () => {
    expect(suggestedCoverSlug("tuscan_villa", "/uploads/couples/7/cover.jpg")).toBeNull();
  });
});

describe("setup flag", () => {
  it("is per couple and sticks once marked", () => {
    expect(isGuestSiteSetupDone(9001)).toBe(false);
    markGuestSiteSetupDone(9001);
    expect(isGuestSiteSetupDone(9001)).toBe(true);
    expect(isGuestSiteSetupDone(9002)).toBe(false);
  });
});

describe("GuestSiteWizard", () => {
  it("walks date → look → review and can step back", () => {
    const { unmount } = render(
      <I18nProvider>
        <GuestSiteWizard couple={couple} onFinished={() => {}} onSkip={() => {}} />
      </I18nProvider>,
    );
    // Step 1 is the optional date and venue. Skip is offered instead of Back.
    expect(screen.getByRole("button", { name: /Most kihagyom/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Tovább/ }));
    expect(screen.getByRole("heading", { name: "Válassz stílust" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Vissza/ }));
    expect(screen.getByRole("heading", { name: "Mikor és hol?" })).toBeInTheDocument();
    unmount();
  });
});
