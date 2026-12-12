import { useRef, type CSSProperties, type ReactNode } from "react";

import { DEMO_TXS, EXPLORER_ADDRESS, EXPLORER_TOKEN_POLICY, EXPLORER_TX, PLATFORM_FEE_DEFAULTS, PREPROD_DEPLOYMENT, REPO_URL } from "../deployment";
import { APP_HASH } from "../route";
import { useRevealOnScroll } from "../motion";
import { CancelSplit } from "./CancelSplit";
import { DemoStream } from "./DemoStream";
import { FlowCanvas } from "./FlowCanvas";
import { Brand } from "./Logo";

// Landing page of Cauce (English). Every figure on this page comes from the
// real preprod deployment and its demo run (src/deployment.ts, README
// "Preprod deployment"): no invented users, volumes or partners.

/** Current fee model ("0.25%"); the demo run below predates it and paid a flat fee. */
const PLATFORM_FEE_PCT = `${PLATFORM_FEE_DEFAULTS.bps / 100}%`;
const DEMO_FEE_ADA = Number(PREPROD_DEPLOYMENT.demoPlatformFeeLovelace) / 1_000_000;

/** Stagger index for reveal-on-scroll delays (CSS var --i). */
const st = (i: number) => ({ "--i": i }) as CSSProperties;

function short(v: string, head = 10, tail = 6): string {
  return v.length <= head + tail + 1 ? v : `${v.slice(0, head)}…${v.slice(-tail)}`;
}

function External({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function Icon({ name }: { name: "clock" | "steps" | "seal" | "bound" | "ref" | "test" | "wallet" | "lock" }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, pathLength: 1 };
  const paths: Record<typeof name, ReactNode> = {
    clock: (
      <>
        <circle cx="12" cy="12" r="8.5" {...common} />
        <path d="M12 7.5V12l3 2" {...common} />
      </>
    ),
    steps: <path d="M4 18h5v-4h5v-4h6" {...common} />,
    seal: (
      <>
        <circle cx="12" cy="10" r="5.5" {...common} />
        <path d="M9 15l-1.5 5L12 18l4.5 2L15 15" {...common} />
      </>
    ),
    bound: (
      <>
        <path d="M4 12h12" {...common} />
        <path d="M19 5v14" {...common} />
        <path d="M13 8l4 4-4 4" {...common} />
      </>
    ),
    ref: (
      <>
        <rect x="4" y="4" width="10" height="12" rx="2" {...common} />
        <path d="M10 20h8a2 2 0 0 0 2-2V8" {...common} />
      </>
    ),
    test: (
      <>
        <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4A2 2 0 0 0 19 18l-5-9V3" {...common} />
        <path d="M7.5 15h9" {...common} />
      </>
    ),
    wallet: (
      <>
        <rect x="3.5" y="6" width="17" height="13" rx="2.5" {...common} />
        <path d="M16 12.5h2M3.5 9.5h17" {...common} />
      </>
    ),
    lock: (
      <>
        <rect x="5" y="10.5" width="14" height="9.5" rx="2" {...common} />
        <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" {...common} />
      </>
    ),
  };
  return (
    <svg className="icon" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {paths[name]}
    </svg>
  );
}

/** Animated icons of "How it works": drawn on reveal; the last one keeps flowing. */
function StepIcon({ name }: { name: "connect" | "create" | "flow" }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, pathLength: 1 };
  return (
    <svg className={`icon step-icon step-icon-${name}`} width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {name === "connect" && (
        <>
          <rect x="3" y="6.5" width="13" height="11" rx="2.5" {...common} />
          <path d="M3 10h13M12.5 13.5h1" {...common} />
          <path className="plug" d="M16 12h5M19 9.5v5" {...common} />
        </>
      )}
      {name === "create" && (
        <>
          <rect x="5" y="10.5" width="14" height="9.5" rx="2" {...common} />
          <path className="shackle" d="M8 10.5V8a4 4 0 0 1 8 0v2.5" {...common} />
          <path d="M12 14v2.5" {...common} />
        </>
      )}
      {name === "flow" && (
        <>
          <path className="wave" d="M3 9c3-3 6 3 9 0s6-3 9 0" {...common} />
          <path className="wave wave-2" d="M3 15c3-3 6 3 9 0s6-3 9 0" {...common} />
        </>
      )}
    </svg>
  );
}

export function Landing() {
  const d = PREPROD_DEPLOYMENT;
  const rootRef = useRef<HTMLDivElement>(null);
  useRevealOnScroll(rootRef);
  return (
    <div className="landing" ref={rootRef}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header">
        <div className="container nav">
          <Brand href="#top" />
          <nav aria-label="Sections" className="nav-links">
            <a href="#use-cases">Use cases</a>
            <a href="#how">How it works</a>
            <a href="#security">Security</a>
            <a href="#preprod">Live on preprod</a>
          </nav>
          <a className="btn btn-primary btn-sm" href={APP_HASH}>
            Launch app
          </a>
        </div>
      </header>

      <main id="main">
        <section className="hero" id="top">
          <FlowCanvas />
          <div className="container hero-grid">
            <div className="hero-copy">
              <p className="eyebrow">Payment streams on Cardano · live on preprod testnet</p>
              <h1>
                Money that flows <span className="grad">by the second</span>.
              </h1>
              <p className="lead">
                Cauce locks a payment in a Cardano smart contract and releases it continuously. Workers withdraw what they have earned at any
                moment; companies can stop early and only the unearned part goes back.
              </p>
              <div className="cta-row">
                <a className="btn btn-primary btn-cta" href={APP_HASH}>
                  Launch app
                  <span className="btn-arrow" aria-hidden="true">
                    →
                  </span>
                </a>
                <a className="btn btn-ghost" href="#preprod">
                  See it on preprod
                </a>
              </div>
              <p className="hero-note">Runs on the preprod testnet with Lace or Eternl. Test tokens only, no real money.</p>
            </div>
            <div className="hero-demo">
              <DemoStream />
            </div>
          </div>
        </section>

        <section className="section" aria-labelledby="problem-title">
          <div className="container split">
            <div className="panel" data-reveal="" style={st(0)}>
              <p className="kicker">The problem</p>
              <h2 id="problem-title">Paying people means trusting someone</h2>
              <p>
                A freelancer waits until the end of the month and hopes the invoice is paid. A company that pays up front hopes the work gets
                done. Token projects promise vesting schedules that live in a spreadsheet.
              </p>
            </div>
            <div className="panel panel-accent" data-reveal="" style={st(1)}>
              <p className="kicker">The solution</p>
              <h2>Let the contract keep the schedule</h2>
              <p>
                The money sits in a validator on-chain, not with either party. It unlocks with time, the worker can always withdraw what is
                earned, and an early stop is computed by the chain, so nobody has to trust the other side's arithmetic.
              </p>
            </div>
          </div>
        </section>

        <section className="section section-alt" id="use-cases" aria-labelledby="use-cases-title">
          <div className="container">
            <div data-reveal="">
              <p className="kicker">Two use cases</p>
              <h2 id="use-cases-title">One protocol, two ways to pay</h2>
            </div>
            <div className="cards-2">
              <article className="feature lift" data-reveal="" style={st(0)}>
                <Icon name="clock" />
                <h3>Pay by the second</h3>
                <p className="feature-for">For freelancers, contractors and employees</p>
                <ul className="checks">
                  <li>Salary unlocks continuously between a start and an end date.</li>
                  <li>The worker withdraws whenever they want, as often as they want.</li>
                  <li>The company can cancel early: the worker keeps everything earned up to that moment.</li>
                  <li>Pay in ADA or in a stable test token (tUSD).</li>
                </ul>
              </article>
              <article className="feature lift" data-reveal="" style={st(1)}>
                <Icon name="steps" />
                <h3>Vesting in tranches</h3>
                <p className="feature-for">For projects with their own token</p>
                <ul className="checks">
                  <li>Split an allocation for team or investors into several tranches.</li>
                  <li>Each tranche unlocks on its own schedule.</li>
                  <li>No early cancel: once locked, the tokens belong to the beneficiary on schedule.</li>
                  <li>Built on the IOG ContractsLibrary linear vesting validator, used unchanged.</li>
                </ul>
              </article>
            </div>
          </div>
        </section>

        <section className="section" id="early-cancel" aria-labelledby="split-title">
          <div className="container">
            <div data-reveal="">
              <p className="kicker">Early cancel, settled on-chain</p>
              <h2 id="split-title">When a company stops early, nobody argues about the math</h2>
              <p className="section-lead">
                The validator splits the locked amount at the moment of the cancel: what the worker earned goes to the worker, the rest goes back.
              </p>
            </div>
            <CancelSplit />
          </div>
        </section>

        <section className="section section-alt" id="how" aria-labelledby="how-title">
          <div className="container">
            <div data-reveal="">
              <p className="kicker">How it works</p>
              <h2 id="how-title">Three steps, all signed by your own wallet</h2>
            </div>
            <ol className="steps">
              <li className="lift" data-reveal="" style={st(0)}>
                <div className="step-top">
                  <span className="step-n" aria-hidden="true">
                    1
                  </span>
                  <StepIcon name="connect" />
                </div>
                <h3>Connect a wallet</h3>
                <p>Use Lace or Eternl (CIP-30) set to preprod. The app checks the network before anything is built.</p>
              </li>
              <li className="lift" data-reveal="" style={st(1)}>
                <div className="step-top">
                  <span className="step-n" aria-hidden="true">
                    2
                  </span>
                  <StepIcon name="create" />
                </div>
                <h3>Create the stream</h3>
                <p>
                  Choose the beneficiary, amount, asset and dates. Before signing you see the full summary: the platform fee (
                  {PLATFORM_FEE_PCT} of the locked amount; the ledger&apos;s min-ADA for the fee output, ~1 ADA, applies) and the network fee.
                </p>
              </li>
              <li className="lift" data-reveal="" style={st(2)}>
                <div className="step-top">
                  <span className="step-n" aria-hidden="true">
                    3
                  </span>
                  <StepIcon name="flow" />
                </div>
                <h3>Watch it flow</h3>
                <p>The worker sees earnings rise live and withdraws at any time. The company follows the status and can cancel early.</p>
              </li>
            </ol>
          </div>
        </section>

        <section className="section section-dark" id="security" aria-labelledby="security-title">
          <div className="container">
            <div data-reveal="">
              <p className="kicker">Security</p>
              <h2 id="security-title">Designed so the chain does the checking</h2>
            </div>
            <div className="cards-3">
              <article className="sec lift" data-reveal="" style={st(0)}>
                <Icon name="seal" />
                <h3>Seal token</h3>
                <p>
                  Every genuine stream carries a seal minted by the validator itself, only when the stream is created fully funded with a valid
                  datum. Claims and early cancels refuse any UTxO without it, so a fake stream is never treated as real.
                </p>
              </article>
              <article className="sec lift" data-reveal="" style={st(1)}>
                <Icon name="bound" />
                <h3>Early cancel at the upper bound</h3>
                <p>
                  When a company cancels early, what the worker is owed is computed at the upper bound of the transaction's validity range: the
                  latest moment the transaction can land. The worker is never paid for less time than has passed.
                </p>
              </article>
              <article className="sec lift" data-reveal="" style={st(2)}>
                <Icon name="ref" />
                <h3>Reference script</h3>
                <p>
                  The validator is published once on-chain as a reference script, parked at an address nobody can spend from. Transactions point
                  to it, which keeps them small and cheap.
                </p>
              </article>
              <article className="sec lift" data-reveal="" style={st(0)}>
                <Icon name="test" />
                <h3>Tested on a devnet</h3>
                <p>
                  Aiken unit tests for the validators, plus end-to-end tests on a local Yaci DevKit devnet, including attacks such as an early
                  cancel that underpays the worker, which the node rejects.
                </p>
              </article>
              <article className="sec lift" data-reveal="" style={st(1)}>
                <Icon name="wallet" />
                <h3>Your keys stay in your wallet</h3>
                <p>The web never asks for a seed phrase. It builds the transaction, and your wallet shows it to you before you sign.</p>
              </article>
              <article className="sec lift" data-reveal="" style={st(2)}>
                <Icon name="lock" />
                <h3>Strict web</h3>
                <p>A Content-Security-Policy allows only this site's own scripts and the Blockfrost preprod API. No third-party trackers or fonts.</p>
              </article>
            </div>
          </div>
        </section>

        <section className="section" id="preprod" aria-labelledby="preprod-title">
          <div className="container">
            <div data-reveal="">
              <p className="kicker">
                <span className="dot dot-inline" aria-hidden="true" /> Live on preprod
              </p>
              <h2 id="preprod-title">Deployed and exercised on Cardano preprod</h2>
              <p className="section-lead">Every value below is public and can be checked on the explorer.</p>
            </div>

            <div className="deploy-grid">
              <dl className="deploy" data-reveal="">
                <div>
                  <dt>Network</dt>
                  <dd>preprod (network id {d.networkId})</dd>
                </div>
                <div>
                  <dt>Stream script hash</dt>
                  <dd className="mono-wrap">{d.streamScriptHash}</dd>
                </div>
                <div>
                  <dt>Stream script address</dt>
                  <dd>
                    <External href={EXPLORER_ADDRESS + d.streamScriptAddress} className="mono-wrap">
                      {d.streamScriptAddress}
                    </External>
                  </dd>
                </div>
                <div>
                  <dt>Reference script UTxO</dt>
                  <dd className="mono-wrap">{d.streamReferenceUtxo}</dd>
                </div>
                <div>
                  <dt>tUSD policy id</dt>
                  <dd>
                    <External href={EXPLORER_TOKEN_POLICY + d.tusdPolicyId} className="mono-wrap">
                      {d.tusdPolicyId}
                    </External>
                  </dd>
                </div>
                <div>
                  <dt>Platform fee</dt>
                  <dd>
                    {PLATFORM_FEE_PCT} of the locked amount, shown before you sign; the ledger&apos;s min-ADA for the fee output (~1 ADA)
                    applies. <span className="muted">(The demo run below used the earlier flat {DEMO_FEE_ADA} ada fee.)</span>
                  </dd>
                </div>
              </dl>

              <div data-reveal="" style={st(1)}>
                <h3 className="timeline-title">End-to-end demo run</h3>
                <p className="muted small">Two wallets, company and worker: 1,000 tUSD over 60 minutes, a partial claim, then an early cancel.</p>
                <ol className="timeline">
                  {DEMO_TXS.map((t, i) => (
                    <li key={t.txHash} style={st(i)}>
                      <div className="timeline-head">
                        <span className="timeline-n">{i + 1}</span>
                        <b>{t.step}</b>
                        <External href={EXPLORER_TX + t.txHash} className="tx-link">
                          {short(t.txHash, 8, 4)} ↗
                        </External>
                      </div>
                      <p>{t.what}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </div>
        </section>

        <section className="section cta-final">
          <div className="container cta-box" data-reveal="">
            <h2>Try it with a preprod wallet</h2>
            <p>Get free test ada from the Cardano faucet, connect Lace or Eternl and create your first stream.</p>
            <div className="cta-row center">
              <a className="btn btn-primary" href={APP_HASH}>
                Launch app
              </a>
              <External href="https://docs.cardano.org/cardano-testnets/tools/faucet" className="btn btn-ghost">
                Testnet faucet
              </External>
            </div>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="container footer-grid">
          <div>
            <Brand />
            <p className="muted small">Payment streams and vesting tranches on Cardano. Testnet software: preprod only, test tokens have no value.</p>
          </div>
          <nav aria-label="Footer" className="footer-links">
            <External href={REPO_URL}>Source code on GitHub</External>
            <a href={APP_HASH}>Launch app</a>
            <a href="#security">Security</a>
            <a href="#preprod">Deployment</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
