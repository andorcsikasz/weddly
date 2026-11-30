// Smoke coverage for /app/design/website. Mounts the page end to end under
// happy-dom with the API mocked and asserts the redesigned shape: the committed
// look sits in the Look Bar, the fine-tune list carries its seven rows, and the
// preview still falls back to labelled sample content.
//
// This test used to assert "all three chapters" and every catalog control being
// on screen at once. That is exactly the page the redesign removed: fifteen
// sibling control groups of equal weight. What it asserts now is the opposite
// property, that most of those controls are NOT on screen until asked for.

import { afterEach, beforeAll, beforeEach, describe, expect, it, mock } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DEFAULT_DESIGN } from "@shared/design";
import { _preloadHuForTests, I18nProvider } from "@/lib/i18n";
import { ConfirmDialogProvider, ToastProvider } from "@/components/ui";
import DesignPage from "@/pages/DesignPage";
import { WEBSITE_INTRO_KEY } from "@/components/design/WebsiteIntro";

beforeAll(async () => {
  await _preloadHuForTests();
  localStorage.setItem("weddly.locale", "hu");
});

// The editor sits behind a once-per-device intro (3f4f18e1). These smoke
// tests are about the editor, so every one starts past it; the intro itself
// has its own test below.
beforeEach(() => {
  localStorage.setItem(WEBSITE_INTRO_KEY, "1");
});

// `mountPage` swaps in a stub fetch and, until this, never gave it back — so
// every test file that ran afterwards and did NOT install its own stub was
// silently talking to DesignPage's mock. That is a large share of the suite's
// order-dependent failures, and it is also how a genuine crash can hide
// behind "the frontend tests are just broken".
const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

const couple = {
  id: 1,
  slug: "MIALUCAS",
  display_name: "Mia & Lucas",
  bride_name: "Mia",
  groom_name: "Lucas",
  wedding_date: "2026-09-12",
  ceremony_kind: "both",
  venue_name: "Sári Udvar",
  venue_city: "Dunakiliti",
  cover_image_url: null,
  guest_page_intro: null,
  useful_info: null,
  location_radius_km: 5,
  is_public: false,
  design: DEFAULT_DESIGN,
  billing: { entitled: true, reason: "trialing" },
};

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function mountPage(
  path = "/app/design/website",
  events: Array<{
    id: number;
    label: string;
    starts_at_minutes: number;
    duration_minutes: number | null;
    location: string | null;
    notes: string | null;
    is_key_moment: boolean;
  }> = [],
) {
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/couples/current")) return Promise.resolve(jsonResponse({ couple }));
    if (url.includes("/api/schedule")) return Promise.resolve(jsonResponse({ events }));
    if (url.includes("/api/wishlist")) return Promise.resolve(jsonResponse({ items: [] }));
    return Promise.resolve(jsonResponse({}));
  }) as unknown as typeof fetch;

  return render(
    <I18nProvider>
      <ToastProvider>
        <ConfirmDialogProvider>
          <MemoryRouter initialEntries={[path]}>
            <DesignPage />
          </MemoryRouter>
        </ConfirmDialogProvider>
      </ToastProvider>
    </I18nProvider>,
  );
}

describe("<DesignPage> smoke (/app/design/website)", () => {
  it("shows the intro on a first visit, and the editor once it is dismissed", async () => {
    localStorage.removeItem(WEBSITE_INTRO_KEY);
    const { container } = mountPage();
    await waitFor(() => {
      expect(container.querySelector("[data-website-intro]")).not.toBeNull();
    });
    expect(screen.queryByText("Finomhangolás")).toBeNull();
    // The intro listens for Escape from a passive effect. Flush it before the
    // key press, or a slow run can fire Escape before the listener exists.
    await act(async () => {});
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.getByText("Finomhangolás")).toBeInTheDocument();
    });
    expect(localStorage.getItem(WEBSITE_INTRO_KEY)).toBe("1");
  });

  it("walks the website onboarding: template, details, publish, then the editor", async () => {
    localStorage.removeItem(WEBSITE_INTRO_KEY);
    const { container } = mountPage();
    await waitFor(() => {
      expect(container.querySelector("[data-website-intro]")).not.toBeNull();
    });
    const intro = container.querySelector("[data-website-intro]") as HTMLElement;
    expect(intro.getAttribute("data-step")).toBe("0");
    expect(screen.getByText("Válassz sablont")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tovább" }));
    expect(intro.getAttribute("data-step")).toBe("1");
    expect(screen.getByText("Mire van még szükség az oldalhoz")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Vissza" }));
    expect(intro.getAttribute("data-step")).toBe("0");

    fireEvent.click(screen.getByRole("button", { name: "Tovább" }));
    fireEvent.click(screen.getByRole("button", { name: "Tovább" }));
    expect(intro.getAttribute("data-step")).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "Kezdjük" }));
    await waitFor(() => {
      expect(screen.getByText("Finomhangolás")).toBeInTheDocument();
    });
  });

  it("opens on the committed look and the seven fine-tune rows", async () => {
    mountPage();

    // Couple loaded. This couple is still on the untouched default, so they
    // have never made the one decision this page is about: the Sample Table
    // opens for them, and "Garden" appears twice (the Look Bar's committed
    // name, plus its tile on the table).
    await waitFor(() => {
      expect(screen.getAllByText("Garden").length).toBe(2);
    });
    expect(screen.getByText("Válassz stílust")).toBeInTheDocument();
    // All four looks are on the table, each a full card, not a swatch.
    for (const look of ["Editorial", "Blush", "Noir"]) {
      expect(screen.getByText(look)).toBeInTheDocument();
    }

    // The fine-tune list: every row present and labelled, nothing expanded.
    expect(screen.getByText("Finomhangolás")).toBeInTheDocument();
    for (const row of ["Színek", "Betűk", "Dátum", "Monogram", "Kártyák", "Szakaszok"]) {
      expect(screen.getByText(row)).toBeInTheDocument();
    }
    // Photos are promoted out of the accordion into their own block.
    expect(screen.getByText("Fotók")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /válassz képet/i }).length).toBeGreaterThan(0);

    // Sample-content chip (no real schedule/wishlist in the mocks) and the
    // preview rendering the sample schedule beat.
    expect(screen.getByText("Mintatartalom")).toBeInTheDocument();
    expect(screen.getByText("Szertartás")).toBeInTheDocument();
  });

  it("keeps the catalog closed until a row is opened", async () => {
    mountPage();
    await waitFor(() => {
      expect(screen.getByText("Színek")).toBeInTheDocument();
    });

    // The point of the redesign: a legacy palette deep in the catalog is NOT
    // on screen at rest. It used to be, alongside fourteen other grids.
    expect(screen.queryByRole("button", { name: "Pezsgő" })).toBeNull();

    fireEvent.click(screen.getByText("Színek"));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Pezsgő" })).toBeInTheDocument();
    });
    // Opening a swap shows the before/now comparison.
    expect(screen.getByText("Előtte")).toBeInTheDocument();
    expect(screen.getByText("Most")).toBeInTheDocument();
  });

  it("shows only one row's body at a time", async () => {
    mountPage();
    await waitFor(() => expect(screen.getByText("Színek")).toBeInTheDocument());

    fireEvent.click(screen.getByText("Színek"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Pezsgő" })).toBeInTheDocument());

    fireEvent.click(screen.getByText("Dátum"));
    await waitFor(() => {
      // The colour rail is gone; opening Date closed Colours.
      expect(screen.queryByRole("button", { name: "Pezsgő" })).toBeNull();
    });
  });

  it("puts the monogram in the row readout and in the live preview", async () => {
    mountPage();
    await waitFor(() => expect(screen.getByText("Monogram")).toBeInTheDocument());
    // The Monogram row renders the couple's real monogram as its value, and the
    // hero eyebrow inside the preview renders it too (enabled by default).
    expect(screen.getAllByText("M & L").length).toBeGreaterThanOrEqual(2);
  });
});

describe("<DesignPage> smoke (/app/design/print)", () => {
  it("shows one shelf of real cards and shares the committed look", async () => {
    mountPage("/app/design/print");

    // The shelf: every printable, named. These used to exist twice, as a grid
    // of text chips up top and a grid of description cards further down.
    await waitFor(() => {
      expect(screen.getByText("Kártyák", { selector: "p" })).toBeInTheDocument();
    });
    for (const card of ["Ültetőkártya", "Asztalszám", "Menü"]) {
      expect(screen.getAllByText(card).length).toBeGreaterThanOrEqual(1);
    }

    // The identity is shared across both surfaces, so the same Look Bar and
    // the same Sample Table serve the print tab. The old read-only "inherited
    // identity" recap card, which repeated the look in a third way, is gone.
    expect(screen.getAllByText("Garden").length).toBe(2);
    expect(screen.queryByText("Közös arculat")).toBeNull();

    // The QR toggle is gone: no PDF renderer ever emitted a QR code.
    expect(screen.queryByText("QR-kód")).toBeNull();

    // Print-side fine tune uses the same row vocabulary as the guest tab.
    expect(screen.getByText("Keret")).toBeInTheDocument();
  });

  it("binds invitation, thank-you and schedule previews to the active workspace", async () => {
    mountPage("/app/design/print", [
      {
        id: 41,
        label: "Naplementés fogadalom",
        starts_at_minutes: 16 * 60 + 45,
        duration_minutes: 45,
        location: "Sári Udvar",
        notes: null,
        is_key_moment: true,
      },
      {
        id: 42,
        label: "Gyertyafényes vacsora",
        starts_at_minutes: 19 * 60 + 15,
        duration_minutes: null,
        location: null,
        notes: null,
        is_key_moment: true,
      },
    ]);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Meghívó" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Meghívó" }));

    await waitFor(() => {
      expect(screen.getAllByText("Mia & Lucas").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("Sári Udvar, Dunakiliti").length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.queryByText("Anna & Bence")).toBeNull();
    expect(screen.queryByText("A helyszín, Város")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Köszönőkártya" }));
    expect(screen.getAllByText("Mia & Lucas").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("2027. június 20.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Programkártya" }));
    await waitFor(() => {
      expect(screen.getAllByText("Naplementés fogadalom").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("16:45").length).toBeGreaterThanOrEqual(1);
      expect(screen.getAllByText("Gyertyafényes vacsora").length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.queryByText("15:00")).toBeNull();
    expect(screen.queryByText("Szertartás")).toBeNull();
  });
});
