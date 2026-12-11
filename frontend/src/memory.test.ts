import { describe, expect, it } from "vitest";

import { recallBeneficiary, rememberBeneficiary } from "./memory";

function store() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}
const SEAL = "ab".repeat(32);
const ADDR = "addr_test1q" + "z".repeat(60);

describe("memory (public addresses only)", () => {
  it("remembers and recalls the worker address of a seal", () => {
    const s = store();
    rememberBeneficiary(s, SEAL, ADDR);
    expect(recallBeneficiary(s, SEAL)).toBe(ADDR);
    expect(recallBeneficiary(s, "cd".repeat(32))).toBe("");
  });
  it("ignores tampered or malformed storage", () => {
    const s = store();
    s.m.set("streamflow:beneficiaryBySeal", JSON.stringify({ [SEAL]: "<img src=x onerror=alert(1)>", bad: ADDR }));
    expect(recallBeneficiary(s, SEAL)).toBe("");
    s.m.set("streamflow:beneficiaryBySeal", "{not json");
    expect(recallBeneficiary(s, SEAL)).toBe("");
    expect(recallBeneficiary(undefined, SEAL)).toBe("");
  });
});
