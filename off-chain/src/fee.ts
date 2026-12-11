import { deserializeAddress, output, type PartEntry } from "@meshsdk/core";

// Platform fee. Purely OFF-CHAIN: neither `stream` nor `linear_vesting`
// requires it (the contracts cannot know about the platform), so a user who
// builds their own transaction can skip it. It is an ordinary extra output
// that this SDK adds to every creation transaction (streams and tranches),
// paid by the creator's wallet. See spec/stream.md "Platform fee".

/** Where the fee goes and how much (lovelace). */
export type PlatformFee = { address: string; lovelace: bigint };

/** A plain ada output below this is refused by the ledger (min-UTxO). */
export const MIN_FEE_LOVELACE = 1_000_000n;
/** Upper bound, so a typo in the configuration cannot drain a creator's wallet. */
export const MAX_FEE_LOVELACE = 100_000_000n;

/** Bech32 network id of an address: 0 test networks, 1 mainnet. */
export function addressNetworkId(address: string): 0 | 1 {
  if (address.startsWith("addr_test1")) return 0;
  if (address.startsWith("addr1")) return 1;
  throw new Error(`Not a Shelley payment address: ${address}`);
}

/**
 * Check a fee before it is used: a valid payment address on `networkId`
 * and between `MIN_FEE_LOVELACE` and `MAX_FEE_LOVELACE`. Throws otherwise.
 */
export function assertPlatformFee(fee: PlatformFee, networkId: 0 | 1): void {
  if (addressNetworkId(fee.address) !== networkId) {
    throw new Error(`PLATFORM_FEE_ADDRESS is not on this network (network id ${networkId})`);
  }
  const d = deserializeAddress(fee.address);
  if (!d.pubKeyHash && !d.scriptHash) throw new Error("PLATFORM_FEE_ADDRESS has no payment credential");
  if (fee.lovelace < MIN_FEE_LOVELACE) {
    throw new Error(`PLATFORM_FEE_LOVELACE must be at least ${MIN_FEE_LOVELACE} (min-UTxO of an ada output)`);
  }
  if (fee.lovelace > MAX_FEE_LOVELACE) {
    throw new Error(`PLATFORM_FEE_LOVELACE must be at most ${MAX_FEE_LOVELACE} (100 ada); got ${fee.lovelace}`);
  }
}

/**
 * Parse the fee from configuration strings. A blank address disables the fee
 * (returns null): the safe default. A set address needs a valid lovelace
 * amount; `defaultLovelace` is used when the amount is blank.
 */
export function parsePlatformFee(
  address: string | undefined,
  lovelace: string | undefined,
  networkId: 0 | 1,
  defaultLovelace = 1_000_000n,
): PlatformFee | null {
  const addr = (address ?? "").trim();
  if (addr === "") return null;
  const raw = (lovelace ?? "").trim();
  if (raw !== "" && !/^\d+$/.test(raw)) throw new Error("PLATFORM_FEE_LOVELACE must be a whole number of lovelace");
  const fee = { address: addr, lovelace: raw === "" ? defaultLovelace : BigInt(raw) };
  assertPlatformFee(fee, networkId);
  return fee;
}

/** The fee output, or nothing when the fee is disabled. */
export function platformFeeParts(fee: PlatformFee | null | undefined): PartEntry[] {
  if (!fee) return [];
  return [output({ address: fee.address, value: { lovelace: fee.lovelace }, label: "platformFee" })];
}
