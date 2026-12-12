import { describe, expect, it } from "vitest";

import { digitOffset, motionAllowed, prefersReducedMotion } from "./motion";

const media = (reduce: boolean) => (q: string) => ({ matches: reduce && q.includes("reduce") });
function IO() {}

describe("motion fallbacks", () => {
  it("stays still without a browser (server render, tests)", () => {
    expect(typeof window).toBe("undefined");
    expect(motionAllowed()).toBe(false);
    expect(prefersReducedMotion()).toBe(false);
  });

  it("needs IntersectionObserver and no reduced-motion preference", () => {
    expect(motionAllowed({ matchMedia: media(false), IntersectionObserver: IO })).toBe(true);
    expect(motionAllowed({ matchMedia: media(true), IntersectionObserver: IO })).toBe(false);
    expect(motionAllowed({ matchMedia: media(false) })).toBe(false);
    // No matchMedia (old browser / jsdom): treated as "no preference".
    expect(motionAllowed({ IntersectionObserver: IO })).toBe(true);
    expect(
      prefersReducedMotion({
        matchMedia: () => {
          throw new Error("unsupported");
        },
      }),
    ).toBe(false);
  });
});

describe("digitOffset (odometer)", () => {
  it("shows the right digit at each place", () => {
    expect(Math.floor(digitOffset(229.166666, 2, false))).toBe(2);
    expect(Math.floor(digitOffset(229.166666, 1, false))).toBe(2);
    expect(Math.floor(digitOffset(229.166666, 0, false))).toBe(9);
    expect(Math.floor(digitOffset(229.166666, -1, true))).toBe(1);
  });

  it("rolls the lowest column continuously and the others only near a carry", () => {
    expect(digitOffset(0.25, -1, true)).toBeCloseTo(2.5);
    expect(digitOffset(14, 1, false)).toBe(1);
    expect(digitOffset(19.97, 1, false)).toBeGreaterThan(1);
    expect(digitOffset(19.97, 1, false)).toBeLessThan(2);
    expect(digitOffset(99.999999, 1, false)).toBeCloseTo(10, 3); // the wrapped "0"
  });
});
