import {
  MeshWallet,
  mint,
  output,
  spend,
  TxBuilder,
  YaciProvider,
  type NetworkInput,
  type UTxO,
} from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./blueprint.js";
import { createStreamsRedeemer, vestingDatumToData, type VestingDatum } from "./datum.js";
import { quantityOf } from "./math.js";
import { loadEnv, resolveNetwork } from "./node.js";
import { sealName } from "./seal.js";
import { paymentCredentialOf, StreamflowContract, type StreamUtxo } from "./streamflow.js";
import { mintTusdParts, tusdPolicy } from "./tusd.js";

// End-to-end against a real local devnet (Yaci DevKit), run by the devnet's
// `just test` (it exports INDEXER_URL / YACI_ADMIN_URL). Skips when no devnet
// or no blueprint, so a plain `just test` of off-chain stays green.
//
// Every wallet is generated here and funded by the devnet faucet: no seed
// phrase is stored anywhere. Times come from the CHAIN (latest block), and
// the tests wait for the chain clock to pass end/recovery times.
//
// Negative cases go to the NODE: they are built without local evaluation
// (fixed execution units), submitted, and must be refused.

const env = loadEnv();
const indexerUrl = env.ok ? (env.env.provider?.kind === "yaci" ? env.env.provider.url : "") : "";
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Streamflow on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint: build the on-chain component first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UNSAFE = { unsafeExUnits: { mem: 4_000_000, steps: 1_500_000_000 } };

let provider: YaciProvider;
let network: NetworkInput;

async function chainNow(): Promise<number> {
  const b = await provider.get("blocks/latest");
  return Number(b.time) * 1000;
}

async function waitChainPast(t: number): Promise<void> {
  for (let i = 0; i < 300; i++) {
    if ((await chainNow()) > t) return;
    await wait(1000);
  }
  throw new Error("the devnet clock did not advance");
}

async function confirmed(txHash: string): Promise<void> {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await provider.fetchUTxOs(txHash)).length > 0) return;
    } catch {
      // not indexed yet
    }
    await wait(1000);
  }
  throw new Error(`tx ${txHash} not confirmed in time`);
}

async function send(built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string }): Promise<string> {
  await built.sign();
  await built.submit();
  await confirmed(built.txHash);
  return built.txHash;
}

/** Submit and require the NODE to refuse it for a failed Plutus script (phase 2). */
async function expectScriptRejection(built: { sign(): Promise<unknown>; submit(): Promise<unknown> }): Promise<void> {
  await built.sign();
  const err = await built.submit().then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "the node accepted a transaction the scripts must reject").toBeTruthy();
  const cause = JSON.stringify((err as { cause?: unknown }).cause ?? String(err));
  expect(cause).toMatch(/PlutusFailure/);
  // A script error, not an exhausted budget: every negative case also has a
  // positive control submitted with the SAME fixed budget that is accepted.
  expect(cause).not.toMatch(/overspend|budget.*exceed|exceed.*budget/i);
}

async function wallet(adaFunds: string): Promise<{ w: MeshWallet; address: string }> {
  const w = new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
  });
  await w.init();
  const address = await w.getChangeAddress();
  await provider.addressTopup(address, "10");
  await provider.addressTopup(address, adaFunds);
  for (let i = 0; i < 60; i++) {
    if ((await provider.fetchAddressUTxOs(address)).length >= 2) break;
    await wait(1000);
  }
  return { w, address };
}

async function balance(address: string, unit: string): Promise<bigint> {
  const utxos = await provider.fetchAddressUTxOs(address);
  return utxos.reduce((s, u) => s + quantityOf(u.output.amount, unit), 0n);
}

(canRun ? describe : describe.skip)("Streamflow on a Yaci devnet", () => {
  let company: { w: MeshWallet; address: string };
  let worker: { w: MeshWallet; address: string };
  let attacker: { w: MeshWallet; address: string };
  let platform: string;
  let companyC: StreamflowContract;
  let workerC: StreamflowContract;
  let attackerC: StreamflowContract;
  let tusdUnit: string;
  let ref: UTxO;
  const seals: Record<"ada" | "tusd" | "recover", string> = { ada: "", tusd: "", recover: "" };
  const datums: Record<string, VestingDatum> = {};
  let t0 = 0;

  const make = (w: MeshWallet, fee = true) =>
    new StreamflowContract({
      provider,
      network,
      wallet: w,
      fee: fee ? { address: platform, bps: 25, fixedLovelace: 1_000_000n } : null,
      streamReference: ref,
    });
  const stream = async (seal: string): Promise<StreamUtxo> => {
    const s = await companyC.findStream(seal);
    if (!s) throw new Error(`stream ${seal} not listed`);
    return s;
  };

  beforeAll(async () => {
    provider = new YaciProvider(indexerUrl, adminUrl);
    network = await resolveNetwork({ network: "preprod", provider: { kind: "yaci", url: indexerUrl } }, provider);
    company = await wallet("20000");
    worker = await wallet("200");
    attacker = await wallet("200");
    platform = (await wallet("1")).address;

    // tUSD: the company is the issuer on this devnet.
    const policy = tusdPolicy(company.address);
    tusdUnit = policy.unit;
    const bootstrap = new StreamflowContract({ provider, network, wallet: company.w, fee: null });
    await send(await bootstrap.builder.build(mintTusdParts(policy, [{ address: company.address, amount: 10_000_000_000n }]), { payer: company.w }));
    expect(await balance(company.address, tusdUnit)).toBe(10_000_000_000n);

    // Reference script for `stream`, parked at an unspendable address.
    const deployed = await bootstrap.deployStreamReference();
    const idx = deployed.outputs.findIndex((o) => o.label === "reference");
    await send(deployed);
    ref = (await provider.fetchUTxOs(deployed.txHash, idx)).find((u) => u.input.outputIndex === idx)!;
    expect(ref.output.scriptHash ?? ref.output.scriptRef).toBeTruthy();

    companyC = make(company.w);
    workerC = make(worker.w);
    attackerC = make(attacker.w);
  }, 300_000);

  it("creates ADA and tUSD streams with seals and the platform fee (one tx)", async () => {
    t0 = await chainNow();
    const feeBefore = await balance(platform, "lovelace");
    const feeTusdBefore = await balance(platform, tusdUnit);
    const tusd = { policyId: tusdUnit.slice(0, 56), assetName: tusdUnit.slice(56) };
    const { built, sealNames, seed, datums: ds, platformFee } = await companyC.createStreams([
      // ada: 60 s stream, claimed partially then fully
      { beneficiary: worker.address, vesting: [{ policyId: "", assetName: "", total: 60_000_000n }], startTime: t0, endTime: t0 + 60_000, recoveryTime: t0 + 3_600_000 },
      // tUSD: 1 h stream, cancelled early
      { beneficiary: worker.address, vesting: [{ ...tusd, total: 3_600_000_000n }], startTime: t0, endTime: t0 + 3_600_000, recoveryTime: t0 + 7_200_000 },
      // ada: short stream recovered by the company after recovery_time
      { beneficiary: worker.address, vesting: [{ policyId: "", assetName: "", total: 5_000_000n }], startTime: t0, endTime: t0 + 20_000, recoveryTime: t0 + 40_000 },
    ]);
    expect(sealNames).toEqual([0, 1, 2].map((i) => sealName(seed, i)));
    await send(built);
    [seals.ada, seals.tusd, seals.recover] = sealNames as [string, string, string];
    ds.forEach((d, i) => (datums[sealNames[i]!] = d));

    const listed = await companyC.listStreams({ locker: paymentCredentialOf(company.address) });
    expect(listed.map((s) => s.sealName).sort()).toEqual([...sealNames].sort());
    expect(quantityOf((await stream(seals.tusd)).utxo.output.amount, tusdUnit)).toBe(3_600_000_000n);
    // ONE fee output, 25 bps of the summed totals + 1 ada fixed:
    // ada 65 -> 162_500 lovelace; tUSD 3_600 -> 9_000_000 units.
    expect(platformFee!.percent).toEqual({ lovelace: 162_500n, [tusdUnit]: 9_000_000n });
    const lovelace = 1_162_500n > platformFee!.minUtxo ? 1_162_500n : platformFee!.minUtxo;
    expect(platformFee!.outputValue).toEqual({ lovelace, [tusdUnit]: 9_000_000n });
    expect(platformFee!.minAdaTopUp).toBe(lovelace - 1_162_500n);
    expect((await balance(platform, "lovelace")) - feeBefore).toBe(lovelace);
    expect((await balance(platform, tusdUnit)) - feeTusdBefore).toBe(9_000_000n);
  }, 180_000);

  it("ignores a fake stream without a seal at the stream address", async () => {
    const fake = datums[seals.ada]!;
    await send(
      await companyC.builder.build(
        [output({ address: companyC.streamAddress, value: { lovelace: 5_000_000n }, datum: { type: "inline", data: vestingDatumToData(fake) } })],
        { payer: company.w },
      ),
    );
    // The fake has the company as locker and a valid datum, yet it is not listed.
    const listed = await companyC.listStreams({ locker: paymentCredentialOf(company.address) });
    expect(listed.map((s) => s.sealName).sort()).toEqual(Object.values(seals).sort());
    const unsealed = await companyC.listUnsealed();
    expect(unsealed.some((u) => u.datum && u.datum.locker.hash === paymentCredentialOf(company.address).hash)).toBe(true);
  }, 120_000);

  it("node rejects creating a stream without the full amount (same budget as an accepted one)", async () => {
    const raw = new TxBuilder({ network, provider, evaluator: null });
    const rawCreate = async (locked: bigint) => {
      const payer = await companyC.builder.readPayer(company.w);
      // Any wallet UTxO can be the seed; prefer a pure-ada one.
      const seedUtxo = payer.utxos.find((u) => Object.keys(u.value).length === 1) ?? payer.utxos[0]!;
      const seed = { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex };
      const name = sealName(seed, 0);
      // Locker = the attacker, so the company's own listings are not affected.
      const d = { ...datums[seals.ada]!, locker: paymentCredentialOf(attacker.address), vesting: [{ policyId: "", assetName: "", total: 50_000_000n }] };
      return raw.build(
        [
          spend.pubKey({ utxo: seedUtxo }),
          mint.plutus({ script: { reference: ref }, policyId: companyC.sealPolicy, redeemer: { data: createStreamsRedeemer(seed), exUnits: UNSAFE.unsafeExUnits }, assets: { [name]: 1n } }),
          output({ address: companyC.streamAddress, value: { lovelace: locked, [companyC.sealPolicy + name]: 1n }, datum: { type: "inline", data: vestingDatumToData(d) } }),
        ],
        { payer: company.w },
      );
    };
    // Positive control: fully funded, same fixed budget -> accepted.
    await send(await rawCreate(50_000_000n));
    // Datum says 50 ada, only 10 ada locked -> the node refuses it.
    await expectScriptRejection(await rawCreate(10_000_000n));
  }, 120_000);

  it("tranches: creates a cliff and a linear tranche in one tx (with fee)", async () => {
    const now = await chainNow();
    const feeBefore = await balance(platform, "lovelace");
    const { built, platformFee } = await companyC.createTranches([
      { beneficiary: worker.address, vesting: [{ policyId: "", assetName: "", total: 10_000_000n }], ...StreamflowContract.cliff(now + 15_000), recoveryTime: now + 3_600_000 },
      { beneficiary: worker.address, vesting: [{ policyId: "", assetName: "", total: 20_000_000n }], startTime: now, endTime: now + 90_000, recoveryTime: now + 3_600_000 },
    ]);
    await send(built);
    const mine = await workerC.listTranches({ beneficiary: paymentCredentialOf(worker.address) });
    expect(mine).toHaveLength(2);
    // floor(30 ada * 25 / 10_000) = 75_000 + 1 ada fixed, above min-UTxO.
    expect(platformFee!.outputValue).toEqual({ lovelace: 1_075_000n });
    expect((await balance(platform, "lovelace")) - feeBefore).toBe(1_075_000n);
  }, 120_000);

  it("node rejects a claim without the worker's signature", async () => {
    await waitChainPast(t0 + 10_000);
    const s = await stream(seals.ada);
    const built = await attackerC.claim([s], { now: await chainNow(), unsafeSkipAuth: true, ...UNSAFE });
    await expectScriptRejection(built);
    expect((await stream(seals.ada)).utxo.input).toEqual(s.utxo.input);
  }, 120_000);

  it("worker claims part of the ADA stream (same fixed budget): continuation keeps the seal and datum", async () => {
    const s = await stream(seals.ada);
    const now = await chainNow();
    const preview = workerC.previewClaim(s, now);
    expect(preview.final).toBe(false);
    const before = await balance(worker.address, "lovelace");
    const tx = await send(await workerC.claim([s], { now, ...UNSAFE }));
    const after = await stream(seals.ada);
    expect(after.utxo.input.txHash).toBe(tx);
    expect(after.utxo.output.plutusData).toBe(s.utxo.output.plutusData);
    expect(quantityOf(after.utxo.output.amount, "lovelace")).toBe(preview.assets[0]!.unvested);
    expect((await balance(worker.address, "lovelace")) - before).toBeGreaterThan(0n);
  }, 120_000);

  it("node rejects a CancelEarly that underpays the worker", async () => {
    const s = await stream(seals.tusd);
    const built = await companyC.cancelEarly([{ stream: s, beneficiaryAddress: worker.address }], {
      now: await chainNow(),
      payoutAdjust: (unit, owed) => (unit === tusdUnit ? owed - 1n : owed),
      ...UNSAFE,
    });
    await expectScriptRejection(built);
    expect(await companyC.findStream(seals.tusd)).toBeDefined();
  }, 120_000);

  it("CancelEarly (same fixed budget) pays the worker what was earned (upper bound) and burns the seal", async () => {
    const s = await stream(seals.tusd);
    const now = await chainNow();
    const preview = companyC.previewCancelEarly(s, now);
    const owed = preview.owed[0]!.owed;
    expect(owed).toBeGreaterThan(0n);
    const workerBefore = await balance(worker.address, tusdUnit);
    const companyBefore = await balance(company.address, tusdUnit);
    await send(await companyC.cancelEarly([{ stream: s, beneficiaryAddress: worker.address }], { now, ...UNSAFE }));
    expect((await balance(worker.address, tusdUnit)) - workerBefore).toBe(owed);
    expect((await balance(company.address, tusdUnit)) - companyBefore).toBe(3_600_000_000n - owed);
    expect(await companyC.findStream(seals.tusd)).toBeUndefined();
    expect(await balance(companyC.streamAddress, companyC.sealPolicy + seals.tusd)).toBe(0n);
  }, 120_000);

  it("tranches: after the cliff, claims the cliff and part of the linear one, which stays listed", async () => {
    const mine = await workerC.listTranches({ beneficiary: paymentCredentialOf(worker.address) });
    const cliff = mine.find((t) => t.datum.endTime - t.datum.startTime === 1000)!;
    const linear = mine.find((t) => t !== cliff)!;
    await waitChainPast(cliff.datum.endTime);
    const now = await chainNow();
    expect(now).toBeLessThan(linear.datum.endTime);
    await send(await workerC.claimTranches(mine, { now }));
    const left = await workerC.listTranches({ beneficiary: paymentCredentialOf(worker.address) });
    expect(left).toHaveLength(1);
    expect(left[0]!.datum).toEqual(linear.datum);
    expect(left[0]!.held.lovelace).toBeLessThan(20_000_000n);
    expect(left[0]!.held.lovelace).toBeGreaterThan(0n);
  }, 180_000);

  it("tranches: claims the rest of the linear tranche after its end", async () => {
    const [linear] = await workerC.listTranches({ beneficiary: paymentCredentialOf(worker.address) });
    await waitChainPast(linear!.datum.endTime);
    const before = await balance(worker.address, "lovelace");
    await send(await workerC.claimTranches([linear!], { now: await chainNow() }));
    expect(await workerC.listTranches({ beneficiary: paymentCredentialOf(worker.address) })).toHaveLength(0);
    expect((await balance(worker.address, "lovelace")) - before).toBeGreaterThan(0n);
  }, 180_000);

  it("company recovers a stream after recovery_time, burning the seal", async () => {
    await waitChainPast(datums[seals.recover]!.recoveryTime + 2_000);
    const s = await stream(seals.recover);
    await send(await companyC.recover([s], { now: await chainNow() }));
    expect(await companyC.findStream(seals.recover)).toBeUndefined();
  }, 180_000);

  it("worker claims the rest after end_time: the seal is burned", async () => {
    await waitChainPast(datums[seals.ada]!.endTime + 2_000);
    const s = await stream(seals.ada);
    const now = await chainNow();
    expect(workerC.previewClaim(s, now).final).toBe(true);
    await send(await workerC.claim([s], { now }));
    expect(await companyC.findStream(seals.ada)).toBeUndefined();
    expect(await companyC.listStreams({ locker: paymentCredentialOf(company.address) })).toHaveLength(0);
  }, 180_000);
});
