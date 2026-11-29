// Pointer-driven drag for a budget sub-line onto another category. Pointer
// events rather than HTML5 drag-and-drop, because HTML5 drag does not start on
// touch screens and the budget table is used on iPads too.
//
// Drop targets are any element carrying `data-drop-category="<category>"`.
// The grip is the only element that captures the pointer, so scrolling the
// page elsewhere still works. Near the top or bottom edge of the viewport the
// page scrolls by itself, so a category far down the list is still reachable.
// Escape cancels; releasing over no category, or over the line's own category,
// changes nothing.

import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

export interface SubLineDrag {
  lineId: number;
  fromCategory: string;
  label: string;
  /** Last pointer position, viewport coordinates. */
  x: number;
  y: number;
  /** Category currently under the pointer, or null. */
  over: string | null;
}

/** Auto-scroll starts this far from the top of the viewport. The top has to
 *  clear the app's fixed header (about 170px on an iPhone), or a pointer parked
 *  under the header never reaches the scroll zone. */
const EDGE_TOP_PX = 150;
/** ...and this far from the bottom, clearing the fixed tab bar. */
const EDGE_BOTTOM_PX = 110;
/** Largest auto-scroll step per frame, in CSS pixels. */
const MAX_STEP = 14;

function categoryUnder(x: number, y: number): string | null {
  const el = document.elementFromPoint(x, y);
  const target = el?.closest<HTMLElement>("[data-drop-category]");
  return target?.dataset.dropCategory ?? null;
}

export function useSubLineDrag(
  onDrop: (lineId: number, fromCategory: string, toCategory: string) => void,
) {
  const [drag, setDrag] = useState<SubLineDrag | null>(null);
  const dragRef = useRef<SubLineDrag | null>(null);
  const frameRef = useRef<number | null>(null);
  const onDropRef = useRef(onDrop);
  useEffect(() => {
    onDropRef.current = onDrop;
  });

  const stopLoop = useCallback(() => {
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  const update = useCallback((next: SubLineDrag | null) => {
    dragRef.current = next;
    setDrag(next);
  }, []);

  /** Each frame: scroll if the pointer sits near an edge, and re-check the
   *  category under it, since the page may have moved beneath a still pointer. */
  const tick = useCallback(() => {
    const d = dragRef.current;
    if (!d) {
      frameRef.current = null;
      return;
    }
    const vh = window.innerHeight;
    let step = 0;
    if (d.y < EDGE_TOP_PX) step = -MAX_STEP * (1 - d.y / EDGE_TOP_PX);
    else if (d.y > vh - EDGE_BOTTOM_PX) step = MAX_STEP * (1 - (vh - d.y) / EDGE_BOTTOM_PX);
    if (step !== 0) window.scrollBy(0, step);
    const over = categoryUnder(d.x, d.y);
    if (over !== d.over) update({ ...d, over });
    frameRef.current = requestAnimationFrame(tick);
  }, [update]);

  const cancel = useCallback(() => {
    stopLoop();
    update(null);
  }, [stopLoop, update]);

  // Escape abandons the drag from anywhere on the page.
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drag, cancel]);

  useEffect(() => () => stopLoop(), [stopLoop]);

  /** Event props for a grip button that drags one sub-line. */
  const gripFor = useCallback(
    (line: { id: number; category: string; label: string }) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        update({
          lineId: line.id,
          fromCategory: line.category,
          label: line.label,
          x: e.clientX,
          y: e.clientY,
          over: categoryUnder(e.clientX, e.clientY),
        });
        if (frameRef.current === null) frameRef.current = requestAnimationFrame(tick);
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        const d = dragRef.current;
        if (!d || d.lineId !== line.id) return;
        update({
          ...d,
          x: e.clientX,
          y: e.clientY,
          over: categoryUnder(e.clientX, e.clientY),
        });
      },
      onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
        const d = dragRef.current;
        if (!d || d.lineId !== line.id) return;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        cancelOrDrop(d);
      },
      onPointerCancel: () => cancel(),
    }),
    [cancel, tick, update],
  );

  function cancelOrDrop(d: SubLineDrag) {
    stopLoop();
    update(null);
    if (d.over && d.over !== d.fromCategory) {
      onDropRef.current(d.lineId, d.fromCategory, d.over);
    }
  }

  return { drag, gripFor, cancel };
}
