import { useEffect, useRef, useState } from "react";

import { digitOffset, motionAllowed, useActive } from "../motion";

// Hero card: an illustration that ticks at the real rate of the preprod demo
// stream (1,000 tUSD over 60 minutes), looping. The whole part and the first
// decimal roll like an odometer; the fast decimals tick as plain text. The loop
// runs on requestAnimationFrame and pauses off screen or in a hidden tab.

export const DEMO_TOTAL = 1000; // tUSD streamed in the preprod demo
export const DEMO_SECONDS = 60 * 60; // over 60 minutes

const ROLLED_PLACES = [2, 1, 0, -1]; // hundreds … first decimal
const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];

function intDigitsOf(v: number): number {
  return Math.max(1, String(Math.floor(v)).length);
}

export function DemoStream() {
  const figRef = useRef<HTMLElement>(null);
  const active = useActive(figRef);
  const strips = useRef<Record<number, HTMLSpanElement | null>>({});
  const fastRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [intDigits, setIntDigits] = useState(1);
  const t0 = useRef<number | null>(null);

  useEffect(() => {
    if (!active) return;
    if (t0.current === null) t0.current = Date.now();
    const smooth = motionAllowed();
    let raf = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    let lastFast = 0;

    const draw = () => {
      const elapsed = ((Date.now() - t0.current!) / 1000) % DEMO_SECONDS;
      const earned = (DEMO_TOTAL * elapsed) / DEMO_SECONDS;
      for (const p of ROLLED_PLACES) {
        const el = strips.current[p];
        if (!el) continue;
        const off = smooth ? digitOffset(earned, p, p === -1) : Math.floor(digitOffset(earned, p, false));
        el.style.transform = `translateY(${(-off * 100) / DIGITS.length}%)`;
      }
      const now = performance.now();
      if (fastRef.current && (!smooth || now - lastFast > 50)) {
        lastFast = now;
        fastRef.current.textContent = earned.toFixed(6).slice(-5);
      }
      if (barRef.current) barRef.current.style.transform = `scaleX(${Math.max(0.004, elapsed / DEMO_SECONDS)})`;
      const n = intDigitsOf(earned);
      setIntDigits((prev) => (prev === n ? prev : n));
    };

    if (smooth) {
      const loop = () => {
        draw();
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    } else {
      draw();
      timer = setInterval(draw, 1000);
    }
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, [active]);

  const column = (p: number) => (
    <span className="odo-col" key={p}>
      <span className="odo-strip" ref={(el) => void (strips.current[p] = el)}>
        {DIGITS.map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </span>
    </span>
  );

  return (
    <figure className="demo-card" aria-labelledby="demo-caption" ref={figRef}>
      <div className="demo-head">
        <span className="pill pill-live">
          <span className="dot" aria-hidden="true" /> Streaming
        </span>
        <span className="demo-asset">tUSD</span>
      </div>
      <p className="demo-label">Earned so far</p>
      <p className="demo-amount" aria-hidden="true">
        <span className="odo">
          {ROLLED_PLACES.filter((p) => p >= 0 && p < intDigits).map(column)}
          <span className="odo-dot">.</span>
          {column(-1)}
          <span className="odo-fast" ref={fastRef}>
            00000
          </span>
        </span>
        <span className="demo-total"> / {DEMO_TOTAL.toLocaleString("en-US")}</span>
      </p>
      <div className="meter" aria-hidden="true">
        <div ref={barRef} />
      </div>
      <dl className="demo-facts">
        <div>
          <dt>Rate</dt>
          <dd>{(DEMO_TOTAL / DEMO_SECONDS).toFixed(6)} tUSD/s</dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>60 min</dd>
        </div>
        <div>
          <dt>Cancel early</dt>
          <dd>Earned part to worker</dd>
        </div>
      </dl>
      <figcaption id="demo-caption" className="demo-caption">
        Illustration at the rate of the real preprod demo: 1,000 tUSD streamed over 60 minutes.
      </figcaption>
    </figure>
  );
}
