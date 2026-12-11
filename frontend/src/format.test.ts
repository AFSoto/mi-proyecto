import { describe, expect, it } from "vitest";

import { assetLabel, formatAsset, formatDuration, formatUnits, parseAmount, ratePerSecond } from "./format";

describe("amounts", () => {
  it("parses decimal input exactly (no floats)", () => {
    expect(parseAmount("1000")).toBe(1_000_000_000n);
    expect(parseAmount("12,5")).toBe(12_500_000n);
    expect(parseAmount(" 0.000001 ")).toBe(1n);
    expect(parseAmount("1.")).toBe(1_000_000n);
    for (const bad of ["", "-1", "1e6", "0.0000001", "abc", "1 000", "0x10", "1.2.3", "9".repeat(16)]) expect(parseAmount(bad)).toBeNull();
  });
  it("formats base units", () => {
    expect(formatUnits(0n)).toBe("0");
    expect(formatUnits(1n)).toBe("0,000001");
    expect(formatUnits(1_234_567_891_000n)).toBe("1.234.567,891");
    expect(formatUnits(140_277_778n)).toBe("140,277778");
    expect(formatUnits(2_000_000n, 6, 2)).toBe("2,00");
    expect(formatUnits(-5_000_000n)).toBe("-5");
  });
  it("labels assets as text", () => {
    expect(assetLabel({ policyId: "", assetName: "" })).toBe("ADA");
    expect(assetLabel({ policyId: "ab".repeat(28), assetName: "74555344" })).toBe("tUSD");
    expect(assetLabel({ policyId: "ab".repeat(28), assetName: "00ff" })).toBe("0x00ff");
    // markup in a token name stays plain text (React escapes it); unprintable bytes become hex
    expect(assetLabel({ policyId: "ab".repeat(28), assetName: "3c623e" })).toBe("<b>");
    const tusd = "ab".repeat(28) + "74555344";
    expect(formatAsset(1_500_000n, { policyId: "ab".repeat(28), assetName: "74555344" }, { tusdUnit: tusd })).toBe("1,5 tUSD");
    expect(formatAsset(15n, { policyId: "cd".repeat(28), assetName: "74555344" }, { tusdUnit: tusd })).toBe("15 tUSD");
  });
  it("live counter helpers", () => {
    expect(formatDuration(0)).toBe("0 s");
    expect(formatDuration(65_000)).toBe("1 min 5 s");
    expect(formatDuration(2 * 86400_000 + 3 * 3600_000)).toBe("2 d 3 h");
    expect(ratePerSecond(1_000_000_000n, 0, 3_600_000)).toBe(277_777n);
  });
});
