import {
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  MeshWallet,
  deserializeDatum,
  toMeshUtxo,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { parseVestingDatum } from "./datum.js";
import { asStream, asTranche, StreamflowContract, type StreamUtxo } from "./streamflow.js";
import { tusdPolicy } from "./tusd.js";

// Transaction construction, OFFLINE: protocol parameters and cost models are
// given, the payer is plain data, and Mesh's local evaluator really runs the
// `stream` and `linear_vesting` scripts from the bundled blueprint. So a
// build that succeeds here is accepted by the scripts, and one the scripts
// reject fails here. Needs the blueprint (skips otherwise).

const bundled = hasBundledBlueprint();
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1); // a fixed preprod time
const costModels = [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST];

async function address(): Promise<string> {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  return w.getChangeAddress();
}

/**
 * The local evaluator refused a script for a logic error (Aiken `fail` /
 * `expect`), not for a budget: local evaluation has no fixed budget, and the
 * message must not mention exhausting one.
 */
function isScriptError(e: unknown): boolean {
  const err = e as { code?: string; message?: string };
  return (
    err?.code === "EVALUATION_FAILED" &&
    /script evaluation failed/.test(err.message ?? "") &&
    /Error evaluated/.test(err.message ?? "") &&
    !/overspend|budget.*exceed|exceed.*budget/i.test(err.message ?? "")
  );
}

let company: string;
let worker: string;
let platform: string;
let tusdUnit: string;

const funds = (owner: string, tag: string, extra: { unit: string; quantity: string }[] = []): UTxO[] => [
  { input: { txHash: tag.repeat(64), outputIndex: 0 }, output: { address: owner, amount: [{ unit: "lovelace", quantity: "900000000" }, ...extra] } },
  { input: { txHash: tag.repeat(64), outputIndex: 1 }, output: { address: owner, amount: [{ unit: "lovelace", quantity: "10000000" }] } },
];

function contractFor(owner: string, utxos: UTxO[], fee = true): StreamflowContract {
  return new StreamflowContract({
    network: "preprod",
    wallet: { changeAddress: owner, utxos },
    params: DEFAULT_PROTOCOL_PARAMETERS,
    costModels,
    fee: fee ? { address: platform, bps: 25, fixedLovelace: 1_000_000n } : null,
  });
}

beforeAll(async () => {
  [company, worker, platform] = await Promise.all([address(), address(), address()]);
  tusdUnit = tusdPolicy(company).unit;
});

const schedule = (vesting: { policyId: string; assetName: string; total: bigint }[]) => ({
  beneficiary: worker,
  vesting,
  startTime: T0,
  endTime: T0 + 10 * HOUR,
  recoveryTime: T0 + 20 * HOUR,
});

/** Create one stream offline and return it as a listed stream. */
async function created(vesting: Parameters<typeof schedule>[0]): Promise<StreamUtxo> {
  const c = contractFor(company, funds(company, "a", [{ unit: tusdUnit, quantity: "5000000000" }]));
  const { built } = await c.createStreams([schedule(vesting)], { now: T0 });
  const out = built.outputs.find((o) => o.label === "stream:0")!;
  return asStream(toMeshUtxo(out), c.sealPolicy)!;
}

describe.runIf(bundled)("transaction construction (local script evaluation)", () => {
  it("creates ADA + tUSD streams with seals, inline datums and the fee", async () => {
    const c = contractFor(company, funds(company, "a", [{ unit: tusdUnit, quantity: "5000000000" }]));
    const inputs = [
      schedule([{ policyId: "", assetName: "", total: 100_000_000n }]),
      schedule([{ policyId: tusdUnit.slice(0, 56), assetName: tusdUnit.slice(56), total: 3_000_000_000n }]),
    ];
    const preview = await c.previewCreateFee(inputs);
    const { built, sealNames, seed, platformFee } = await c.createStreams(inputs, { now: T0 });
    expect(built.inputs.some((i) => i.txHash === seed.txHash && i.outputIndex === seed.outputIndex)).toBe(true);
    expect(built.prototype.body.mint).toBeDefined();
    const s0 = built.outputs.find((o) => o.label === "stream:0")!;
    const s1 = built.outputs.find((o) => o.label === "stream:1")!;
    expect(s0.address).toBe(c.streamAddress);
    expect(s0.value.lovelace).toBe(100_000_000n);
    expect(s0.value[c.sealPolicy + sealNames[0]]).toBe(1n);
    expect(s1.value[tusdUnit]).toBe(3_000_000_000n);
    expect(s1.value[c.sealPolicy + sealNames[1]]).toBe(1n);
    expect(parseVestingDatum(toMeshUtxo(s0).output.plutusData)?.endTime).toBe(T0 + 10 * HOUR);
    // ONE fee output: 25 bps of each summed total + 1 ada fixed, min-UTxO respected.
    const fees = built.outputs.filter((o) => o.label === "platformFee");
    expect(fees).toHaveLength(1);
    expect(fees[0]!.address).toBe(platform);
    expect(platformFee).toEqual(preview);
    expect(platformFee!.percent).toEqual({ lovelace: 250_000n, [tusdUnit]: 7_500_000n });
    const lovelace = 1_250_000n > platformFee!.minUtxo ? 1_250_000n : platformFee!.minUtxo;
    expect(platformFee!.outputValue).toEqual({ lovelace, [tusdUnit]: 7_500_000n });
    expect(fees[0]!.value).toEqual(platformFee!.outputValue);
    expect(platformFee!.minAdaTopUp).toBe(lovelace - 1_250_000n);
    expect(built.redeemers.length).toBe(1); // one CreateStreams mint
  });

  it("fee: needs the tUSD percent in the wallet too; no fee config = no fee output", async () => {
    const tusd = { policyId: tusdUnit.slice(0, 56), assetName: tusdUnit.slice(56) };
    // Exactly the stream total, nothing left for the 25 bps in tUSD.
    const exact = contractFor(company, funds(company, "a", [{ unit: tusdUnit, quantity: "1000000000" }]));
    await expect(exact.createStreams([schedule([{ ...tusd, total: 1_000_000_000n }])], { now: T0 })).rejects.toThrow(
      new RegExp(`${tusdUnit}: need 1002500000`),
    );
    const free = contractFor(company, funds(company, "a", [{ unit: tusdUnit, quantity: "1000000000" }]), false);
    const r = await free.createStreams([schedule([{ ...tusd, total: 1_000_000_000n }])], { now: T0 });
    expect(r.platformFee).toBeNull();
    expect(r.built.outputs.some((o) => o.label === "platformFee")).toBe(false);
    expect(await free.previewCreateFee([schedule([{ ...tusd, total: 1n }])])).toBeNull();
    // Tranches: same rule, the SDK refuses before building when the fee does not fit.
    await expect(exact.createTranches([schedule([{ ...tusd, total: 1_000_000_000n }])])).rejects.toThrow(
      new RegExp(`${tusdUnit}: need 1002500000`),
    );
  });

  it("refuses before building: bad schedule, too many streams, missing funds", async () => {
    const c = contractFor(company, funds(company, "a"));
    await expect(c.createStreams([{ ...schedule([{ policyId: "", assetName: "", total: 1n }]), endTime: T0 }])).rejects.toThrow(
      /startTime < endTime/,
    );
    await expect(c.createStreams(Array(16).fill(schedule([{ policyId: "", assetName: "", total: 5_000_000n }])))).rejects.toThrow(
      /At most 15/,
    );
    await expect(c.createStreams([schedule([{ policyId: "", assetName: "", total: 5_000_000_000n }])])).rejects.toThrow(
      /Insufficient funds/,
    );
    await expect(
      c.createStreams([schedule([{ policyId: c.sealPolicy, assetName: "00", total: 1n }])]),
    ).rejects.toThrow(/seal policy/);
  });

  it("partial claim keeps the seal and the datum in the continuation", async () => {
    const s = await created([{ policyId: "", assetName: "", total: 100_000_000n }]);
    const w = contractFor(worker, funds(worker, "b"));
    const now = T0 + 2.5 * HOUR;
    const preview = w.previewClaim(s, now);
    expect(preview.final).toBe(false);
    expect(preview.assets[0]!.available).toBe(25_000_000n);
    const built = await w.claim([s], { now });
    const cont = built.outputs.find((o) => o.label === "continuation:0")!;
    expect(cont.address).toBe(s.utxo.output.address);
    expect(cont.value[w.sealPolicy + s.sealName]).toBe(1n);
    expect(cont.value.lovelace).toBe(75_000_000n);
    expect(toMeshUtxo(cont).output.plutusData).toBe(s.utxo.output.plutusData);
    expect(built.prototype.body.mint).toBeUndefined();
  });

  it("final claim (from end_time) burns the seal, no continuation", async () => {
    const s = await created([{ policyId: "", assetName: "", total: 100_000_000n }]);
    const w = contractFor(worker, funds(worker, "b"));
    const built = await w.claim([s], { now: T0 + 11 * HOUR });
    expect(built.outputs.some((o) => o.label?.startsWith("continuation"))).toBe(false);
    expect(built.redeemers.length).toBe(2); // spend Claim + mint BurnSeals
  });

  it("claim without the beneficiary's signature is rejected by the script", async () => {
    const s = await created([{ policyId: "", assetName: "", total: 100_000_000n }]);
    const other = await address();
    const thief = contractFor(other, funds(other, "c"));
    await expect(thief.claim([s], { now: T0 + 2 * HOUR, unsafeSkipAuth: true })).rejects.toSatisfy(isScriptError);
    // Built normally, the worker's key is a required signer the thief lacks.
    const built = await thief.claim([s], { now: T0 + 2 * HOUR });
    expect(built.missing.length).toBeGreaterThan(0);
  });

  it("cancel early pays the worker (tagged, at the upper bound) and burns the seal", async () => {
    const s = await created([{ policyId: tusdUnit.slice(0, 56), assetName: tusdUnit.slice(56), total: 3_000_000_000n }]);
    const c = contractFor(company, funds(company, "d"));
    const now = T0 + 5 * HOUR;
    const preview = c.previewCancelEarly(s, now);
    const built = await c.cancelEarly([{ stream: s, beneficiaryAddress: worker }], { now });
    const payout = built.outputs.find((o) => o.label === "payout:0")!;
    expect(payout.address).toBe(worker);
    expect(payout.value[tusdUnit]).toBe(preview.owed[0]!.owed);
    // owed at u = now + 5 min (floored like the library).
    expect(preview.owed[0]!.owed).toBe((3_000_000_000n * BigInt(preview.upperBound - T0)) / BigInt(10 * HOUR));
    const tag = deserializeDatum(toMeshUtxo(payout).output.plutusData!);
    expect(tag.fields[0].bytes).toBe(s.utxo.input.txHash);
    expect(built.validity?.until).toBe(preview.upperBound);
  });

  it("cancel early that underpays the worker is rejected by the script", async () => {
    const s = await created([{ policyId: "", assetName: "", total: 100_000_000n }]);
    const c = contractFor(company, funds(company, "d"));
    await expect(
      c.cancelEarly([{ stream: s, beneficiaryAddress: worker }], { now: T0 + 5 * HOUR, payoutAdjust: (_u, owed) => owed - 1_000_000n }),
    ).rejects.toSatisfy(isScriptError);
  });

  it("cancel early refuses a payout address that is not the beneficiary, and after the end", async () => {
    const s = await created([{ policyId: "", assetName: "", total: 100_000_000n }]);
    const c = contractFor(company, funds(company, "d"));
    await expect(c.cancelEarly([{ stream: s, beneficiaryAddress: platform }], { now: T0 + HOUR })).rejects.toThrow(/not the beneficiary/);
    await expect(c.cancelEarly([{ stream: s, beneficiaryAddress: worker }], { now: T0 + 10 * HOUR })).rejects.toThrow(/Too close/);
    // Less than the minimum 60 s window left before end_time.
    await expect(c.cancelEarly([{ stream: s, beneficiaryAddress: worker }], { now: T0 + 10 * HOUR - 30_000 })).rejects.toThrow(/minimum 60000 ms/);
    await expect(c.cancelEarly([{ stream: s, beneficiaryAddress: worker }], { now: T0 + 10 * HOUR - 61_000 })).resolves.toBeDefined();
  });

  it("recover after recovery_time burns the seal", async () => {
    const s = await created([{ policyId: "", assetName: "", total: 100_000_000n }]);
    const c = contractFor(company, funds(company, "d"));
    await expect(c.recover([s], { now: T0 + 19 * HOUR })).rejects.toThrow(/recovery_time/);
    const built = await c.recover([s], { now: T0 + 21 * HOUR });
    expect(built.redeemers.length).toBe(2);
  });

  it("tranches: several linear_vesting UTxOs + fee in one tx, then claim", async () => {
    const c = contractFor(company, funds(company, "e"));
    const D = T0 + 6 * HOUR;
    const { built, platformFee } = await c.createTranches([
      { ...schedule([{ policyId: "", assetName: "", total: 10_000_000n }]), ...StreamflowContract.cliff(D) },
      { ...schedule([{ policyId: "", assetName: "", total: 20_000_000n }]), startTime: T0, endTime: T0 + 12 * HOUR },
    ]);
    const tranches = built.outputs.filter((o) => o.address === c.vestingAddress).map((o) => asTranche(toMeshUtxo(o))!);
    expect(tranches).toHaveLength(2);
    expect(tranches[0]!.datum.startTime).toBe(D - 1000);
    // One fee output over BOTH tranches: floor(30 ada * 25 / 10_000) + 1 ada fixed.
    const fees = built.outputs.filter((o) => o.label === "platformFee");
    expect(fees).toHaveLength(1);
    expect(platformFee!.percent).toEqual({ lovelace: 75_000n });
    expect(platformFee!.minAdaTopUp).toBe(0n);
    expect(fees[0]!.value).toEqual({ lovelace: 1_075_000n });
    const w = contractFor(worker, funds(worker, "f"));
    const claimed = await w.claimTranches(tranches, { now: D + HOUR });
    expect(claimed.redeemers.length).toBe(2);
    // The cliff is fully claimed; the linear tranche leaves a continuation
    // holding total - vested(lower) < total, and it must stay listed.
    const cont = claimed.outputs.filter((o) => o.address === c.vestingAddress);
    expect(cont).toHaveLength(1);
    const later = asTranche(toMeshUtxo(cont[0]!), D + 2 * HOUR);
    expect(later).toBeDefined();
    expect(later!.held.lovelace).toBeLessThan(20_000_000n);
    expect(later!.held.lovelace).toBe(20_000_000n - (20_000_000n * BigInt(D + HOUR - T0)) / BigInt(12 * HOUR));
  });
});
