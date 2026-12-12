import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PREPROD_DEPLOYMENT as APP_DEFAULTS } from "./config";
import { DEMO_TXS, PREPROD_DEPLOYMENT, REPO_URL } from "./deployment";
import { APP_HASH, routeFromHash } from "./route";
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
});
