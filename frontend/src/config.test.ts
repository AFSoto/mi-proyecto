import { describe, expect, it } from "vitest";

import { DEFAULT_FEE_BPS, DEFAULT_FIXED_FEE_LOVELACE } from "mi-proyecto-off-chain";

import { checkBlueprint, PLATFORM_FEE_DEFAULTS, PREPROD_DEPLOYMENT, resolveConfig } from "./config";

const KEY = "preprod" + "A1b2C3d4".repeat(4);

describe("resolveConfig", () => {
  it("uses the public preprod deployment as defaults", () => {
    const r = resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: KEY });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.streamScriptHash).toBe(PREPROD_DEPLOYMENT.streamScriptHash);
    expect(r.config.streamReference).toEqual({ txHash: PREPROD_DEPLOYMENT.streamReferenceUtxo.slice(0, 64), outputIndex: 0 });
    expect(r.config.tusdUnit).toBe(PREPROD_DEPLOYMENT.tusdPolicyId + "74555344");
    expect(r.config.fee).toEqual({ address: PREPROD_DEPLOYMENT.platformFeeAddress, bps: 25, fixedLovelace: 0n });
  });

  it("requires a preprod Blockfrost key and never echoes it", () => {
    expect(resolveConfig({}).ok).toBe(false);
    const bad = "mainnet" + "x".repeat(32);
    const r = resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: bad });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).not.toContain(bad);
  });

  it("accepts overrides and rejects malformed ones", () => {
    const r = resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: KEY, VITE_PLATFORM_FEE_ADDRESS: "none", VITE_STREAM_REFERENCE_UTXO: "AB".repeat(32) + "#3" });
    expect(r.ok && r.config.fee).toBe(null);
    expect(r.ok && r.config.streamReference.outputIndex).toBe(3);
    expect(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: KEY, VITE_STREAM_REFERENCE_UTXO: "abc" }).ok).toBe(false);
    expect(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: KEY, VITE_TUSD_POLICY_ID: "zz" }).ok).toBe(false);
  });
});

describe("platform fee configuration", () => {
  const cfg = (env: Record<string, string>) => resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: KEY, ...env });
  const errorsOf = (env: Record<string, string>) => {
    const r = cfg(env);
    return r.ok ? [] : r.errors;
  };

  it("keeps the landing defaults in step with the off-chain library", () => {
    expect(PLATFORM_FEE_DEFAULTS.bps).toBe(DEFAULT_FEE_BPS);
    expect(BigInt(PLATFORM_FEE_DEFAULTS.fixedLovelace)).toBe(DEFAULT_FIXED_FEE_LOVELACE);
  });

  it("the historical demo fee is NOT the active configuration", () => {
    expect(PREPROD_DEPLOYMENT.demoPlatformFeeLovelace).toBe("2000000");
    const r = cfg({});
    expect(r.ok && r.config.fee?.fixedLovelace).toBe(0n);
  });

  it("accepts explicit bps, fixed part and address", () => {
    const addr = PREPROD_DEPLOYMENT.platformFeeAddress;
    const r = cfg({ VITE_PLATFORM_FEE_ADDRESS: ` ${addr} `, VITE_PLATFORM_FEE_BPS: "100", VITE_PLATFORM_FEE_LOVELACE: "5000000" });
    expect(r.ok && r.config.fee).toEqual({ address: addr, bps: 100, fixedLovelace: 5_000_000n });
    const z = cfg({ VITE_PLATFORM_FEE_BPS: "0", VITE_PLATFORM_FEE_LOVELACE: "0" });
    expect(z.ok && z.config.fee).toEqual({ address: addr, bps: 0, fixedLovelace: 0n });
  });

  it('"none" disables the fee (any case) and ignores the other fee vars', () => {
    for (const none of ["none", "NONE", " None "]) {
      const r = cfg({ VITE_PLATFORM_FEE_ADDRESS: none, VITE_PLATFORM_FEE_BPS: "x" });
      expect(r.ok && r.config.fee).toBe(null);
    }
  });

  it("rejects malformed or out-of-range values with Spanish messages", () => {
    for (const bps of ["101", "-1", "2.5", "25%", "0x10", "1e2", "abc", "1000"]) {
      const e = errorsOf({ VITE_PLATFORM_FEE_BPS: bps });
      expect(e.join(" "), bps).toContain("VITE_PLATFORM_FEE_BPS");
    }
    for (const fixed of ["5000001", "-1", "1.5", "2 ada", "99999999999"]) {
      const e = errorsOf({ VITE_PLATFORM_FEE_LOVELACE: fixed });
      expect(e.join(" "), fixed).toContain("VITE_PLATFORM_FEE_LOVELACE");
    }
    // mainnet, garbage, and a well-formed-looking but invalid test address
    for (const addr of [
      "addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x",
      "hola",
      "addr_test1qqqq",
    ]) {
      expect(errorsOf({ VITE_PLATFORM_FEE_ADDRESS: addr }).join(" "), addr).toMatch(/comisi|VITE_PLATFORM_FEE_ADDRESS/i);
    }
  });
});

describe("checkBlueprint", () => {
  const H = PREPROD_DEPLOYMENT.streamScriptHash;
  it("passes only when the blueprint matches the deployment", () => {
    expect(checkBlueprint(H, null, H)).toEqual({ ok: true, streamHash: H });
    const mm = checkBlueprint("00".repeat(28), null, H);
    expect(mm.ok).toBe(false);
    expect(!mm.ok && mm.reason).toBe("mismatch");
    expect(!mm.ok && mm.message).toContain("no coincide");
  });
  it("degrades gracefully when the blueprint is missing or broken", () => {
    const m = checkBlueprint(null, null, H);
    expect(!m.ok && m.reason).toBe("missing");
    expect(!m.ok && m.message).toContain("just build");
    expect(checkBlueprint(null, "boom", H).ok).toBe(false);
  });
});
