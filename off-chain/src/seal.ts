import { blake2b } from "@noble/hashes/blake2b";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

import { isHex, type OutRef } from "./datum.js";

/**
 * Asset name of the `index`-th seal minted with `seed`, byte for byte as the
 * on-chain `streamflow/seal.seal_name`:
 *
 *   blake2b_256( transaction_id (32 bytes)
 *             ++ output_index  (2 bytes, big-endian)
 *             ++ index         (2 bytes, big-endian) )
 *
 * `bytearray.from_int_big_endian(n, 2)` fails on-chain for n >= 65536, so the
 * same range is enforced here.
 */
export function sealName(seed: OutRef, index: number): string {
  const txId = seed.txHash.toLowerCase();
  if (!isHex(txId, 32)) throw new Error("seed.txHash must be 32 bytes of hex");
  for (const [k, v] of [["seed.outputIndex", seed.outputIndex], ["index", index]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > 0xffff) throw new Error(`${k} must fit in 2 bytes`);
  }
  const msg = new Uint8Array(36);
  msg.set(hexToBytes(txId), 0);
  msg[32] = (seed.outputIndex >> 8) & 0xff;
  msg[33] = seed.outputIndex & 0xff;
  msg[34] = (index >> 8) & 0xff;
  msg[35] = index & 0xff;
  return bytesToHex(blake2b(msg, { dkLen: 32 }));
}

/** Seal names for `n` streams created with `seed`: indexes 0..n-1. */
export function sealNames(seed: OutRef, n: number): string[] {
  return Array.from({ length: n }, (_, i) => sealName(seed, i));
}
