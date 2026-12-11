import { vestedQuantity } from "@contracts-library/meshjs";

import { unitOf, type VestingDatum } from "./datum.js";

// Amounts, computed with the SAME formula as the contract. `vestedQuantity`
// is the ContractsLibrary's own off-chain mirror of `linear.vested_quantity`
// (floor division on bigint), so the rounding is identical on both sides.

export { vestedQuantity };

/** Per listed asset: what a UTxO holds and the derived amounts. */
export type AssetAmounts = {
  unit: string;
  policyId: string;
  assetName: string;
  /** Original total in the datum. */
  total: bigint;
  /** What the UTxO holds now of that asset. */
  held: bigint;
  /** vested(total, at). */
  vested: bigint;
  /** What must stay locked at `at`: total - vested. */
  unvested: bigint;
  /** Already withdrawn by earlier claims: total - held (>= 0). */
  claimed: bigint;
  /**
   * What the worker can take at `at`: max(0, held - unvested). For `Claim`
   * it is computed at the validity LOWER bound; for `CancelEarly` it is the
   * contract's `owed`, computed at the validity UPPER bound.
   */
  available: bigint;
};

/** Quantity of `unit` in a Mesh `amount` list. */
export function quantityOf(amount: readonly { unit: string; quantity: string }[], unit: string): bigint {
  let q = 0n;
  for (const a of amount) if (a.unit === unit) q += BigInt(a.quantity);
  return q;
}

/**
 * Amounts of every listed asset at time `at` (POSIX ms), for a UTxO holding
 * `amount`. Mirrors the contract:
 * - Claim:  the continuation keeps >= total - vested(lower bound);
 * - CancelEarly: owed = max(0, held - (total - vested(upper bound))).
 */
export function amountsAt(
  datum: VestingDatum,
  amount: readonly { unit: string; quantity: string }[],
  at: number,
): AssetAmounts[] {
  return datum.vesting.map((a) => {
    const unit = unitOf(a);
    const held = quantityOf(amount, unit);
    const vested = vestedQuantity(a.total, datum.startTime, datum.endTime, at);
    const unvested = a.total - vested;
    const available = held - unvested > 0n ? held - unvested : 0n;
    const claimed = a.total - held > 0n ? a.total - held : 0n;
    return { unit, policyId: a.policyId, assetName: a.assetName, total: a.total, held, vested, unvested, claimed, available };
  });
}

/** `owed` of the contract's CancelEarly for one asset (held, upper bound u). */
export function owedOnCancelEarly(datum: VestingDatum, total: bigint, held: bigint, u: number): bigint {
  const unvested = total - vestedQuantity(total, datum.startTime, datum.endTime, u);
  return held - unvested > 0n ? held - unvested : 0n;
}

/** Fraction of the schedule elapsed at `at`, 0..1 (for progress bars). */
export function progressAt(datum: VestingDatum, at: number): number {
  if (at <= datum.startTime) return 0;
  if (at >= datum.endTime) return 1;
  return (at - datum.startTime) / (datum.endTime - datum.startTime);
}
