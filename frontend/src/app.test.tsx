import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { App } from "./App";
import { LANDING_HASH } from "./route";

// Server render of the app shell (no wallet, no network): the header links
// back to the landing and the page explains what is missing instead of crashing.
describe("App shell", () => {
  const html = renderToStaticMarkup(<App />);

  it("shows the Cauce header with a way back to the landing", () => {
    expect(html).toContain("Cauce");
    expect(html).toContain(`href="${LANDING_HASH}"`);
    expect(html).toContain("preprod");
  });

  it("has a main landmark and a single h1", () => {
    expect(html).toContain('id="app-main"');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
  });
});

// Browser translators rewrite text nodes React still manages and crash
// re-renders ("removeChild ... not a child"): the app route opts out.
describe("App route", () => {
  it("is marked translate=no", async () => {
    const { Root } = await import("./Root");
    vi.stubGlobal("window", { location: { hash: "#/app" } });
    try {
      const html = renderToStaticMarkup(<Root />);
      expect(html).toMatch(/class="route-view"[^>]*translate="no"/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
