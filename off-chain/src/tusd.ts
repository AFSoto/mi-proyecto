import {
  deserializeAddress,
  mint,
  output,
  resolveNativeScriptAddress,
  resolveNativeScriptHash,
  stringToHex,
  type NativeScript,
  type PartEntry,
} from "@meshsdk/core";

// tUSD: the TEST stablecoin of this project (devnet / preprod only). Its
// minting policy is a plain native script "signed by the issuer key", built
// with MeshJS: no Plutus, nothing in on-chain/. Whoever holds the issuer key
// can mint any amount, which is fine for a test token and NOT a real
// stablecoin. The policy id depends on the issuer key, so each environment
// (each devnet run, preprod) has its own tUSD policy id.

/** Asset name "tUSD" in hex. */
export const TUSD_NAME_HEX = stringToHex("tUSD");
/** tUSD uses 6 decimals, like ada (1 tUSD = 1_000_000 units). */
export const TUSD_DECIMALS = 6;

export type TusdPolicy = {
  /** The native script: one signature of the issuer's payment key. */
  script: NativeScript;
  policyId: string;
  /** Asset unit: policy id + "tUSD" hex. */
  unit: string;
  issuerKeyHash: string;
};

/** The tUSD policy of an issuer, from its address (payment key hash). */
export function tusdPolicy(issuerAddress: string): TusdPolicy {
  const { pubKeyHash } = deserializeAddress(issuerAddress);
  if (!pubKeyHash) throw new Error("The tUSD issuer must be a key address");
  const script: NativeScript = { type: "sig", keyHash: pubKeyHash };
  const policyId = resolveNativeScriptHash(script);
  return { script, policyId, unit: policyId + TUSD_NAME_HEX, issuerKeyHash: pubKeyHash };
}

/**
 * Parts that mint tUSD and send it to `recipients`. The issuer must be the
 * payer of the build (its key signs the native script).
 */
export function mintTusdParts(
  policy: TusdPolicy,
  recipients: readonly { address: string; amount: bigint }[],
): PartEntry[] {
  if (recipients.length === 0) throw new Error("No tUSD recipients");
  let total = 0n;
  for (const r of recipients) {
    if (r.amount <= 0n) throw new Error("tUSD amounts must be > 0");
    total += r.amount;
  }
  return [
    mint.native({ script: policy.script, assets: { [TUSD_NAME_HEX]: total } }),
    ...recipients.map((r, i) =>
      output({ address: r.address, value: { [policy.unit]: r.amount }, label: `tusd:${i}` }),
    ),
  ];
}

/**
 * A native script nobody can ever satisfy ("any of no scripts"). Its address
 * is where the `stream` reference script is parked: the UTxO can never be
 * spent, so the reference stays available forever.
 */
export const ALWAYS_FAIL_SCRIPT: NativeScript = { type: "any", scripts: [] };

export function alwaysFailAddress(networkId: 0 | 1): string {
  return resolveNativeScriptAddress(ALWAYS_FAIL_SCRIPT, networkId);
}
