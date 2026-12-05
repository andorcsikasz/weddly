// A partner who signs up from an invite link must end up ACCEPTING it, not
// creating a workspace of their own. The invite travels as a remembered
// destination (router state does not survive the verification email), and
// two hand-offs read it back: the verify step, and the onboarding wizard for a
// login. The server's accept path is covered in
// backend/tests/api/invite_lifecycle.e2e.test.ts.

import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { EntryDialogProvider } from "@/components/ui/EntryDialogProvider";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { AuthProvider } from "@/lib/auth";
import { I18nProvider } from "@/lib/i18n";
import InvitePage from "@/pages/InvitePage";
import OnboardingWizard from "@/pages/OnboardingWizard";
import VerifyEmailPage from "@/pages/VerifyEmailPage";

const realFetch = globalThis.fetch;
const TOKEN = "a369332d4028b3a058b47c8f8f49a557c618f85867118b79";
const KEY = "weddly.post_signup_destination";

type Calls = { method: string; url: string };
let calls: Calls[] = [];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const sessionUser = {
  id: 9,
  email: "golda@example.test",
  full_name: "Golda",
  couple_id: null,
  role: "owner",
  user_type: "couple",
  verified_email: true,
  camera_only: false,
  locale: "en",
};

/** A fetch double. `loggedIn` decides whether /api/auth/me returns a user. */
function installFetch(opts: { loggedIn: boolean }) {
  calls = [];
  globalThis.fetch = mock((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url.includes(`/api/invites/${TOKEN}`)) {
      return Promise.resolve(
        json({
          invite: {
            couple_id: 1325,
            invited_email: "golda@example.test",
            expires_at: Date.now() + 86400000,
          },
          couple_display_name: "Goldi & Jakab",
        }),
      );
    }
    if (url.includes("/api/auth/verify/")) {
      return Promise.resolve(json({ token: "session.sig", user: sessionUser }, 201));
    }
    if (url.includes("/api/auth/me")) {
      return Promise.resolve(
        opts.loggedIn ? json({ user: sessionUser }) : json({ error: "unauthorized" }, 401),
      );
    }
    if (url.includes("/api/couples/current")) {
      return Promise.resolve(json({ couple: null }));
    }
    return Promise.resolve(json({}));
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("weddly.locale", "en");
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Where the app lands: a marker per route, so a test asserts the destination. */
function Landed({ name }: { name: string }) {
  return <p data-testid="landed">{name}</p>;
}

function renderApp(start: string) {
  return render(
    <MemoryRouter initialEntries={[start]}>
      <I18nProvider>
        <ToastProvider>
          <EntryDialogProvider>
            <AuthProvider>
              <Routes>
                <Route path="/invite/:token" element={<InvitePage />} />
                <Route path="/verify-email/:token" element={<VerifyEmailPage />} />
                <Route path="/onboarding" element={<OnboardingWizard />} />
                <Route path="/signup" element={<Landed name="signup" />} />
                <Route path="/login" element={<Landed name="login" />} />
                <Route path="/app" element={<Landed name="app" />} />
              </Routes>
            </AuthProvider>
          </EntryDialogProvider>
        </ToastProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

function remembered(): string | null {
  const raw = localStorage.getItem(KEY);
  return raw === null ? null : (JSON.parse(raw) as { path: string }).path;
}

describe("invite sign-up hand-off", () => {
  it("the invite page's sign-up link remembers the invite before leaving", async () => {
    installFetch({ loggedIn: false });
    renderApp(`/invite/${TOKEN}`);
    fireEvent.click(await screen.findByRole("link", { name: "Create account" }));
    expect(screen.getByTestId("landed")).toHaveTextContent("signup");
    expect(remembered()).toBe(`/invite/${TOKEN}`);
  });

  it("the verify step hands a remembered invite back instead of onboarding", async () => {
    installFetch({ loggedIn: false });
    localStorage.setItem(KEY, JSON.stringify({ path: `/invite/${TOKEN}`, at: Date.now() }));
    renderApp("/verify-email/verify-token");
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes(`/api/invites/${TOKEN}`))).toBe(true),
    );
    // The invite page is what renders now, and the remembered value is spent.
    expect(await screen.findByText(/Goldi & Jakab/)).toBeInTheDocument();
    expect(remembered()).toBeNull();
    expect(calls.some((c) => c.url.includes("/api/couples/current"))).toBe(false);
  });

  it("onboarding (after a login) hands an invite back before creating a workspace", async () => {
    installFetch({ loggedIn: true });
    localStorage.setItem(KEY, JSON.stringify({ path: `/invite/${TOKEN}`, at: Date.now() }));
    renderApp("/onboarding");
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes(`/api/invites/${TOKEN}`))).toBe(true),
    );
    expect(remembered()).toBeNull();
    // No workspace was created on the way through the wizard.
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/api/couples"))).toBe(false);
  });
});
