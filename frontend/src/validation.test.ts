import { beforeAll, describe, expect, it } from "vitest";
import { paymentCredentialOf, TUSD_NAME_HEX } from "mi-proyecto-off-chain";

import { DEFAULT_FORM, beneficiaryError, validateCreate, type CreateForm } from "./validation";
import { enterpriseOf, freshAddress } from "./test/fixtures";

const NOW = Date.UTC(2026, 11, 11, 15, 0, 0);
const TUSD = "f37c8f3c491617dd17a44e33298b469c9f12b8d26c90a1a7a60ed175";
const opts = { now: NOW, tusdPolicyId: TUSD, tusdAssetName: TUSD_NAME_HEX };
const SCRIPT_ADDR = "addr_test1wr6fqv4szjf6xtarrrezklz0j9a4djcq4hxau4m2v2l23cgnlxyyg";
let worker = "";

beforeAll(async () => {
  worker = await freshAddress();
});

const form = (o: Partial<CreateForm>): CreateForm => ({ ...DEFAULT_FORM, beneficiary: worker, amount: "1000", ...o });

describe("beneficiary", () => {
  it("accepts a preprod base key address", () => {
    expect(beneficiaryError(worker)).toBeNull();
  });
  it("rejects empty, mainnet, garbage, script and enterprise addresses", () => {
    expect(beneficiaryError("")).toMatch(/Escribe/);
    expect(beneficiaryError("addr1qxyz")).toMatch(/mainnet/);
    expect(beneficiaryError("<script>alert(1)</script>")).toMatch(/addr_test1/);
    expect(beneficiaryError(worker.slice(0, -3) + "qqq")).toMatch(/no se pudo leer/);
    expect(beneficiaryError(SCRIPT_ADDR)).toMatch(/contrato/);
    expect(beneficiaryError(enterpriseOf(worker))).toMatch(/completa/);
  });
});

describe("validateCreate: stream", () => {
  it("builds one schedule starting at `now` with a 7-day recovery", () => {
    const r = validateCreate(form({ durationValue: "60", durationUnit: "min" }), opts);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [i] = r.value.inputs;
    expect(r.value.inputs).toHaveLength(1);
    expect(i!.startTime).toBe(NOW);
    expect(i!.endTime).toBe(NOW + 3_600_000);
    expect(i!.recoveryTime).toBe(NOW + 3_600_000 + 7 * 86_400_000);
    expect(i!.vesting).toEqual([{ policyId: TUSD, assetName: TUSD_NAME_HEX, total: 1_000_000_000n }]);
    expect(paymentCredentialOf(i!.beneficiary as string).kind).toBe("key");
    expect(r.value.warnings).toEqual([]);
  });

  it("uses ada with an empty policy", () => {
    const r = validateCreate(form({ asset: "ada", amount: "5" }), opts);
    expect(r.ok && r.value.asset).toEqual({ policyId: "", assetName: "", total: 5_000_000n });
  });

  it("reports every invalid field in Spanish", () => {
    const r = validateCreate(
      form({ beneficiary: "x", amount: "0", durationValue: "abc", recoveryDays: "0", startMode: "at", startAt: "" }),
      opts,
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.keys(r.errors).sort()).toEqual(["amount", "beneficiary", "durationValue", "recoveryDays", "startAt"]);
  });

  it("enforces minimums: 2 ada, 5 minutes, no past start", () => {
    expect(validateCreate(form({ asset: "ada", amount: "1.5" }), opts).ok).toBe(false);
    expect(validateCreate(form({ durationValue: "4" }), opts).ok).toBe(false);
    const past = new Date(NOW - 3_600_000);
    const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    expect(validateCreate(form({ startMode: "at", startAt: local(past) }), opts).ok).toBe(false);
    const future = new Date(NOW + 86_400_000);
    const r = validateCreate(form({ startMode: "at", startAt: local(future) }), opts);
    expect(r.ok && r.value.startTime).toBe(Math.floor(future.getTime() / 60_000) * 60_000);
  });

  it("warns (does not block) on a recovery under 7 days", () => {
    const r = validateCreate(form({ recoveryDays: "2" }), opts);
    expect(r.ok && r.value.warnings[0]).toMatch(/7 días/);
  });
});

describe("validateCreate: tranches", () => {
  it("creates N cliff tranches, one per interval", () => {
    const r = validateCreate(form({ kind: "tranches", trancheCount: "3", durationValue: "30", durationUnit: "d", amount: "100" }), opts);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const D = 30 * 86_400_000;
    expect(r.value.inputs.map((i) => i.endTime)).toEqual([NOW + D, NOW + 2 * D, NOW + 3 * D]);
    expect(r.value.inputs.every((i) => i.endTime - i.startTime === 1000)).toBe(true);
    expect(r.value.totalAmount).toBe(300_000_000n);
  });
  it("limits the count per transaction", () => {
    expect(validateCreate(form({ kind: "tranches", trancheCount: "21" }), opts).ok).toBe(false);
    expect(validateCreate(form({ kind: "tranches", trancheCount: "0" }), opts).ok).toBe(false);
  });
});
