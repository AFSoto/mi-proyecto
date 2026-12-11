import type { UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { addressesToWatch, fetchReference, loadBlueprintScripts } from "./session";
import { readBlueprint } from "./test/fixtures";
import { PREPROD_DEPLOYMENT } from "./config";

const H = "ab".repeat(28);
const ref = { txHash: "cd".repeat(32), outputIndex: 0 };
const refUtxo = (scriptHash?: string): UTxO => ({
  input: ref,
  output: { address: "addr_test1w", amount: [{ unit: "lovelace", quantity: "1" }], scriptHash },
});

describe("session wiring", () => {
  it("checks the reference script UTxO against the blueprint hash", async () => {
    await expect(fetchReference({ fetchUTxOs: async () => [refUtxo(H)] }, ref, H)).resolves.toBeTruthy();
    await expect(fetchReference({ fetchUTxOs: async () => [refUtxo("00".repeat(28))] }, ref, H)).rejects.toThrow(/hash distinto/);
    await expect(fetchReference({ fetchUTxOs: async () => [] }, ref, H)).rejects.toThrow(/No se encontró/);
  });

  it("watches the change address and the script outputs only", () => {
    const o = (address: string) => ({ address }) as never;
    const w = addressesToWatch({ change: [o("addr_change")], outputs: [o("addr_change"), o("addr_stream"), o("addr_fee")] } as never, ["addr_stream", "addr_vesting"]);
    expect(w.sort()).toEqual(["addr_change", "addr_stream"]);
  });

  it("degrades gracefully without a blueprint", () => {
    const r = loadBlueprintScripts(null, PREPROD_DEPLOYMENT.streamScriptHash);
    expect(r.scripts).toBeNull();
    expect(r.check.ok).toBe(false);
    expect(loadBlueprintScripts({ validators: [] }, PREPROD_DEPLOYMENT.streamScriptHash).check.ok).toBe(false);
  });

  it.skipIf(!readBlueprint())("the built blueprint matches the preprod deployment", () => {
    const r = loadBlueprintScripts(readBlueprint(), PREPROD_DEPLOYMENT.streamScriptHash);
    expect(r.check).toEqual({ ok: true, streamHash: PREPROD_DEPLOYMENT.streamScriptHash });
  });
});
