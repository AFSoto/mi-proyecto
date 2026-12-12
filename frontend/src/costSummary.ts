import type { PlatformFeeBreakdown } from "mi-proyecto-off-chain";

import { DECIMALS, formatAsset, formatUnits } from "./format";

// What a creation costs, itemised for the review BEFORE signing. Every
// platform-fee number comes from the PlatformFeeBreakdown that the off-chain
// library returned together with the built transaction (createStreams /
// createTranches): the same object whose `outputValue` became the fee output.
// Nothing here recomputes the fee, so the screen cannot show a different fee
// from the one being signed.

export type UnitAmount = { unit: string; amount: bigint; text: string };

export type CostSummary = {
  /** null = this transaction has no platform-fee output. */
  platform: null | {
    address: string;
    bps: number;
    /** "0,25 %" */
    percentLabel: string;
    /** Percentage part for every locked asset (0 when it rounds down to nothing). */
    percent: UnitAmount[];
    fixed: UnitAmount;
    /** Lovelace added only to reach the ledger's min-ADA of the fee output. */
    minAdaTopUp: UnitAmount;
    /** What the platform receives, by asset: exactly the fee output (`outputValue`). */
    total: UnitAmount[];
  };
  /** Network fee of the built transaction (lovelace). */
  networkFee: UnitAmount;
  /** Min-ADA deposits carried by the contract outputs (lovelace, recoverable). */
  deposit: UnitAmount;
  /** Locked amount. */
  locked: UnitAmount;
  /** Everything that leaves the wallet: locked + deposits + platform fee + network fee. */
  walletTotal: UnitAmount[];
};

/** Unit of a vested asset: "lovelace" or policy id + asset name (lower case). */
export function unitOf(a: { policyId: string; assetName: string }): string {
  return a.policyId === "" ? "lovelace" : (a.policyId + a.assetName).toLowerCase();
}

/** "1,5 ADA", "2,5 tUSD" (6 decimals for ADA and tUSD; other tokens 0). */
export function formatUnitAmount(unit: string, q: bigint, tusdUnit?: string): string {
  if (unit === "lovelace") return `${formatUnits(q, DECIMALS)} ADA`;
  return formatAsset(q, { policyId: unit.slice(0, 56), assetName: unit.slice(56) }, { tusdUnit });
}

/** Basis points as a Spanish percentage: 25 -> "0,25 %", 10 -> "0,1 %", 100 -> "1 %". */
export function formatBps(bps: number): string {
  const int = Math.floor(bps / 100);
  const frac = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return `${int}${frac ? "," + frac : ""} %`;
}

/**
 * Min-ADA deposits of the contract outputs of a built transaction: the
 * lovelace at the contract addresses minus the ADA that is the locked amount.
 */
export function contractDeposit(
  outputs: readonly { address: string; value: { lovelace?: bigint } }[],
  contractAddresses: readonly string[],
  locked: { unit: string; amount: bigint },
): bigint {
  let lovelace = 0n;
  for (const o of outputs) if (contractAddresses.includes(o.address)) lovelace += o.value.lovelace ?? 0n;
  const d = lovelace - (locked.unit === "lovelace" ? locked.amount : 0n);
  return d > 0n ? d : 0n;
}

/** Order units: the locked one first, then ADA, then the rest. */
function ordered(units: Iterable<string>, first: string): string[] {
  const rank = (u: string) => (u === first ? 0 : u === "lovelace" ? 1 : 2);
  return [...new Set(units)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function buildCostSummary(input: {
  /** The breakdown returned by createStreams / createTranches with the built tx. */
  fee: PlatformFeeBreakdown | null;
  locked: { unit: string; amount: bigint };
  networkFee: bigint;
  deposit: bigint;
  tusdUnit?: string;
}): CostSummary {
  const { fee, locked, tusdUnit } = input;
  const ua = (unit: string, amount: bigint): UnitAmount => ({ unit, amount, text: formatUnitAmount(unit, amount, tusdUnit) });

  const wallet: Record<string, bigint> = {};
  const add = (u: string, q: bigint) => {
    wallet[u] = (wallet[u] ?? 0n) + q;
  };
  add(locked.unit, locked.amount);
  add("lovelace", input.deposit);
  add("lovelace", input.networkFee);

  let platform: CostSummary["platform"] = null;
  if (fee) {
    for (const [u, q] of Object.entries(fee.outputValue)) add(u, q);
    platform = {
      address: fee.address,
      bps: fee.bps,
      percentLabel: formatBps(fee.bps),
      percent: ordered(Object.keys(fee.totals), locked.unit).map((u) => ua(u, fee.percent[u] ?? 0n)),
      fixed: ua("lovelace", fee.fixedLovelace),
      minAdaTopUp: ua("lovelace", fee.minAdaTopUp),
      total: ordered(Object.keys(fee.outputValue), locked.unit).map((u) => ua(u, fee.outputValue[u]!)),
    };
  }

  return {
    platform,
    networkFee: ua("lovelace", input.networkFee),
    deposit: ua("lovelace", input.deposit),
    locked: ua(locked.unit, locked.amount),
    walletTotal: ordered(Object.keys(wallet), locked.unit)
      .filter((u) => wallet[u]! > 0n)
      .map((u) => ua(u, wallet[u]!)),
  };
}
