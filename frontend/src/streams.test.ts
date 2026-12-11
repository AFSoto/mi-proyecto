import { serializeData, type UTxO } from "@meshsdk/core";
import { beforeAll, describe, expect, it } from "vitest";
import {
  paymentCredentialOf,
  scriptsFromBlueprint,
  StreamflowContract,
  TUSD_NAME_HEX,
  vestingDatumToData,
  viewAt,
  type VestingDatum,
} from "mi-proyecto-off-chain";

import { myStreams, splitByRole, streamActions, STREAM_CLAIMED_LABEL, TRANCHE_MISSING_LABEL, WARNING_TEXT } from "./streams";
import { freshAddress, readBlueprint } from "./test/fixtures";

const blueprint = readBlueprint();
const T0 = Date.UTC(2026, 11, 11, 12);
const HOUR = 3_600_000;
const TUSD = "f37c8f3c491617dd17a44e33298b469c9f12b8d26c90a1a7a60ed175";
const TUSD_UNIT = TUSD + TUSD_NAME_HEX;
let company = "";
let worker = "";
let other = "";

beforeAll(async () => {
  [company, worker, other] = await Promise.all([freshAddress(), freshAddress(), freshAddress()]);
});

const datum = (o: Partial<VestingDatum> = {}): VestingDatum => ({
  beneficiary: paymentCredentialOf(worker),
  locker: paymentCredentialOf(company),
  vesting: [{ policyId: TUSD, assetName: TUSD_NAME_HEX, total: 1_000_000_000n }],
  startTime: T0,
  endTime: T0 + HOUR,
  recoveryTime: T0 + HOUR + 8 * 24 * HOUR,
  ...o,
});

let n = 0;
const utxo = (address: string, amount: [string, string][], d: VestingDatum | undefined): UTxO => ({
  input: { txHash: (++n).toString(16).padStart(64, "0"), outputIndex: 0 },
  output: {
    address,
    amount: amount.map(([unit, quantity]) => ({ unit, quantity })),
    plutusData: d ? serializeData(vestingDatumToData(d) as never) : undefined,
  },
});

describe.skipIf(!blueprint)("listing: only streams with exactly one valid seal", () => {
  it("drops fakes, double seals, wrong quantities and bad datums; splits by role", async () => {
    const scripts = scriptsFromBlueprint(blueprint!);
    const policy = scripts.stream.hash;
    const seal = (i: number) => policy + i.toString(16).padStart(64, "0");
    let utxos: UTxO[] = [];
    const provider = { fetchAddressUTxOs: async () => utxos } as never;
    const contract = new StreamflowContract({ provider, network: "preprod", wallet: { changeAddress: company, utxos: [] }, scripts, tusdUnit: TUSD_UNIT });
    const addr = contract.streamAddress;
    const tusd: [string, string] = [TUSD_UNIT, "1000000000"];
    const ada: [string, string] = ["lovelace", "2000000"];
    utxos = [
      utxo(addr, [ada, tusd, [seal(1), "1"]], datum()), // genuine
      utxo(addr, [ada, tusd], datum()), // no seal (fake)
      utxo(addr, [ada, tusd, [seal(2), "1"], [seal(3), "1"]], datum()), // two seals
      utxo(addr, [ada, tusd, [seal(4), "2"]], datum()), // quantity 2
      utxo(addr, [ada, tusd, [seal(5), "1"]], undefined), // no inline datum
      utxo(addr, [ada, tusd, [seal(6), "1"]], datum({ endTime: T0 - 1 })), // malformed schedule
      utxo(addr, [ada, tusd, [seal(7), "1"]], datum({ beneficiary: paymentCredentialOf(other) })), // genuine, not mine
    ];
    const mine = await myStreams(contract, [paymentCredentialOf(worker)]);
    expect(mine.asWorker.map((s) => s.sealName)).toEqual([seal(1).slice(56)]);
    expect(mine.asCompany).toEqual([]);
    const asCompany = await myStreams(contract, [paymentCredentialOf(company)]);
    expect(asCompany.asCompany).toHaveLength(2);
    // a lookalike "tUSD" is flagged in the view
    const fake = "ab".repeat(28) + TUSD_NAME_HEX;
    const v = viewAt(datum({ vesting: [{ policyId: "ab".repeat(28), assetName: TUSD_NAME_HEX, total: 5n }] }), [{ unit: fake, quantity: "5" }], T0, { tusdUnit: TUSD_UNIT });
    expect(v.warnings).toContain("lookalike-tusd");
  });
});

describe("roles and actions", () => {
  it("a stream where I am both appears twice", () => {
    const d = datum({ locker: paymentCredentialOf(worker) });
    const r = splitByRole([{ datum: d }], [paymentCredentialOf(worker)]);
    expect(r.asWorker).toHaveLength(1);
    expect(r.asCompany).toHaveLength(1);
  });

  it("enables buttons by time and role", () => {
    const d = datum();
    const amount = [{ unit: TUSD_UNIT, quantity: "1000000000" }];
    const before = streamActions(d, viewAt(d, amount, T0 - 1000), "worker", T0 - 1000);
    expect(before.claim.enabled).toBe(false);
    const mid = T0 + HOUR / 2;
    expect(streamActions(d, viewAt(d, amount, mid), "worker", mid).claim.enabled).toBe(true);
    expect(streamActions(d, viewAt(d, amount, mid), "company", mid).cancel.enabled).toBe(true);
    expect(streamActions(d, viewAt(d, amount, mid), "worker", mid).cancel.enabled).toBe(false);
    const nearEnd = T0 + HOUR - 30_000;
    expect(streamActions(d, viewAt(d, amount, nearEnd), "company", nearEnd).cancel.enabled).toBe(false);
    const late = d.recoveryTime + 1;
    expect(streamActions(d, viewAt(d, amount, late), "company", late).recover.enabled).toBe(true);
    expect(streamActions(d, viewAt(d, amount, mid), "company", mid).recover.enabled).toBe(false);
  });

  it("the live counter grows with time (same formula as the contract)", () => {
    const d = datum();
    const amount = [{ unit: TUSD_UNIT, quantity: "1000000000" }];
    const at = (t: number) => viewAt(d, amount, t).assets[0]!;
    expect(at(T0).vested).toBe(0n);
    expect(at(T0 + 1000).vested).toBe(277_777n); // 1 s of 1000 tUSD / hour, floor
    expect(at(T0 + 2000).vested).toBeGreaterThan(at(T0 + 1000).vested);
    expect(at(T0 + HOUR).vested).toBe(1_000_000_000n);
  });

  it("labels and warnings for the UI", () => {
    expect(TRANCHE_MISSING_LABEL).toMatch(/retirado o nunca depositado/);
    expect(STREAM_CLAIMED_LABEL).toBe("Retirado");
    expect(WARNING_TEXT["short-recovery"]).toMatch(/7 días/);
    expect(WARNING_TEXT["lookalike-tusd"]).toMatch(/NO es el tUSD/);
  });
});
