import { serializeData, type UTxO } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { scriptsFromBlueprint, type Blueprint } from "./blueprint.js";
import {
  assertWellFormedDatum,
  outputReferenceToData,
  parseVestingDatum,
  vestingDatumToData,
  type VestingDatum,
} from "./datum.js";
import { assertPlatformFee, MAX_FEE_LOVELACE, parsePlatformFee, platformFeeParts } from "./fee.js";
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
  it("is disabled when no address is configured", () => {
    expect(parsePlatformFee("", "5000000", 0)).toBeNull();
    expect(platformFeeParts(null)).toEqual([]);
  });
  it("parses and validates", () => {
    expect(parsePlatformFee(BASE_ADDR, "2500000", 0)).toEqual({ address: BASE_ADDR, lovelace: 2_500_000n });
    expect(parsePlatformFee(BASE_ADDR, "", 0)?.lovelace).toBe(1_000_000n);
    expect(() => parsePlatformFee(BASE_ADDR, "abc", 0)).toThrow();
    expect(() => parsePlatformFee(BASE_ADDR, "500000", 0)).toThrow(/at least/);
    expect(parsePlatformFee(BASE_ADDR, MAX_FEE_LOVELACE.toString(), 0)?.lovelace).toBe(100_000_000n);
    expect(() => parsePlatformFee(BASE_ADDR, "100000001", 0)).toThrow(/at most/);
    expect(() => assertPlatformFee({ address: BASE_ADDR, lovelace: 2_000_000n }, 1)).toThrow(/network/);
    expect(platformFeeParts({ address: BASE_ADDR, lovelace: 2_000_000n })).toHaveLength(1);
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
  it("a local devnet (INDEXER_URL) wins over Blockfrost and preprod settings", () => {
    const r = loadEnv({
      process: {},
      root: { INDEXER_URL: "http://localhost:8080/api/v1/" },
      local: { CARDANO_NETWORK: "preprod", BLOCKFROST_PROJECT_ID: "preprodXYZ" },
    });
    expect(r.ok && r.env.provider?.kind).toBe("yaci");
  });
});
