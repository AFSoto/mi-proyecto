import { useEffect, useRef } from "react";

import { motionAllowed, useActive } from "../motion";

// Hero background: soft currents flowing left to right, like water in a
// channel ("cauce"). Own canvas code, no library. Decorative only
// (aria-hidden). It pauses off screen and in hidden tabs, caps the pixel
// ratio, scales the particle count to the width, and with reduced motion it
// draws one still frame.

type Lane = { y: number; amp: number; k: number; phase: number; speed: number };
type Particle = { lane: number; x: number; v: number; len: number; alpha: number; hue: 0 | 1 };

const COLORS = ["46, 230, 197", "90, 169, 255"]; // --brand-accent, --brand-accent-2

function laneY(l: Lane, x: number, t: number, h: number): number {
  return l.y * h + l.amp * h * Math.sin(x * l.k + l.phase + t * l.speed) + 0.25 * l.amp * h * Math.sin(x * l.k * 2.3 + l.phase * 1.7);
}

export function FlowCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  const active = useActive(ref);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx) return;
    const animate = motionAllowed();

    let w = 0;
    let h = 0;
    let lanes: Lane[] = [];
    let parts: Particle[] = [];
    // Deterministic pseudo-random so the still frame always looks the same.
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

    const setup = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seed = 7;
      const nLanes = w < 640 ? 6 : 9;
      lanes = Array.from({ length: nLanes }, (_, i) => ({
        y: 0.12 + (0.8 * i) / (nLanes - 1),
        amp: 0.025 + rnd() * 0.035,
        k: (2 * Math.PI) / (w * (0.6 + rnd() * 0.6) || 1),
        phase: rnd() * Math.PI * 2,
        speed: 0.08 + rnd() * 0.1,
      }));
      const n = Math.min(120, Math.round(w / (w < 640 ? 14 : 11)));
      parts = Array.from({ length: n }, () => ({
        lane: Math.floor(rnd() * nLanes),
        x: rnd() * w,
        v: 18 + rnd() * 42,
        len: 30 + rnd() * 70,
        alpha: 0.25 + rnd() * 0.5,
        hue: rnd() < 0.62 ? 0 : 1,
      }));
    };

    const frame = (t: number, dt: number) => {
      ctx.clearRect(0, 0, w, h);
      // Faint riverbed: the lanes themselves.
      ctx.lineWidth = 1;
      for (const l of lanes) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 24) {
          const y = laneY(l, x, t, h);
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = "rgba(160, 220, 230, 0.06)";
        ctx.stroke();
      }
      // Currents: short glowing strokes travelling along the lanes.
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      for (const p of parts) {
        p.x += p.v * dt;
        if (p.x - p.len > w) p.x = -rnd() * 80;
        const l = lanes[p.lane]!;
        const x0 = p.x - p.len;
        const grad = ctx.createLinearGradient(x0, 0, p.x, 0);
        grad.addColorStop(0, `rgba(${COLORS[p.hue]}, 0)`);
        grad.addColorStop(1, `rgba(${COLORS[p.hue]}, ${p.alpha})`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i <= 6; i++) {
          const x = x0 + (p.len * i) / 6;
          const y = laneY(l, x, t, h);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
    };

    setup();
    let raf = 0;
    let last = performance.now();
    let t = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt;
      frame(t, dt);
      raf = requestAnimationFrame(loop);
    };
    if (animate && active) raf = requestAnimationFrame(loop);
    else frame(0, 0);

    const onResize = () => {
      setup();
      if (!animate || !active) frame(t, 0);
    };
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(onResize) : null;
    if (ro) ro.observe(canvas);
    else window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [active]);

  return <canvas ref={ref} className="flow-canvas" aria-hidden="true" />;
}
