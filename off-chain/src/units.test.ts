import { minCoin, output, serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { scriptsFromBlueprint, type Blueprint } from "./blueprint.js";
import {
  assertWellFormedDatum,
  outputReferenceToData,
  parseVestingDatum,
  vestingDatumToData,
  type VestingDatum,
} from "./datum.js";
import {
  assertPlatformFee,
  computePlatformFee,
  DEFAULT_COINS_PER_UTXO_SIZE,
  DEFAULT_FEE_BPS,
  describePlatformFee,
  MAX_FIXED_FEE_LOVELACE,
  parsePlatformFee,
  platformFeeParts,
  scheduleTotals,
  type PlatformFee,
} from "./fee.js";
import { amountsAt, owedOnCancelEarly, vestedQuantity } from "./math.js";
import { sealName, sealNames } from "./seal.js";
import { asStream, asTranche, assertClaimBatch, MAX_CLAIMS_PER_TX, viewAt } from "./streamflow.js";
import { assertTusdRecipients, parseMinutes, parsePositiveInt, parseUnit } from "./cliArgs.js";
import { isAllowedEndpoint, loadEnv } from "./node.js";
import { tusdPolicy, TUSD_NAME_HEX } from "./tusd.js";

// Pure unit tests: no chain, no wallet.

const KEY_A = "aa".repeat(28);
const KEY_B = "bb".repeat(28);
const POLICY_X = "cc".repeat(28);
const SEAL_POLICY = "f4".repeat(28);
// Valid preprod addresses (deterministic test vectors, no funds).
const BASE_ADDR =
  "addr_test1qzaglsqxe2vzdfk5uvyxxrl5vvkfmkrg0kmvlravg0m9gr6kq34gvsxpkjjvs9f23qn0ta3zve0y0dsnu2lxnfcml3nqza0z7z";

const datum = (over: Partial<VestingDatum> = {}): VestingDatum => ({
  beneficiary: { kind: "key", hash: KEY_A },
  locker: { kind: "key", hash: KEY_B },
  vesting: [{ policyId: "", assetName: "", total: 1_000_000n }],
  startTime: 1_000,
  endTime: 11_000,
  recoveryTime: 20_000,
  ...over,
});

const utxo = (amount: [string, bigint][], d?: VestingDatum, extra: Partial<UTxO["output"]> = {}): UTxO => ({
  input: { txHash: "11".repeat(32), outputIndex: 0 },
  output: {
    address: "addr_test1wr6fqv4szj",
    amount: amount.map(([unit, q]) => ({ unit, quantity: q.toString() })),
    plutusData: d ? serializeData(vestingDatumToData(d) as never) : undefined,
    ...extra,
  },
});

describe("seal name (byte for byte as on-chain seal.seal_name)", () => {
  // Expected values were checked with `aiken check` against the real
  // `streamflow/seal.seal_name` (a scratch test module, see the report);
  // the devnet e2e test also proves it, since the mint script accepts them.
  it("matches the on-chain vectors", () => {
    const seed = { txHash: "33".repeat(32), outputIndex: 7 };
    expect(sealName(seed, 0)).toBe("0791892de16b560611b9c20ef454a72a68cfb52d73ccb337adc1df830ed8d1b2");
    expect(sealName(seed, 1)).toBe("5add1ed682a68c8a7da0b5c609237cd07a364f33e413f0d30c912ad724af7600");
    expect(
      sealName({ txHash: "0001020304050607080900010203040506070809000102030405060708090a0b", outputIndex: 258 }, 300),
    ).toBe("b5a87ac13bdd3dec81af4711a6be2dab4a9a61c8d4c33a3ca9c3681abfb545ac");
    expect(sealName({ txHash: "ff".repeat(32), outputIndex: 65535 }, 65535)).toBe(
      "30a2584860ccf26a41d0e4da62618ba49b26c1d48016145edceb8a9fa059f673",
    );
  });
  it("is unique per index and rejects out-of-range inputs", () => {
    const names = sealNames({ txHash: "33".repeat(32), outputIndex: 7 }, 15);
    expect(new Set(names).size).toBe(15);
    expect(() => sealName({ txHash: "33".repeat(32), outputIndex: 65536 }, 0)).toThrow();
    expect(() => sealName({ txHash: "33".repeat(31), outputIndex: 0 }, 0)).toThrow();
    expect(() => sealName({ txHash: "33".repeat(32), outputIndex: 0 }, -1)).toThrow();
  });
});

describe("amounts (same formula and rounding as the contract)", () => {
  it("vested is floored and clamped", () => {
    expect(vestedQuantity(1_000n, 1_000, 11_000, 1_000)).toBe(0n);
    expect(vestedQuantity(1_000n, 1_000, 11_000, 6_000)).toBe(500n);
    expect(vestedQuantity(7n, 0, 3, 1)).toBe(2n); // 7/3 = 2.33 -> 2
    expect(vestedQuantity(1_000n, 1_000, 11_000, 99_000)).toBe(1_000n);
  });
  it("claim: available = held - (total - vested(lower))", () => {
    const d = datum();
    const [a] = amountsAt(d, [{ unit: "lovelace", quantity: "1000000" }], 3_500);
    expect(a!.vested).toBe(250_000n);
    expect(a!.unvested).toBe(750_000n);
    expect(a!.available).toBe(250_000n);
  });
  it("cancel early: owed respects earlier claims (spec example)", () => {
    const d = datum({ startTime: 0, endTime: 10_000 });
    // total 1,000,000, already claimed 200,000, half vested at u.
    expect(owedOnCancelEarly(d, 1_000_000n, 800_000n, 5_000)).toBe(300_000n);
    // before the start nothing is owed; after a full claim nothing either.
    expect(owedOnCancelEarly(d, 1_000_000n, 1_000_000n, 0)).toBe(0n);
    expect(owedOnCancelEarly(d, 1_000_000n, 0n, 5_000)).toBe(0n);
    // rounding down like the library: 3 * 1/3 ms ...
    const odd = datum({ startTime: 0, endTime: 3, vesting: [{ policyId: "", assetName: "", total: 10n }] });
    expect(owedOnCancelEarly(odd, 10n, 10n, 1)).toBe(3n); // floor(10/3)
  });
});

describe("datum validation (before building)", () => {
  it("accepts a well-formed datum", () => {
    expect(() => assertWellFormedDatum(datum(), { forbiddenPolicy: SEAL_POLICY })).not.toThrow();
  });
  it.each([
    ["start >= end", datum({ startTime: 11_000 })],
    ["end >= recovery", datum({ recoveryTime: 11_000 })],
    ["empty bundle", datum({ vesting: [] })],
    ["zero total", datum({ vesting: [{ policyId: "", assetName: "", total: 0n }] })],
    [
      "unsorted",
      datum({ vesting: [{ policyId: POLICY_X, assetName: "", total: 1n }, { policyId: "", assetName: "", total: 1n }] }),
    ],
    [
      "duplicate",
      datum({ vesting: [{ policyId: POLICY_X, assetName: "01", total: 1n }, { policyId: POLICY_X, assetName: "01", total: 1n }] }),
    ],
    ["seal policy listed", datum({ vesting: [{ policyId: SEAL_POLICY, assetName: "00", total: 1n }] })],
    ["bad policy id", datum({ vesting: [{ policyId: "abc", assetName: "", total: 1n }] })],
    ["bad credential", datum({ beneficiary: { kind: "key", hash: "00" } })],
  ])("rejects %s", (_name, d) => {
    expect(() => assertWellFormedDatum(d, { forbiddenPolicy: SEAL_POLICY })).toThrow();
  });
});

describe("datum codec", () => {
  it("round-trips through CBOR and rejects other shapes", () => {
    const d = datum({ locker: { kind: "script", hash: KEY_B } });
    const cbor = serializeData(vestingDatumToData(d) as never);
    expect(parseVestingDatum(cbor)).toEqual(d);
    expect(parseVestingDatum(serializeData(outputReferenceToData({ txHash: "00".repeat(32), outputIndex: 1 }) as never))).toBeUndefined();
    expect(parseVestingDatum(undefined)).toBeUndefined();
    expect(parseVestingDatum("zz")).toBeUndefined();
  });
});

describe("listing filters fake streams", () => {
  const seal = SEAL_POLICY + "01".repeat(32);
  const d = datum();
  it("accepts a sealed UTxO with a valid inline datum", () => {
    const s = asStream(utxo([["lovelace", 1_000_000n], [seal, 1n]], d), SEAL_POLICY);
    expect(s?.sealName).toBe("01".repeat(32));
  });
  it.each([
    ["no seal", utxo([["lovelace", 1_000_000n]], d)],
    ["two seals", utxo([["lovelace", 1_000_000n], [seal, 1n], [SEAL_POLICY + "02".repeat(32), 1n]], d)],
    ["seal quantity 2", utxo([["lovelace", 1_000_000n], [seal, 2n]], d)],
    ["look-alike seal of another policy", utxo([["lovelace", 1_000_000n], [POLICY_X + "01".repeat(32), 1n]], d)],
    ["datum hash only", utxo([["lovelace", 1_000_000n], [seal, 1n]], undefined, { dataHash: "00".repeat(32) })],
    ["malformed datum", utxo([["lovelace", 1_000_000n], [seal, 1n]], datum({ startTime: 50_000 }))],
  ])("ignores %s", (_n, u) => {
    expect(asStream(u, SEAL_POLICY)).toBeUndefined();
  });
  it("tranches: listed while held >= total - vested(now), also after a partial claim", () => {
    // d: 1,000,000 lovelace from 1,000 to 11,000 ms.
    expect(asTranche(utxo([["lovelace", 1_000_000n]], d), 0)?.held.lovelace).toBe(1_000_000n);
    expect(asTranche(utxo([["lovelace", 999_999n]], d), 0)).toBeUndefined(); // underfunded lock
    // Continuation of a claim at t = 6,000 holds total - vested(6,000) = 500,000.
    expect(asTranche(utxo([["lovelace", 500_000n]], d), 6_000)).toBeDefined();
    expect(asTranche(utxo([["lovelace", 500_000n]], d), 9_000)).toBeDefined(); // later: still listed
    expect(asTranche(utxo([["lovelace", 499_999n]], d), 6_000)).toBeUndefined();
    expect(asTranche(utxo([["lovelace", 1n]], d), 11_000)).toBeDefined(); // fully vested
  });
});

describe("batch limits", () => {
  it("rejects too many claims and more than 4 identical datums", () => {
    const one = { datum: datum() };
    expect(() => assertClaimBatch([one, one, one, one])).not.toThrow();
    expect(() => assertClaimBatch([one, one, one, one, one])).toThrow(/identical/);
    const many = Array.from({ length: MAX_CLAIMS_PER_TX + 1 }, (_, i) => ({ datum: datum({ endTime: 11_000 + i }) }));
    expect(() => assertClaimBatch(many)).toThrow(/At most/);
  });
});

describe("platform fee (off-chain only)", () => {
  const fee = (bps: number, fixedLovelace: bigint): PlatformFee => ({ address: BASE_ADDR, bps, fixedLovelace });
  const TUSD = POLICY_X + "74555344";
  // min-UTxO of the fee output with the default coinsPerUtxoSize (4310).
  const minAda = (value: Record<string, bigint>) =>
    minCoin(output({ address: BASE_ADDR, value: { ...value, lovelace: 100_000_000_000n } }), { coinsPerUtxoSize: DEFAULT_COINS_PER_UTXO_SIZE });

  it("is disabled when no address is configured", () => {
    expect(parsePlatformFee("", "25", "5000000", 0)).toBeNull();
    expect(parsePlatformFee(undefined, undefined, undefined, 0)).toBeNull();
    expect(computePlatformFee(null, { lovelace: 100_000_000n })).toBeNull();
    expect(platformFeeParts(null)).toEqual([]);
  });

  it("parses with defaults (25 bps, 0 lovelace) and validates strictly", () => {
    expect(parsePlatformFee(BASE_ADDR, "", "", 0)).toEqual({ address: BASE_ADDR, bps: DEFAULT_FEE_BPS, fixedLovelace: 0n });
    expect(DEFAULT_FEE_BPS).toBe(25);
    expect(parsePlatformFee(BASE_ADDR, " 100 ", "5000000", 0)).toEqual({ address: BASE_ADDR, bps: 100, fixedLovelace: 5_000_000n });
    expect(parsePlatformFee(BASE_ADDR, "0", "0", 0)).toEqual({ address: BASE_ADDR, bps: 0, fixedLovelace: 0n });
    // bounds
    expect(() => parsePlatformFee(BASE_ADDR, "101", "", 0)).toThrow(/PLATFORM_FEE_BPS/);
    expect(() => parsePlatformFee(BASE_ADDR, "99999999999999999999", "", 0)).toThrow(/PLATFORM_FEE_BPS/);
    expect(() => parsePlatformFee(BASE_ADDR, "", (MAX_FIXED_FEE_LOVELACE + 1n).toString(), 0)).toThrow(/PLATFORM_FEE_LOVELACE/);
    // not digits only
    for (const bad of ["-1", "abc", "2.5", "1e2", "0x10", "+5", "1 0", "25%"]) {
      expect(() => parsePlatformFee(BASE_ADDR, bad, "", 0), bad).toThrow(/PLATFORM_FEE_BPS/);
      expect(() => parsePlatformFee(BASE_ADDR, "", bad, 0), bad).toThrow(/PLATFORM_FEE_LOVELACE/);
    }
    // direct config objects are checked too
    expect(() => assertPlatformFee(fee(25, 0n), 1)).toThrow(/network/);
    expect(() => assertPlatformFee(fee(101, 0n), 0)).toThrow(/PLATFORM_FEE_BPS/);
    expect(() => assertPlatformFee(fee(2.5, 0n), 0)).toThrow(/PLATFORM_FEE_BPS/);
    expect(() => assertPlatformFee(fee(-1, 0n), 0)).toThrow(/PLATFORM_FEE_BPS/);
    expect(() => assertPlatformFee(fee(25, -1n), 0)).toThrow(/PLATFORM_FEE_LOVELACE/);
    expect(() => assertPlatformFee(fee(25, 5_000_001n), 0)).toThrow(/PLATFORM_FEE_LOVELACE/);
    expect(() => assertPlatformFee({ address: "addr_test1xyz", bps: 25, fixedLovelace: 0n }, 0)).toThrow();
    // a script address would lock the fee forever (no datum): refused
    const script = "addr_test1wr6fqv4szjf6xtarrrezklz0j9a4djcq4hxau4m2v2l23cgnlxyyg";
    expect(() => assertPlatformFee({ address: script, bps: 25, fixedLovelace: 0n }, 0)).toThrow(/key \(wallet\) address/);
  });

  it("no output when bps and fixed are both 0, or every percent rounds to 0 and fixed is 0", () => {
    expect(computePlatformFee(fee(0, 0n), { lovelace: 1_000_000_000n, [TUSD]: 5n })).toBeNull();
    expect(computePlatformFee(fee(25, 0n), { lovelace: 399n })).toBeNull();
    expect(computePlatformFee(fee(25, 0n), {})).toBeNull();
    expect(platformFeeParts(computePlatformFee(fee(0, 0n), { lovelace: 1n }))).toEqual([]);
  });

  it("bps 0: only the fixed part (raised to min-UTxO)", () => {
    const b = computePlatformFee(fee(0, 2_000_000n), { lovelace: 100_000_000n, [TUSD]: 3_000_000_000n })!;
    expect(b.percent).toEqual({});
    expect(b.outputValue).toEqual({ lovelace: 2_000_000n });
    expect(b.minAdaTopUp).toBe(0n);
    const small = computePlatformFee(fee(0, 1n), { lovelace: 100_000_000n })!;
    expect(small.minUtxo).toBe(minAda({}));
    expect(small.outputValue.lovelace).toBe(small.minUtxo);
    expect(small.minAdaTopUp).toBe(small.minUtxo - 1n);
  });

  it("fixed 0: only the percentage", () => {
    const b = computePlatformFee(fee(25, 0n), { lovelace: 1_000_000_000n })!;
    expect(b.percent).toEqual({ lovelace: 2_500_000n });
    expect(b.outputValue).toEqual({ lovelace: 2_500_000n });
    expect(b.totalCharged).toEqual(b.outputValue);
    expect(b.minAdaTopUp).toBe(0n);
  });

  it("rounds the percentage down (BigInt floor)", () => {
    const pct = (total: bigint, bps = 25) => computePlatformFee(fee(bps, 0n), { [TUSD]: total })?.percent[TUSD];
    expect(pct(1n)).toBeUndefined(); // 0.0025 -> 0, asset left out
    expect(pct(1n, 100)).toBeUndefined(); // 0.01 -> 0
    expect(pct(399n)).toBeUndefined(); // 0.9975 -> 0
    expect(pct(400n)).toBe(1n);
    expect(pct(799n)).toBe(1n);
    expect(pct(10_000n)).toBe(25n);
    expect(pct(10_000n, 1)).toBe(1n);
    expect(pct(10_000n, 100)).toBe(100n);
  });

  it("ADA stream: the percent adds to the fixed lovelace of the output", () => {
    const b = computePlatformFee(fee(25, 1_000_000n), { lovelace: 100_000_000n })!;
    expect(b.percent).toEqual({ lovelace: 250_000n });
    expect(b.outputValue).toEqual({ lovelace: 1_250_000n });
    expect(b.minAdaTopUp).toBe(0n);
    const parts = platformFeeParts(b);
    expect(parts).toHaveLength(1);
  });

  it("tUSD stream: the output carries tUSD and a larger min-ada, topped up visibly", () => {
    const b = computePlatformFee(fee(25, 0n), { [TUSD]: 1_000_000_000n })!;
    expect(b.percent).toEqual({ [TUSD]: 2_500_000n });
    expect(b.minUtxo).toBe(minAda({ [TUSD]: 2_500_000n }));
    expect(b.minUtxo).toBeGreaterThan(minAda({}));
    expect(b.outputValue).toEqual({ lovelace: b.minUtxo, [TUSD]: 2_500_000n });
    expect(b.minAdaTopUp).toBe(b.minUtxo);
    // a fixed part below min-UTxO is topped up only by the difference
    const f = computePlatformFee(fee(25, 500_000n), { [TUSD]: 1_000_000_000n })!;
    expect(f.outputValue.lovelace).toBe(f.minUtxo);
    expect(f.minAdaTopUp).toBe(f.minUtxo - 500_000n);
    // above min-UTxO: no top-up
    const g = computePlatformFee(fee(25, 5_000_000n), { [TUSD]: 1_000_000_000n })!;
    expect(g.outputValue.lovelace).toBe(5_000_000n);
    expect(g.minAdaTopUp).toBe(0n);
    // with real params, the result follows coinsPerUtxoSize
    const h = computePlatformFee(fee(25, 0n), { [TUSD]: 1_000_000_000n }, { coinsPerUtxoSize: 8620 })!;
    expect(h.minUtxo).toBe(b.minUtxo * 2n);
  });

  it("several streams / tranches are summed into ONE output", () => {
    const ada = (total: bigint) => ({ vesting: [{ policyId: "", assetName: "", total }] });
    const tusd = (total: bigint) => ({ vesting: [{ policyId: POLICY_X.toUpperCase(), assetName: "74555344", total }] });
    const totals = scheduleTotals([ada(60_000_000n), tusd(3_600_000_000n), ada(5_000_000n), tusd(399n)]);
    expect(totals).toEqual({ lovelace: 65_000_000n, [TUSD]: 3_600_000_399n });
    const b = computePlatformFee(fee(25, 1_000_000n), totals)!;
    // summed BEFORE rounding: floor(3_600_000_399 * 25 / 10_000) = 9_000_000
    expect(b.percent).toEqual({ lovelace: 162_500n, [TUSD]: 9_000_000n });
    expect(b.outputValue[TUSD]).toBe(9_000_000n);
    expect(b.outputValue.lovelace).toBe(1_162_500n > b.minUtxo ? 1_162_500n : b.minUtxo);
    // tranches: 10 + 20 ada at 25 bps + 0 fixed -> 75_000 lovelace, raised to min-UTxO
    const t = computePlatformFee(fee(25, 0n), scheduleTotals([ada(10_000_000n), ada(20_000_000n)]))!;
    expect(t.percent).toEqual({ lovelace: 75_000n });
    expect(t.outputValue.lovelace).toBe(t.minUtxo);
    expect(t.minAdaTopUp).toBe(t.minUtxo - 75_000n);
    // a Map works too
    expect(computePlatformFee(fee(25, 1_000_000n), new Map(Object.entries(totals)))).toEqual(b);
  });

  it("huge amounts stay exact (BigInt)", () => {
    const big = 2n ** 63n;
    const b = computePlatformFee(fee(100, 0n), { [TUSD]: big, lovelace: big })!;
    expect(b.percent[TUSD]).toBe(big / 100n);
    expect(b.percent.lovelace).toBe(92_233_720_368_547_758n);
    expect(b.outputValue.lovelace).toBe(big / 100n);
    expect(() => computePlatformFee(fee(25, 0n), { lovelace: -1n })).toThrow();
  });

  it("describes the breakdown in one line", () => {
    expect(describePlatformFee(null)).toBe("none");
    expect(describePlatformFee(computePlatformFee(fee(25, 1_000_000n), { lovelace: 100_000_000n }))).toMatch(/25 bps .*fixed 1000000 lovelace/);
  });
});

describe("tUSD policy", () => {
  it("is a one-signature native script of the issuer key", () => {
    const p = tusdPolicy(BASE_ADDR);
    expect(p.policyId).toMatch(/^[0-9a-f]{56}$/);
    expect(p.unit).toBe(p.policyId + TUSD_NAME_HEX);
    expect(p.script).toEqual({ type: "sig", keyHash: "ba8fc006ca9826a6d4e308630ff4632c9dd8687db6cf8fac43f6540f" });
  });
});

describe("blueprint binding", () => {
  it("fails clearly when a validator is missing", () => {
    const bp: Blueprint = { validators: [{ title: "x.y.spend", compiledCode: "00" }] };
    expect(() => scriptsFromBlueprint(bp)).toThrow(/not found/);
  });
});

describe("views for the web", () => {
  const TUSD = POLICY_X + "74555344";
  const d = datum({ vesting: [{ policyId: POLICY_X, assetName: "74555344", total: 100n }], recoveryTime: 11_000 + 8 * 86_400_000 });
  const amt = [{ unit: TUSD, quantity: "100" }];
  it("flags the configured tUSD and look-alikes", () => {
    const ok = viewAt(d, amt, 6_000, { tusdUnit: TUSD });
    expect(ok.assets[0]!.isConfiguredTusd).toBe(true);
    expect(ok.assets[0]!.policyId).toBe(POLICY_X);
    expect(ok.warnings).toEqual([]);
    const fake = viewAt(d, amt, 6_000, { tusdUnit: "dd".repeat(28) + "74555344" });
    expect(fake.assets[0]!.isConfiguredTusd).toBe(false);
    expect(fake.warnings).toContain("lookalike-tusd");
  });
  it("warns when recovery_time is less than 7 days after end_time", () => {
    expect(viewAt(datum(), [{ unit: "lovelace", quantity: "1000000" }], 6_000).warnings).toEqual(["short-recovery"]);
  });
});

describe("command-line arguments", () => {
  it("accepts only positive whole numbers written with digits", () => {
    expect(parsePositiveInt("amount", "1000000")).toBe(1_000_000n);
    for (const bad of ["0", "-5", "1e6", "1.5", "0x10", "", " ", "12abc", undefined]) {
      expect(() => parsePositiveInt("amount", bad)).toThrow();
    }
    expect(parseMinutes("90")).toBe(90);
    expect(() => parseMinutes("0")).toThrow();
    expect(() => parseMinutes("99999999")).toThrow(/too large/);
  });
  it("validates units", () => {
    expect(parseUnit("lovelace")).toEqual({ policyId: "", assetName: "" });
    expect(parseUnit(POLICY_X + "74555344")).toEqual({ policyId: POLICY_X, assetName: "74555344" });
    for (const bad of ["ada", POLICY_X.slice(2), POLICY_X + "7", POLICY_X + "zz", POLICY_X + "00".repeat(33), undefined]) {
      expect(() => parseUnit(bad)).toThrow();
    }
  });
  it("tUSD: test networks only, recipients on the configured network", () => {
    expect(() => assertTusdRecipients([BASE_ADDR], 0)).not.toThrow();
    expect(() => assertTusdRecipients([BASE_ADDR], 1)).toThrow(/mainnet/);
    expect(() => assertTusdRecipients(["addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x"], 0)).toThrow(/network/);
    expect(() => assertTusdRecipients(["not-an-address"], 0)).toThrow();
  });
});

describe("configuration hardening", () => {
  it("only https or local http endpoints", () => {
    expect(isAllowedEndpoint("http://localhost:8080/api/v1/")).toBe(true);
    expect(isAllowedEndpoint("http://127.0.0.1:10000")).toBe(true);
    expect(isAllowedEndpoint("https://example.org/api")).toBe(true);
    expect(isAllowedEndpoint("http://evil.example:8080/")).toBe(false);
    expect(isAllowedEndpoint("file:///etc/passwd")).toBe(false);
    const r = loadEnv({ process: {}, root: { INDEXER_URL: "http://10.0.0.5:8080/" }, local: {} });
    expect(r.ok).toBe(false);
  });
  it("rejects a DEMETER_API_KEY that could alter the hostname", () => {
    expect(loadEnv({ process: {}, root: {}, local: { DEMETER_API_KEY: "abc.evil.com/x" } }).ok).toBe(false);
    const good = loadEnv({ process: {}, root: {}, local: { DEMETER_API_KEY: "abc123" } });
    expect(good.ok && good.env.provider?.kind).toBe("blockfrost-url");
  });
  it("selects the signing wallet by mnemonic key (two-wallet scripts)", () => {
    const local = { MNEMONIC: "a b c", WORKER_MNEMONIC: "d e f" };
    const company = loadEnv({ process: {}, root: {}, local });
    const worker = loadEnv({ process: {}, root: {}, local }, { mnemonicKey: "WORKER_MNEMONIC" });
    expect(company.ok && company.env.mnemonic).toEqual(["a", "b", "c"]);
    expect(worker.ok && worker.env.mnemonic).toEqual(["d", "e", "f"]);
    const absent = loadEnv({ process: {}, root: {}, local: { MNEMONIC: "a b c" } }, { mnemonicKey: "WORKER_MNEMONIC" });
    expect(absent.ok && absent.missing).toContain("WORKER_MNEMONIC");
    expect(loadEnv({ process: {}, root: {}, local }, { mnemonicKey: "x; rm" }).ok).toBe(false);
  });
  it("reads PLATFORM_FEE_ADDRESS / _BPS / _LOVELACE", () => {
    const r = loadEnv({ process: {}, root: {}, local: { PLATFORM_FEE_ADDRESS: BASE_ADDR, PLATFORM_FEE_BPS: "40", PLATFORM_FEE_LOVELACE: "1000000" } });
    expect(r.ok && r.env.fee).toEqual({ address: BASE_ADDR, bps: 40, fixedLovelace: 1_000_000n });
    const d = loadEnv({ process: {}, root: {}, local: { PLATFORM_FEE_ADDRESS: BASE_ADDR } });
    expect(d.ok && d.env.fee).toEqual({ address: BASE_ADDR, bps: 25, fixedLovelace: 0n });
    expect(loadEnv({ process: {}, root: {}, local: { PLATFORM_FEE_ADDRESS: "" } }).ok && true).toBe(true);
    expect(loadEnv({ process: {}, root: {}, local: { PLATFORM_FEE_ADDRESS: BASE_ADDR, PLATFORM_FEE_BPS: "101" } }).ok).toBe(false);
  });
  it("a local devnet (INDEXER_URL) wins over Blockfrost and preprod settings", () => {
    const r = loadEnv({
      process: {},
      root: { INDEXER_URL: "http://localhost:8080/api/v1/" },
      local: { CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: "preprodXYZ" },
    });
    expect(r.ok && r.env.provider?.kind).toBe("yaci");
  });
});
