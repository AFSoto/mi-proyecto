import { useRef } from "react";

import { DEMO_TXS, EXPLORER_TX } from "../deployment";

// "How an early cancel splits the money", animated once when it scrolls into
// view (CSS transitions driven by the `in` class from useRevealOnScroll).
// The figures are those of the real preprod demo run (src/deployment.ts):
// 1,000 tUSD locked; the worker claimed 88.888888, then the company cancelled
// early: 140.277778 more to the worker, 770.833334 back to the company.

export const SPLIT = {
  total: 1000,
  claimed: 88.888888,
  atCancel: 140.277778,
  company: 770.833334,
} as const;

export const WORKER_TOTAL = Math.round((SPLIT.claimed + SPLIT.atCancel) * 1e6) / 1e6; // 229.166666

const pct = (v: number) => `${((100 * v) / SPLIT.total).toFixed(4)}%`;
const fmt = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 6, maximumFractionDigits: 6 });

export function CancelSplit() {
  const figRef = useRef<HTMLElement>(null);
  const claimTx = DEMO_TXS[4]!;
  const cancelTx = DEMO_TXS[5]!;

  const replay = () => {
    const el = figRef.current;
    if (!el) return;
    // Jump back to the start without transitions, then play them again.
    el.classList.add("split-reset");
    el.classList.remove("in");
    void el.offsetWidth; // force a reflow at the hidden state
    el.classList.remove("split-reset");
    el.classList.add("in");
  };

  return (
    <figure className="split-fig" data-reveal="" ref={figRef} aria-labelledby="split-caption">
      <div className="split-bar" role="img" aria-label={`Of ${fmt(SPLIT.total)} tUSD: ${fmt(WORKER_TOTAL)} to the worker, ${fmt(SPLIT.company)} back to the company.`}>
        <span className="seg seg-claimed" style={{ width: pct(SPLIT.claimed) }} />
        <span className="seg seg-cancel" style={{ width: pct(SPLIT.atCancel) }} />
        <span className="seg seg-company" style={{ width: pct(SPLIT.company) }} />
        <span className="split-cut" style={{ left: pct(WORKER_TOTAL) }} aria-hidden="true">
          <span>Cancel</span>
        </span>
      </div>

      <div className="split-legend">
        <div className="split-side split-worker">
          <p className="split-who">
            <span className="swatch swatch-worker" aria-hidden="true" /> Worker keeps
          </p>
          <p className="split-amt">
            {fmt(WORKER_TOTAL)} <span>tUSD</span>
          </p>
          <p className="split-detail">
            {fmt(SPLIT.claimed)} claimed while streaming + {fmt(SPLIT.atCancel)} paid out at the cancel
          </p>
        </div>
        <div className="split-side split-company">
          <p className="split-who">
            <span className="swatch swatch-company" aria-hidden="true" /> Company recovers
          </p>
          <p className="split-amt">
            {fmt(SPLIT.company)} <span>tUSD</span>
          </p>
          <p className="split-detail">The unearned part, computed by the validator</p>
        </div>
      </div>

      <figcaption id="split-caption" className="split-caption">
        <span>
          Real numbers from the preprod demo run: 1,000 tUSD locked, a{" "}
          <a href={EXPLORER_TX + claimTx.txHash} target="_blank" rel="noopener noreferrer">
            partial claim<span className="sr-only"> (opens in a new tab)</span>
          </a>
          , then an{" "}
          <a href={EXPLORER_TX + cancelTx.txHash} target="_blank" rel="noopener noreferrer">
            early cancel<span className="sr-only"> (opens in a new tab)</span>
          </a>
          .
        </span>
        <button type="button" className="btn-replay" onClick={replay}>
          Replay
        </button>
      </figcaption>
    </figure>
  );
}
