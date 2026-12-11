import { describe, expect, it } from "vitest";

import { checkBlueprint, PREPROD_DEPLOYMENT, resolveConfig } from "./config";

const KEY = "preprod" + "A1b2C3d4".repeat(4);

describe("resolveConfig", () => {
  it("uses the public preprod deployment as defaults", () => {
    const r = resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: KEY });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.config.streamScriptHash).toBe(PREPROD_DEPLOYMENT.streamScriptHash);
    expect(r.config.streamReference).toEqual({ txHash: PREPROD_DEPLOYMENT.streamReferenceUtxo.slice(0, 64), outputIndex: 0 });
    expect(r.config.tusdUnit).toBe(PREPROD_DEPLOYMENT.tusdPolicyId + "74555344");
    expect(r.config.fee).toEqual({ address: PREPROD_DEPLOYMENT.platformFeeAddress, lovelace: 2_000_000n });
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
    // fee cap of the off-chain library (<= 100 ada) and mainnet addresses are refused
    expect(resolveConfig({ VITE_BLOCKFROST_PROJECT_ID: KEY, VITE_PLATFORM_FEE_LOVELACE: "500000000" }).ok).toBe(false);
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
