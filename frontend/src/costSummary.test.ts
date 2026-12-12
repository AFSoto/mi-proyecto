import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { computePlatformFee, type PlatformFee } from "mi-proyecto-off-chain";

import { buildCostSummary, contractDeposit, formatBps, unitOf } from "./costSummary";
import { PREPROD_DEPLOYMENT } from "./deployment";
import { CostRows } from "./ui/CostSummary";

const TUSD = PREPROD_DEPLOYMENT.tusdPolicyId + "74555344";
const FEE: PlatformFee = { address: PREPROD_DEPLOYMENT.platformFeeAddress, bps: 25, fixedLovelace: 0n };
const ADA = (n: number) => BigInt(Math.round(n * 1_000_000));
const html = (s: ReturnType<typeof buildCostSummary>) => renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement(CostRows, { summary: s }))));

describe("formatBps", () => {
  it("prints basis points as a Spanish percentage", () => {
    expect(formatBps(25)).toBe("0,25 %");
    expect(formatBps(10)).toBe("0,1 %");
    expect(formatBps(100)).toBe("1 %");
    expect(formatBps(0)).toBe("0 %");
    expect(formatBps(5)).toBe("0,05 %");
  });
});

describe("buildCostSummary", () => {
  it("tUSD stream of 1.000 tUSD: 2,5 tUSD + min-ADA top-up", () => {
    const locked = { unit: TUSD, amount: 1_000_000_000n };
    const fee = computePlatformFee(FEE, { [TUSD]: locked.amount })!;
    expect(fee.percent).toEqual({ [TUSD]: 2_500_000n });
    // no ada was charged by the percentage, so all the ada is the min-ADA top-up
    expect(fee.minAdaTopUp).toBe(fee.minUtxo);
    expect(fee.outputValue).toEqual({ lovelace: fee.minUtxo, [TUSD]: 2_500_000n });

    const s = buildCostSummary({ fee, locked, networkFee: ADA(0.4), deposit: ADA(1.5), tusdUnit: TUSD });
    expect(s.platform!.percentLabel).toBe("0,25 %");
    expect(s.platform!.percent.map((x) => x.text)).toEqual(["2,5 tUSD"]);
    expect(s.platform!.fixed.text).toBe("0 ADA");
    // the total shown IS the fee output, unit by unit
    expect(Object.fromEntries(s.platform!.total.map((x) => [x.unit, x.amount]))).toEqual(fee.outputValue);
    expect(s.platform!.total[0]!.text).toBe("2,5 tUSD");
    // wallet: locked + fee tokens; ada = deposit + network + fee output ada
    expect(s.walletTotal.map((x) => [x.unit, x.amount])).toEqual([
      [TUSD, 1_002_500_000n],
      ["lovelace", ADA(1.9) + fee.outputValue.lovelace!],
    ]);

    const h = html(s);
    expect(h).toContain("Comisión de plataforma");
    expect(h).toContain("0,25 %");
    expect(h).toContain("2,5 tUSD");
    expect(h).toContain("Relleno min-ADA");
    expect(h).toContain("mínimo de ADA en cada salida");
    expect(h).toContain("TOTAL que sale de tu billetera");
    expect(h).toContain("1.002,5 tUSD + ");
  });

  it("ADA stream of 10 ADA: 0,025 ADA, raised to min-ADA by the top-up", () => {
    const locked = { unit: "lovelace", amount: ADA(10) };
    const fee = computePlatformFee(FEE, { lovelace: locked.amount })!;
    expect(fee.percent).toEqual({ lovelace: 25_000n });
    expect(fee.minAdaTopUp).toBe(fee.minUtxo - 25_000n);
    expect(fee.minUtxo > ADA(0.8) && fee.minUtxo < ADA(1.3)).toBe(true);

    const s = buildCostSummary({ fee, locked, networkFee: ADA(0.3), deposit: ADA(1.2), tusdUnit: TUSD });
    expect(s.platform!.percent.map((x) => x.text)).toEqual(["0,025 ADA"]);
    expect(s.platform!.minAdaTopUp.amount).toBe(fee.minAdaTopUp);
    expect(s.platform!.total).toHaveLength(1);
    expect(s.platform!.total[0]!.amount).toBe(fee.outputValue.lovelace);
    expect(s.walletTotal).toHaveLength(1);
    expect(s.walletTotal[0]!.amount).toBe(ADA(10) + ADA(1.5) + fee.outputValue.lovelace!);
  });

  it("no top-up when percentage + fixed already exceed min-ADA", () => {
    const fee = computePlatformFee({ ...FEE, bps: 100, fixedLovelace: 5_000_000n }, { lovelace: ADA(1000) })!;
    expect(fee.minAdaTopUp).toBe(0n);
    const s = buildCostSummary({ fee, locked: { unit: "lovelace", amount: ADA(1000) }, networkFee: 0n, deposit: 0n });
    expect(s.platform!.fixed.text).toBe("5 ADA");
    expect(s.platform!.minAdaTopUp.text).toBe("0 ADA");
    expect(s.platform!.total[0]!.text).toBe("15 ADA");
    expect(s.walletTotal[0]!.text).toBe("1.015 ADA");
  });

  it("without a fee it says so and charges nothing", () => {
    const locked = { unit: TUSD, amount: 1_000_000_000n };
    expect(computePlatformFee(null, { [TUSD]: locked.amount })).toBe(null);
    const s = buildCostSummary({ fee: null, locked, networkFee: ADA(0.4), deposit: ADA(1.5), tusdUnit: TUSD });
    expect(s.platform).toBe(null);
    expect(s.walletTotal.map((x) => x.text)).toEqual(["1.000 tUSD", "1,9 ADA"]);
    const h = html(s);
    expect(h).toContain("Sin comisión de plataforma");
    expect(h).not.toContain("Relleno min-ADA");
  });

  it("a percentage that rounds to 0 is shown as 0 (only min-ADA + fixed paid)", () => {
    const fee = computePlatformFee({ ...FEE, fixedLovelace: 1_000_000n }, { [TUSD]: 100n })!;
    const s = buildCostSummary({ fee, locked: { unit: TUSD, amount: 100n }, networkFee: 0n, deposit: 0n, tusdUnit: TUSD });
    expect(s.platform!.percent.map((x) => x.text)).toEqual(["0 tUSD"]);
    expect(s.platform!.total.map((x) => x.unit)).toEqual(["lovelace"]);
  });
});

describe("contractDeposit / unitOf", () => {
  it("is the ada at the contract addresses minus the locked ada", () => {
    const outs = [
      { address: "script", value: { lovelace: ADA(11.5) } },
      { address: "fee", value: { lovelace: ADA(1) } },
      { address: "change", value: { lovelace: ADA(50) } },
    ];
    expect(contractDeposit(outs, ["script"], { unit: "lovelace", amount: ADA(10) })).toBe(ADA(1.5));
    expect(contractDeposit(outs, ["script"], { unit: TUSD, amount: 5n })).toBe(ADA(11.5));
    expect(contractDeposit(outs, ["nope"], { unit: "lovelace", amount: ADA(10) })).toBe(0n);
  });
  it("units match the off-chain totals keys", () => {
    expect(unitOf({ policyId: "", assetName: "" })).toBe("lovelace");
    expect(unitOf({ policyId: PREPROD_DEPLOYMENT.tusdPolicyId.toUpperCase(), assetName: "74555344" })).toBe(TUSD);
  });
});
