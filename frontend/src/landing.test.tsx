import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PREPROD_DEPLOYMENT as APP_DEFAULTS } from "./config";
import { DEMO_TXS, PREPROD_DEPLOYMENT, REPO_URL } from "./deployment";
import { APP_HASH, routeFromHash } from "./route";
import { SPLIT, WORKER_TOTAL } from "./ui/CancelSplit";
import { Landing } from "./ui/Landing";

const html = renderToStaticMarkup(<Landing />);

describe("routeFromHash", () => {
  it("opens the app only on #/app", () => {
    expect(routeFromHash("#/app")).toBe("app");
    expect(routeFromHash("#/app/")).toBe("app");
    expect(routeFromHash("")).toBe("landing");
    expect(routeFromHash("#/")).toBe("landing");
    expect(routeFromHash("#how")).toBe("landing");
    expect(routeFromHash("#/apples")).toBe("landing");
  });
});

describe("Landing", () => {
  it("quotes the current fee model and marks the 2 ada fee as historical", () => {
    const text = html.replace(/<[^>]+>/g, "").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ");
    expect(text).toContain("0.25% of the locked amount, shown before you sign; the ledger's min-ADA for the fee output (~1 ADA) applies");
    expect(text).toContain("0.25% of the locked amount; the ledger's min-ADA for the fee output, ~1 ADA, applies");
    // every mention of the old flat fee is labelled as the demo's / historical
    for (const m of text.matchAll(/2 ada/gi)) {
      const around = text.slice(Math.max(0, m.index! - 80), m.index! + 80);
      expect(around).toMatch(/demo|historical|earlier/i);
    }
  });

  it("has the brand, the hero and a Launch app link to the app", () => {
    expect(html).toContain("Cauce");
    expect(html).toContain("by the second");
    expect(html).toMatch(new RegExp(`<a class="btn btn-primary[^"]*" href="${APP_HASH}">Launch app</a>`));
  });

  it("shows the real preprod deployment, the same data the app uses", () => {
    expect(PREPROD_DEPLOYMENT).toBe(APP_DEFAULTS);
    for (const v of [PREPROD_DEPLOYMENT.streamScriptHash, PREPROD_DEPLOYMENT.streamScriptAddress, PREPROD_DEPLOYMENT.tusdPolicyId, PREPROD_DEPLOYMENT.streamReferenceUtxo]) {
      expect(html).toContain(v);
    }
    // The reference script is the first demo transaction.
    expect(PREPROD_DEPLOYMENT.streamReferenceUtxo.startsWith(DEMO_TXS[0]!.txHash + "#")).toBe(true);
  });

  it("links every demo transaction to Cardanoscan preprod", () => {
    expect(DEMO_TXS).toHaveLength(6);
    for (const t of DEMO_TXS) {
      expect(t.txHash).toMatch(/^[0-9a-f]{64}$/);
      expect(html).toContain(`href="https://preprod.cardanoscan.io/transaction/${t.txHash}"`);
    }
  });

  it("links the repository", () => {
    expect(html).toContain(`href="${REPO_URL}"`);
  });

  it("opens external links safely and only to known hosts", () => {
    const external = [...html.matchAll(/<a [^>]*href="(https?:[^"]+)"[^>]*>/g)];
    expect(external.length).toBeGreaterThan(0);
    for (const [tag, href] of external) {
      expect(tag).toContain('rel="noopener noreferrer"');
      expect(new URL(href!).host).toMatch(/^(preprod\.cardanoscan\.io|github\.com|docs\.cardano\.org)$/);
    }
  });

  it("loads nothing from outside (no external scripts, styles, fonts or images)", () => {
    expect(html).not.toMatch(/<(script|link|img|iframe)\b/);
  });

  it("has one h1 and labelled sections", () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('id="main"');
    expect(html).toContain("Skip to content");
  });

  it("animates the early cancel with the real demo figures", () => {
    // 88.888888 claimed + 140.277778 at the cancel = 229.166666 to the worker;
    // 770.833334 back to the company; together the 1,000 tUSD locked.
    expect(WORKER_TOTAL).toBe(229.166666);
    expect(Math.round((WORKER_TOTAL + SPLIT.company) * 1e6) / 1e6).toBe(SPLIT.total);
    expect(DEMO_TXS[4]!.what).toContain(String(SPLIT.claimed));
    expect(DEMO_TXS[5]!.what).toContain(String(SPLIT.atCancel));
    expect(DEMO_TXS[5]!.what).toContain(String(SPLIT.company));
    expect(html).toContain("229.166666");
    expect(html).toContain("770.833334");
  });

  it("renders every animated element visible without JavaScript (nothing hidden inline)", () => {
    expect(html).not.toMatch(/style="[^"]*(opacity|visibility|display:\s*none)/);
    expect(html).toContain('class="flow-canvas"');
    expect(html).toContain("data-reveal");
  });
});
