// The drag that moves a budget sub-line to another category. happy-dom has no
// real hit-testing, so `elementFromPoint` is stubbed to return whichever drop
// target the test puts under the pointer.

import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useSubLineDrag } from "@/lib/sub_line_drag";

const line = { id: 7, category: "other", label: "Tourist tax for 22 people" };

function target(category: string): HTMLElement {
  const el = document.createElement("tr");
  el.dataset.dropCategory = category;
  document.body.appendChild(el);
  return el;
}

/** Minimal stand-in for the React pointer event the grip handlers receive. */
function pointer(x: number, y: number) {
  return {
    pointerId: 1,
    pointerType: "touch",
    button: 0,
    clientX: x,
    clientY: y,
    preventDefault() {},
    currentTarget: {
      setPointerCapture() {},
      releasePointerCapture() {},
      hasPointerCapture() {
        return true;
      },
    },
  } as unknown as Parameters<
    ReturnType<ReturnType<typeof useSubLineDrag>["gripFor"]>["onPointerDown"]
  >[0];
}

let under: HTMLElement | null = null;
const originalFromPoint = document.elementFromPoint;

beforeEach(() => {
  under = null;
  document.elementFromPoint = (() => under) as unknown as typeof document.elementFromPoint;
});
afterEach(() => {
  document.body.innerHTML = "";
  document.elementFromPoint = originalFromPoint;
});

describe("useSubLineDrag", () => {
  it("moves the line when released over another category", () => {
    const onDrop = mock((_id: number, _from: string, _to: string) => {});
    const { result } = renderHook(() => useSubLineDrag(onDrop));
    const grip = result.current.gripFor(line);
    under = target("catering");

    act(() => grip.onPointerDown(pointer(100, 300)));
    act(() => grip.onPointerMove(pointer(110, 320)));
    expect(result.current.drag?.over).toBe("catering");
    act(() => grip.onPointerUp(pointer(110, 320)));

    expect(onDrop).toHaveBeenCalledTimes(1);
    expect(onDrop.mock.calls[0]).toEqual([7, "other", "catering"]);
    expect(result.current.drag).toBeNull();
  });

  it("does nothing when released over the line's own category", () => {
    const onDrop = mock((_id: number, _from: string, _to: string) => {});
    const { result } = renderHook(() => useSubLineDrag(onDrop));
    const grip = result.current.gripFor(line);
    under = target("other");
    act(() => grip.onPointerDown(pointer(100, 300)));
    act(() => grip.onPointerUp(pointer(100, 300)));
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("does nothing when released over no category", () => {
    const onDrop = mock((_id: number, _from: string, _to: string) => {});
    const { result } = renderHook(() => useSubLineDrag(onDrop));
    const grip = result.current.gripFor(line);
    under = null;
    act(() => grip.onPointerDown(pointer(100, 300)));
    act(() => grip.onPointerUp(pointer(100, 300)));
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("cancels on Escape without moving anything", () => {
    const onDrop = mock((_id: number, _from: string, _to: string) => {});
    const { result } = renderHook(() => useSubLineDrag(onDrop));
    const grip = result.current.gripFor(line);
    under = target("venue");
    act(() => grip.onPointerDown(pointer(100, 300)));
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(result.current.drag).toBeNull();
    act(() => grip.onPointerUp(pointer(100, 300)));
    expect(onDrop).not.toHaveBeenCalled();
  });
});
