// A button that asks for a deliberate press: hold it for `durationMs` and it
// confirms, release early and the fill drains away without confirming. The
// fill and the reversed label are written straight to the DOM from a rAF loop,
// so holding costs no React renders. Keyboard works the same way: hold Space or
// Enter.

import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from "react";

const FILL = "oklch(16% 0 0)";

export function HoldToConfirmButton({
  label,
  onConfirm,
  durationMs = 1500,
  className = "",
}: {
  label: string;
  onConfirm: () => void;
  durationMs?: number;
  className?: string;
}) {
  const fillRef = useRef<HTMLSpanElement>(null);
  const revealRef = useRef<HTMLSpanElement>(null);
  const frame = useRef<number | null>(null);
  const startedAt = useRef<number | null>(null);
  const confirmed = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function stopLoop() {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }

  /** One place moves both the black fill and the white label that rides it,
   *  so the reversed text is always exactly the part the fill has covered. */
  function paint(progress: number, animate: boolean) {
    const transition = animate
      ? "transform 240ms cubic-bezier(0.22, 1, 0.36, 1), clip-path 240ms cubic-bezier(0.22, 1, 0.36, 1)"
      : "none";
    const fill = fillRef.current;
    if (fill) {
      fill.style.transition = transition;
      fill.style.transform = `scaleX(${progress})`;
    }
    const reveal = revealRef.current;
    if (reveal) {
      reveal.style.transition = transition;
      reveal.style.clipPath = `inset(0 ${(1 - progress) * 100}% 0 0)`;
    }
  }

  function tick(now: number) {
    if (startedAt.current === null) return;
    const progress = Math.min(1, (now - startedAt.current) / durationMs);
    paint(progress, false);
    if (progress >= 1) {
      stopLoop();
      startedAt.current = null;
      confirmed.current = true;
      navigator.vibrate?.([18, 40, 18]);
      onConfirm();
      // Hold the full fill a beat so the completion reads, then re-arm: if the
      // confirm did not take (the card is still here), the button works again.
      resetTimer.current = setTimeout(() => {
        confirmed.current = false;
        paint(0, true);
      }, 600);
      return;
    }
    frame.current = requestAnimationFrame(tick);
  }

  function begin() {
    if (confirmed.current || startedAt.current !== null) return;
    startedAt.current = performance.now();
    frame.current = requestAnimationFrame(tick);
  }

  function release() {
    if (confirmed.current || startedAt.current === null) return;
    startedAt.current = null;
    stopLoop();
    paint(0, true);
  }

  useEffect(
    () => () => {
      stopLoop();
      if (resetTimer.current !== null) clearTimeout(resetTimer.current);
    },
    [],
  );

  function onPointerDown(e: PointerEvent<HTMLButtonElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    begin();
  }

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    if (!e.repeat) begin();
  }

  function onKeyUp(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key === " " || e.key === "Enter") release();
  }

  return (
    <button
      type="button"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={release}
      className={`relative isolate inline-flex min-h-11 select-none items-center overflow-hidden rounded-full border border-ink-300 px-3 text-xs font-medium text-ink-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink-200 sm:min-h-9 dark:border-umber-600 dark:text-paper-100 dark:focus-visible:ring-paper-50 ${className}`}
      style={{ touchAction: "manipulation", WebkitTouchCallout: "none" }}
    >
      <span
        ref={fillRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 origin-left"
        style={{ transform: "scaleX(0)", background: FILL }}
      />
      <span className="relative">{label}</span>
      <span
        ref={revealRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 flex items-center px-3 text-paper-50"
        style={{ clipPath: "inset(0 100% 0 0)" }}
      >
        {label}
      </span>
    </button>
  );
}
