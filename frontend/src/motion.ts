// Motion helpers for the landing page and the app. No animation library:
// CSS transitions, IntersectionObserver and requestAnimationFrame only.
//
// Everything degrades safely: with no window (server render, tests), no
// IntersectionObserver, no matchMedia, or when the visitor prefers reduced
// motion, the `motion` class is never set on <html>, so every element is shown
// in its final state and nothing moves.

import { useEffect, useState, type RefObject } from "react";

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";
export const MOTION_CLASS = "motion";

type MotionEnv = {
  matchMedia?: (q: string) => { matches: boolean };
  IntersectionObserver?: unknown;
};

function env(): MotionEnv | null {
  return typeof window === "undefined" ? null : (window as unknown as MotionEnv);
}

/** True when the visitor asked the system to reduce motion (false if unknown). */
export function prefersReducedMotion(w: MotionEnv | null = env()): boolean {
  try {
    return !!w?.matchMedia?.(REDUCE_QUERY).matches;
  } catch {
    return false;
  }
}

/** Animations run only in a real browser that can observe scrolling and does not prefer reduced motion. */
export function motionAllowed(w: MotionEnv | null = env()): boolean {
  return !!w && typeof w.IntersectionObserver === "function" && !prefersReducedMotion(w);
}

/** Sets (or clears) the `motion` class on <html> and keeps it in sync with the system setting. */
export function initMotion(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const apply = () => root.classList.toggle(MOTION_CLASS, motionAllowed());
  apply();
  // Browsers with the View Transitions API cross-fade landing <-> app (Root.tsx).
  root.classList.toggle("vt", typeof (document as { startViewTransition?: unknown }).startViewTransition === "function");
  try {
    window.matchMedia?.(REDUCE_QUERY).addEventListener?.("change", apply);
  } catch {
    /* old browsers: keep the first value */
  }
}

/**
 * Reveal on scroll: every `[data-reveal]` element inside `root` gets the class
 * `in` the first time it enters the viewport. Without motion, all of them get
 * it immediately (the CSS hides nothing unless <html> has the `motion` class).
 */
export function useRevealOnScroll(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const targets = Array.from(el.querySelectorAll<HTMLElement>("[data-reveal]"));
    if (!motionAllowed()) {
      targets.forEach((t) => t.classList.add("in"));
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add("in");
            io.unobserve(e.target);
          }
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
    );
    targets.forEach((t) => io.observe(t));
    return () => io.disconnect();
  }, [root]);
}

/**
 * True while `ref` is on screen AND the tab is visible: used to pause canvas
 * and requestAnimationFrame loops. Defaults to true where it cannot observe.
 */
export function useActive(ref: RefObject<Element | null>): boolean {
  const [onScreen, setOnScreen] = useState(true);
  const [tabVisible, setTabVisible] = useState(true);
  useEffect(() => {
    const el = ref.current;
    const w = env();
    if (!el || !w || typeof w.IntersectionObserver !== "function") return;
    const io = new IntersectionObserver((entries) => setOnScreen(entries.some((e) => e.isIntersecting)));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setTabVisible(document.visibilityState !== "hidden");
    onVis();
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  return onScreen && tabVisible;
}

/** Odometer offset of one digit column (0..10, 10 = the wrapped "0"). */
export function digitOffset(value: number, place: number, continuous: boolean): number {
  const v = value / 10 ** place;
  const whole = Math.floor(v);
  const digit = ((whole % 10) + 10) % 10;
  const frac = v - whole;
  if (continuous) return digit + frac;
  // Higher digits stay put and roll over only in the last 6% before a carry.
  const w = 0.06;
  return digit + Math.min(1, Math.max(0, (frac - (1 - w)) / w));
}
