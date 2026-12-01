// /signup reached from the camera's "Weddly Camera only" choice wears the
// camera: same frame and legal footer, the chosen tier on the page, and no
// vendor/planner escape hatch. A plain /signup is unchanged.

import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "@/lib/auth";
import { I18nProvider } from "@/lib/i18n";
import { ToastProvider } from "@/components/ui/ToastProvider";
import RegisterPage from "@/pages/RegisterPage";

const realFetch = globalThis.fetch;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("weddly.locale", "en");
  globalThis.fetch = mock(() =>
    Promise.resolve(new Response("{}", { headers: { "Content-Type": "application/json" } })),
  ) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The tier button whose visible text is exactly `cap` (250 also contains 25). */
function tierButton(cap: string): HTMLElement {
  const hit = screen.getAllByRole("button").find((b) => b.textContent === cap);
  if (!hit) throw new Error(`no tier button ${cap}`);
  return hit;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/signup" element={<RegisterPage />} />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe("/signup after the camera choice", () => {
  it("wears the camera frame and shows the tier the visitor picked", () => {
    const { container } = renderAt(
      `/signup?camera_next=${encodeURIComponent("/camera/start?cap=100")}`,
    );
    // The camera's own footer is the marker of its frame.
    expect(screen.getByText("By Wēddly")).toBeTruthy();
    // The stand-alone summary for the 100-guest tier.
    expect(container.textContent ?? "").toMatch(/100/);
    // The camera path has no vendor/planner escape hatch.
    expect(screen.queryByText(/vendor/i, { selector: "a" })).toBeNull();
  });

  it("lets the visitor pick the package on the sign-up and remembers the pick", () => {
    renderAt(`/signup?camera_next=${encodeURIComponent("/camera/start?cap=100")}`);
    fireEvent.click(tierButton("25"));
    expect(localStorage.getItem("weddly.post_signup_destination") ?? "").toContain(
      "/camera/start?cap=25",
    );
    expect(tierButton("25").getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the Weddly signup as it was without the camera path", () => {
    renderAt("/signup");
    expect(screen.queryByText("By Wēddly")).toBeNull();
  });

  it("ignores a camera_next that is not a camera start path", () => {
    renderAt(`/signup?camera_next=${encodeURIComponent("https://evil.example/")}`);
    expect(screen.queryByText("By Wēddly")).toBeNull();
  });
});
