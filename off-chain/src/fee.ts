import { deserializeAddress, minCoin, output, type PartEntry, type Protocol } from "@meshsdk/core";

import type { VestedAsset } from "./datum.js";

// Platform fee. Purely OFF-CHAIN: neither `stream` nor `linear_vesting`
// requires it (the contracts cannot know about the platform), so a user who
// builds their own transaction can skip it. It is ONE ordinary extra output
// that this SDK adds to every creation transaction (streams and tranches),
// paid by the creator's wallet. See spec/stream.md "Platform fee".
//
//   percent[unit]  = floor(total[unit] * bps / 10_000)   (BigInt, no floats)
//   lovelace       = max(fixedLovelace + percent[lovelace], minUtxo(output))
//   minAdaTopUp    = lovelace - (fixedLovelace + percent[lovelace])
//
// `total[unit]` is the sum of the scheduled totals of every stream / tranche
// of the transaction (not the min-ada deposits). Assets whose percent rounds
// to 0 are left out of the output.

/** Where the fee goes, the percentage (basis points) and the fixed part. */
export type PlatformFee = {
  address: string;
  /** Basis points of every scheduled total: integer 0..100 (100 = 1 %). */
  bps: number;
  /** Fixed part in lovelace, 0..5_000_000. */
  fixedLovelace: bigint;
};

/** The fee of one creation transaction, itemised (shown before signing). */
export type PlatformFeeBreakdown = {
  /** Receiving address. */
  address: string;
  bps: number;
  /** Sum of the scheduled totals of the transaction, by unit ("lovelace" or policy id + asset name). */
  totals: Record<string, bigint>;
  /** Percentage part by unit; only units where it is > 0. */
  percent: Record<string, bigint>;
  /** Fixed part (lovelace). */
  fixedLovelace: bigint;
  /** Min-UTxO of the fee output (lovelace), for its address and assets. */
  minUtxo: bigint;
  /**
   * Extra lovelace added only so that the output meets min-UTxO:
   * max(0, minUtxo - fixedLovelace - percent.lovelace).
   */
  minAdaTopUp: bigint;
  /** Exact value of the fee output (what the platform receives), by unit. */
  outputValue: Record<string, bigint>;
  /**
   * What leaves the creator's wallet because of the fee, by unit. Equal to
   * `outputValue` (the creator pays the whole output); the network fee is
   * NOT included.
   */
  totalCharged: Record<string, bigint>;
};

export const BPS_DENOMINATOR = 10_000n;
/** Largest allowed percentage: 100 bps = 1 %. */
export const MAX_FEE_BPS = 100;
export const DEFAULT_FEE_BPS = 25;
/** Upper bound of the fixed part, so a typo cannot drain a creator's wallet. */
export const MAX_FIXED_FEE_LOVELACE = 5_000_000n;
export const DEFAULT_FIXED_FEE_LOVELACE = 0n;
/**
 * `coinsPerUtxoSize` used by `computePlatformFee` when no protocol
 * parameters are given: the value of mainnet, preprod and preview since the
 * Babbage era (4310 lovelace per byte). Pass the real parameters when you
 * have them (`StreamflowContract.previewCreateFee` does).
 */
export const DEFAULT_COINS_PER_UTXO_SIZE = 4310;

/** Bech32 network id of an address: 0 test networks, 1 mainnet. */
export function addressNetworkId(address: string): 0 | 1 {
  if (address.startsWith("addr_test1")) return 0;
  if (address.startsWith("addr1")) return 1;
  throw new Error(`Not a Shelley payment address: ${address}`);
}

/**
 * Check a fee before it is used: a payment address on `networkId`, `bps` an
 * integer in 0..MAX_FEE_BPS, `fixedLovelace` in 0..MAX_FIXED_FEE_LOVELACE.
 * Throws otherwise.
 */
export function assertPlatformFee(fee: PlatformFee, networkId: 0 | 1): void {
  if (addressNetworkId(fee.address) !== networkId) {
    throw new Error(`PLATFORM_FEE_ADDRESS is not on this network (network id ${networkId})`);
  }
  const d = deserializeAddress(fee.address);
  // A key address only: a script address would lock the fee (now possibly tUSD) without a datum.
  if (!d.pubKeyHash) throw new Error("PLATFORM_FEE_ADDRESS must be a key (wallet) address, not a script address");
  if (typeof fee.bps !== "number" || !Number.isInteger(fee.bps) || fee.bps < 0 || fee.bps > MAX_FEE_BPS) {
    throw new Error(`PLATFORM_FEE_BPS must be a whole number from 0 to ${MAX_FEE_BPS} (100 = 1 %); got ${String(fee.bps)}`);
  }
  if (typeof fee.fixedLovelace !== "bigint" || fee.fixedLovelace < 0n || fee.fixedLovelace > MAX_FIXED_FEE_LOVELACE) {
    throw new Error(
      `PLATFORM_FEE_LOVELACE must be a whole number from 0 to ${MAX_FIXED_FEE_LOVELACE} (5 ada); got ${String(fee.fixedLovelace)}`,
    );
  }
}

const DIGITS = /^\d+$/;

/**
 * Parse the fee from configuration strings. A blank address disables the fee
 * (returns null): the safe default. With an address, blank `bps` /
 * `lovelace` take the defaults (25 bps, 0 lovelace); set values must be
 * digits only (no sign, decimals or spaces inside) and within the bounds.
 */
export function parsePlatformFee(
  address: string | undefined,
  bps: string | undefined,
  lovelace: string | undefined,
  networkId: 0 | 1,
): PlatformFee | null {
  const addr = (address ?? "").trim();
  if (addr === "") return null;
  const rawBps = (bps ?? "").trim();
  const rawFixed = (lovelace ?? "").trim();
  if (rawBps !== "" && (!DIGITS.test(rawBps) || rawBps.length > 4)) {
    throw new Error(`PLATFORM_FEE_BPS must be a whole number from 0 to ${MAX_FEE_BPS} (100 = 1 %)`);
  }
  if (rawFixed !== "" && !DIGITS.test(rawFixed)) {
    throw new Error(`PLATFORM_FEE_LOVELACE must be a whole number of lovelace from 0 to ${MAX_FIXED_FEE_LOVELACE}`);
  }
  const fee: PlatformFee = {
    address: addr,
    bps: rawBps === "" ? DEFAULT_FEE_BPS : Number(rawBps),
    fixedLovelace: rawFixed === "" ? DEFAULT_FIXED_FEE_LOVELACE : BigInt(rawFixed),
  };
  assertPlatformFee(fee, networkId);
  return fee;
}

/** Sum the scheduled totals of several streams / tranches, by unit (ids lower-cased). */
export function scheduleTotals(items: readonly { vesting: readonly VestedAsset[] }[]): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const it of items) {
    for (const a of it.vesting) {
      const unit = a.policyId === "" ? "lovelace" : a.policyId.toLowerCase() + a.assetName.toLowerCase();
      out[unit] = (out[unit] ?? 0n) + a.total;
    }
  }
  return out;
}

/**
 * The fee of a creation transaction whose scheduled totals are `totals`
 * (by unit; a Map or a record). Pure and synchronous. Returns null when there
 * is no fee output: fee disabled, or nothing to charge (bps 0 or every
 * percent rounds to 0, and fixed 0). `params` gives `coinsPerUtxoSize` for
 * the min-UTxO; defaults to `DEFAULT_COINS_PER_UTXO_SIZE`.
 */
export function computePlatformFee(
  fee: PlatformFee | null | undefined,
  totals: ReadonlyMap<string, bigint> | Readonly<Record<string, bigint>>,
  params: Pick<Protocol, "coinsPerUtxoSize"> = { coinsPerUtxoSize: DEFAULT_COINS_PER_UTXO_SIZE },
): PlatformFeeBreakdown | null {
  if (!fee) return null;
  const entries = totals instanceof Map ? [...totals.entries()] : Object.entries(totals as Record<string, bigint>);
  const sums: Record<string, bigint> = {};
  for (const [unit, q] of entries) {
    if (typeof q !== "bigint" || q < 0n) throw new Error(`Total of ${unit} must be a non-negative bigint`);
    sums[unit] = (sums[unit] ?? 0n) + q;
  }
  const bps = BigInt(fee.bps);
  const percent: Record<string, bigint> = {};
  for (const [unit, q] of Object.entries(sums)) {
    const p = (q * bps) / BPS_DENOMINATOR; // BigInt division truncates = floor for q >= 0
    if (p > 0n) percent[unit] = p;
  }
  const charged = fee.fixedLovelace + (percent.lovelace ?? 0n);
  const tokens = Object.entries(percent).filter(([u]) => u !== "lovelace");
  if (charged === 0n && tokens.length === 0) return null;

  const tokenValue = Object.fromEntries(tokens);
  // Exact min-UTxO of this output: Mesh's minCoin recomputes the coin field, so the placeholder is ignored.
  const minUtxo = minCoin(output({ address: fee.address, value: { ...tokenValue, lovelace: 100_000_000_000n } }), params);
  const lovelace = charged > minUtxo ? charged : minUtxo;
  const outputValue: Record<string, bigint> = { lovelace, ...tokenValue };
  return {
    address: fee.address,
    bps: fee.bps,
    totals: sums,
    percent,
    fixedLovelace: fee.fixedLovelace,
    minUtxo,
    minAdaTopUp: lovelace - charged,
    outputValue,
    totalCharged: { ...outputValue },
  };
}

/** The fee output for a breakdown, or nothing when there is none. */
export function platformFeeParts(breakdown: PlatformFeeBreakdown | null | undefined): PartEntry[] {
  if (!breakdown) return [];
  return [output({ address: breakdown.address, value: { ...breakdown.outputValue }, label: "platformFee" })];
}

/** One-line human description (CLI / logs). */
export function describePlatformFee(b: PlatformFeeBreakdown | null): string {
  if (!b) return "none";
  const ada = (l: bigint) => `${l} lovelace`;
  const pct = Object.entries(b.percent)
    .map(([u, q]) => `${q} ${u === "lovelace" ? "lovelace" : u}`)
    .join(" + ");
  const parts = [
    `${b.bps} bps (${b.bps / 100} %)${pct ? ` = ${pct}` : " = 0"}`,
    `fixed ${ada(b.fixedLovelace)}`,
    `min-ada top-up ${ada(b.minAdaTopUp)}`,
  ];
  const out = Object.entries(b.outputValue)
    .map(([u, q]) => `${q} ${u}`)
    .join(" + ");
  return `${parts.join("; ")} -> output ${out} to ${b.address}`;
}
