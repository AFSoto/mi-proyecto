import { addressNetworkId } from "./fee.js";
import { isHex } from "./datum.js";

// Validation of command-line arguments, before any conversion or network
// access. Kept apart from cli.ts so it can be unit-tested.

/** A whole number > 0 written only with digits ("1e6", "-1", "0x10", "" refused). */
export function parsePositiveInt(name: string, raw: string | undefined): bigint {
  const s = (raw ?? "").trim();
  if (!/^\d+$/.test(s)) throw new Error(`${name} must be a whole number written with digits only, got "${raw ?? ""}"`);
  const v = BigInt(s);
  if (v <= 0n) throw new Error(`${name} must be > 0`);
  return v;
}

/** Minutes for a stream: 1 .. 10 years. */
export function parseMinutes(raw: string | undefined): number {
  const v = parsePositiveInt("minutes", raw);
  if (v > 10n * 366n * 24n * 60n) throw new Error("minutes is too large (max 10 years)");
  return Number(v);
}

/** "lovelace", or policy id (28 bytes hex) + asset name (0..32 bytes hex). */
export function parseUnit(raw: string | undefined): { policyId: string; assetName: string } {
  const u = (raw ?? "").trim().toLowerCase();
  if (u === "lovelace") return { policyId: "", assetName: "" };
  if (!isHex(u) || u.length < 56 || u.length > 120) {
    throw new Error(`unit must be "lovelace" or policy id (56 hex) + asset name (0..64 hex), got "${raw ?? ""}"`);
  }
  return { policyId: u.slice(0, 56), assetName: u.slice(56) };
}

/** tUSD is a test token: never on mainnet, and only to addresses of this network. */
export function assertTusdRecipients(addresses: readonly string[], networkId: 0 | 1): void {
  if (networkId !== 0) throw new Error("tUSD is a test token: minting is refused on mainnet");
  for (const a of addresses) {
    let id: 0 | 1;
    try {
      id = addressNetworkId(a);
    } catch {
      throw new Error(`Not a payment address: ${a}`);
    }
    if (id !== networkId) throw new Error(`Address is not on the configured network: ${a}`);
  }
}
