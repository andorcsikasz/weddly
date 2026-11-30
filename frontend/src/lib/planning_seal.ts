// The full-page celebration for declaring a plan over. The whole viewport goes
// black, a white dove lands in the middle with rings pulsing out from it, one
// shimmer crosses the page, and confetti fires in three waves from both bottom
// corners and the centre. Click-through, no-op under prefers-reduced-motion,
// and self-removing after TOTAL_MS. Web Animations only (transform and opacity),
// so there is no stylesheet to keep in step with the rest of the app.

import { fireConfetti } from "./confetti";

/** Off-white and grey: the seal's own palette, kept beside the only code that
 *  paints with it. Not exported from confetti.ts, because a test that mocks that
 *  module process-wide would otherwise drop this import. */
const SEAL_COLORS = ["#FFFFFF", "#F2F2F2", "#D0D0D0", "#9A9A9A", "#FFFFFF"] as const;

const TOTAL_MS = 2500;
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

export function celebratePlanningSealed(label: string): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

  const W = window.innerWidth;
  const H = window.innerHeight;
  const overlay = document.createElement("div");
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:9998;overflow:hidden;background:#000";
  document.body.appendChild(overlay);

  // 1. The page goes black, then fades back out over the last stretch.
  overlay.animate(
    [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }],
    { duration: TOTAL_MS, easing: "linear", fill: "both" },
  );

  // 2. Rings: two white circles expand from the dove's centre.
  for (const [i, delay] of [
    [0, 380],
    [1, 620],
  ] as const) {
    const ring = document.createElement("div");
    ring.style.cssText =
      "position:absolute;left:50%;top:44%;width:240px;height:240px;margin:-120px 0 0 -120px;border-radius:9999px;border:2px solid rgb(255 255 255 / 0.9);";
    overlay.appendChild(ring);
    ring.animate(
      [
        { transform: "scale(0.4)", opacity: 0 },
        { transform: "scale(1)", opacity: i === 0 ? 0.9 : 0.5, offset: 0.25 },
        { transform: "scale(4.2)", opacity: 0 },
      ],
      { duration: 1100, delay, easing: EASE_OUT, fill: "both" },
    );
  }

  // 3. Shimmer: one white band crosses the black page.
  const sweep = document.createElement("div");
  sweep.style.cssText =
    "position:absolute;left:0;top:-10%;width:40%;height:120%;background:linear-gradient(100deg in oklch,transparent 0%,oklch(100% 0 0 / 0.22) 50%,transparent 100%);";
  overlay.appendChild(sweep);
  sweep.animate(
    [
      { transform: "translateX(-110%) skewX(-12deg)", opacity: 0 },
      { transform: "translateX(40%) skewX(-12deg)", opacity: 1, offset: 0.5 },
      { transform: "translateX(260%) skewX(-12deg)", opacity: 0 },
    ],
    { duration: 1300, delay: 180, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "both" },
  );

  // 4. The dove lands large, overshoots and settles, with the label beneath.
  const badge = document.createElement("div");
  badge.style.cssText =
    "position:absolute;left:50%;top:44%;display:flex;flex-direction:column;align-items:center;gap:18px;transform:translate(-50%,-50%);";
  const dove = document.createElement("img");
  dove.src = "/dove.svg";
  dove.alt = "";
  dove.width = 200;
  dove.height = 200;
  dove.style.cssText = "display:block;width:200px;height:200px";
  badge.appendChild(dove);
  const caption = document.createElement("div");
  caption.textContent = label;
  caption.style.cssText =
    "font-family:inherit;font-size:1.5rem;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:#FFFFFF;white-space:nowrap;";
  badge.appendChild(caption);
  overlay.appendChild(badge);
  badge.animate(
    [
      { transform: "translate(-50%,-50%) scale(0.5)", opacity: 0 },
      { transform: "translate(-50%,-50%) scale(1.07)", opacity: 1, offset: 0.4 },
      { transform: "translate(-50%,-50%) scale(1)", opacity: 1, offset: 0.55 },
      { transform: "translate(-50%,-50%) scale(1)", opacity: 1, offset: 0.9 },
      { transform: "translate(-50%,-50%) scale(0.98)", opacity: 0 },
    ],
    { duration: TOTAL_MS, easing: EASE_OUT, fill: "both" },
  );

  // 5. Confetti in three waves: both bottom corners, the centre, then low flanks.
  const cannonAngle = Math.PI / 3;
  const cannonSpread = Math.PI * 0.42;
  fireConfetti(
    { x: 0, y: H },
    { colors: SEAL_COLORS, count: 140, angle: -cannonAngle, spread: cannonSpread },
  );
  fireConfetti(
    { x: W, y: H },
    { colors: SEAL_COLORS, count: 140, angle: -(Math.PI - cannonAngle), spread: cannonSpread },
  );
  window.setTimeout(() => {
    fireConfetti({ x: W / 2, y: H * 0.5 }, { colors: SEAL_COLORS, count: 90 });
  }, 380);
  window.setTimeout(() => {
    fireConfetti(
      { x: W * 0.2, y: H * 0.9 },
      { colors: SEAL_COLORS, count: 60, angle: -Math.PI / 2.6 },
    );
    fireConfetti(
      { x: W * 0.8, y: H * 0.9 },
      { colors: SEAL_COLORS, count: 60, angle: -(Math.PI - Math.PI / 2.6) },
    );
  }, 1000);

  window.setTimeout(() => overlay.remove(), TOTAL_MS);
}
