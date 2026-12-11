import { deserializeDatum, mConStr0, mConStr1, mConStr2, type Data } from "@meshsdk/core";
import {
  assertValidBundle,
  vestingDatumToData,
  type Credential,
  type VestedAsset,
  type VestingDatum,
} from "@contracts-library/meshjs";

// Plutus data of the protocol. The datum is the ContractsLibrary
// `VestingDatum`, encoded with the library's own `vestingDatumToData`, so the
// stream and the tranche UTxOs share exactly the same on-chain state. The
// redeemers follow the constructor indexes of the blueprint:
//   StreamRedeemer: Claim = 0, Cancel = 1, CancelEarly = 2
//   SealRedeemer:   CreateStreams { seed } = 0, BurnSeals = 1

export type { Credential, VestedAsset, VestingDatum };
export { vestingDatumToData };

/** A reference to a UTxO (`OutputReference` on-chain). */
export type OutRef = { txHash: string; outputIndex: number };

const HEX = /^[0-9a-f]*$/;

export function isHex(s: string, bytes?: number): boolean {
  return HEX.test(s) && s.length % 2 === 0 && (bytes === undefined || s.length === bytes * 2);
}

/** Plutus V3 `OutputReference` = Constr 0 [transaction_id, output_index]. */
export function outputReferenceToData(ref: OutRef): Data {
  return mConStr0([ref.txHash, ref.outputIndex]);
}

/** Spend redeemer of `stream`: Claim (0). */
export const claimRedeemer = (): Data => mConStr0([]);
/** Spend redeemer of `stream`: Cancel (1), recovery after `recovery_time`. */
export const cancelRedeemer = (): Data => mConStr1([]);
/** Spend redeemer of `stream`: CancelEarly (2). */
export const cancelEarlyRedeemer = (): Data => mConStr2([]);
/** Mint redeemer of `stream`: CreateStreams { seed } (0). */
export const createStreamsRedeemer = (seed: OutRef): Data => mConStr0([outputReferenceToData(seed)]);
/** Mint redeemer of `stream`: BurnSeals (1). */
export const burnSealsRedeemer = (): Data => mConStr1([]);

// --- Decoding ---------------------------------------------------------------

type J = Record<string, unknown>;

function constr(x: unknown, index: number, arity: number): unknown[] {
  const o = x as J;
  if (o === null || typeof o !== "object" || !Object.hasOwn(o, "constructor") || !Array.isArray(o.fields)) {
    throw new Error("expected a constructor");
  }
  if (BigInt(o.constructor as unknown as bigint) !== BigInt(index)) throw new Error(`expected constructor ${index}`);
  if (o.fields.length !== arity) throw new Error(`expected ${arity} fields`);
  return o.fields as unknown[];
}

function bytes(x: unknown, len?: number): string {
  const o = x as J;
  if (o === null || typeof o !== "object" || typeof o.bytes !== "string") throw new Error("expected bytes");
  const b = o.bytes.toLowerCase();
  if (!isHex(b, len)) throw new Error("bad bytes");
  return b;
}

function int(x: unknown): bigint {
  const o = x as J;
  if (o === null || typeof o !== "object" || !Object.hasOwn(o, "int")) throw new Error("expected int");
  return BigInt(o.int as bigint | number | string);
}

function list(x: unknown): unknown[] {
  const o = x as J;
  if (o === null || typeof o !== "object" || !Array.isArray(o.list)) throw new Error("expected list");
  return o.list as unknown[];
}

function credential(x: unknown): Credential {
  const o = x as J;
  const idx = o !== null && typeof o === "object" && Object.hasOwn(o, "constructor") ? BigInt(o.constructor as unknown as bigint) : -1n;
  if (idx === 0n) return { kind: "key", hash: bytes(constr(x, 0, 1)[0], 28) };
  if (idx === 1n) return { kind: "script", hash: bytes(constr(x, 1, 1)[0], 28) };
  throw new Error("expected a credential");
}

function time(x: unknown): number {
  const v = int(x);
  if (v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("time out of range");
  return Number(v);
}

/**
 * Decode an inline datum (CBOR hex) as a `VestingDatum`. Returns `undefined`
 * for anything that is not exactly the library's datum shape.
 */
export function parseVestingDatum(cborHex: string | undefined): VestingDatum | undefined {
  if (!cborHex) return undefined;
  try {
    const f = constr(deserializeDatum(cborHex), 0, 6);
    const vesting = list(f[2]).map((a): VestedAsset => {
      const af = constr(a, 0, 3);
      return { policyId: bytes(af[0]), assetName: bytes(af[1]), total: int(af[2]) };
    });
    return {
      beneficiary: credential(f[0]),
      locker: credential(f[1]),
      vesting,
      startTime: time(f[3]),
      endTime: time(f[4]),
      recoveryTime: time(f[5]),
    };
  } catch {
    return undefined;
  }
}

/** Asset unit of a bundle entry: "lovelace" or policy id + asset name. */
export function unitOf(a: Pick<VestedAsset, "policyId" | "assetName">): string {
  return a.policyId === "" ? "lovelace" : a.policyId + a.assetName;
}

/** Same datum (field by field). */
export function sameDatum(a: VestingDatum, b: VestingDatum): boolean {
  return (
    a.beneficiary.kind === b.beneficiary.kind &&
    a.beneficiary.hash === b.beneficiary.hash &&
    a.locker.kind === b.locker.kind &&
    a.locker.hash === b.locker.hash &&
    a.startTime === b.startTime &&
    a.endTime === b.endTime &&
    a.recoveryTime === b.recoveryTime &&
    a.vesting.length === b.vesting.length &&
    a.vesting.every(
      (x, i) =>
        x.policyId === b.vesting[i]!.policyId &&
        x.assetName === b.vesting[i]!.assetName &&
        x.total === b.vesting[i]!.total,
    )
  );
}

// --- Validation -------------------------------------------------------------

/**
 * Rules shared by streams (enforced on-chain by the seal mint) and tranches
 * (NOT enforced on-chain, so the builder must): `start < end < recovery`,
 * non-empty bundle, strictly ascending without duplicates, every total > 0,
 * well-formed hex and credentials. Streams also forbid the seal policy.
 * Throws an `Error` describing the first problem.
 */
export function assertWellFormedDatum(datum: VestingDatum, opts: { forbiddenPolicy?: string } = {}): void {
  const { startTime, endTime, recoveryTime } = datum;
  for (const [k, v] of Object.entries({ startTime, endTime, recoveryTime })) {
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`Invalid ${k}: must be a POSIX time in ms`);
  }
  if (!(startTime < endTime && endTime < recoveryTime)) {
    throw new Error("Invalid schedule: require startTime < endTime < recoveryTime");
  }
  for (const [who, c] of [["beneficiary", datum.beneficiary], ["locker", datum.locker]] as const) {
    if ((c.kind !== "key" && c.kind !== "script") || !isHex(c.hash, 28)) {
      throw new Error(`Invalid ${who} credential: expected a 28-byte hash`);
    }
  }
  if (datum.vesting.length === 0) throw new Error("Invalid vesting bundle: it is empty");
  for (const a of datum.vesting) {
    const ada = a.policyId === "" && a.assetName === "";
    if (!ada && (!isHex(a.policyId, 28) || !isHex(a.assetName) || a.assetName.length > 64)) {
      throw new Error(`Invalid asset ${a.policyId}.${a.assetName}: policy id must be 28 bytes hex, name <= 32 bytes hex`);
    }
    if (a.policyId === "" && a.assetName !== "") throw new Error("Invalid asset: ada has an empty name");
    if (a.total <= 0n) throw new Error(`Invalid total for ${unitOf(a)}: must be > 0`);
    if (opts.forbiddenPolicy !== undefined && a.policyId === opts.forbiddenPolicy) {
      throw new Error("Invalid vesting bundle: a stream may not list its own seal policy");
    }
  }
  assertValidBundle(datum.vesting); // strictly ascending, no duplicates (library rule)
}
