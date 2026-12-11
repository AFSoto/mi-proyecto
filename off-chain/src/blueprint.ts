import { applyCborEncoding, resolveScriptHash, type PlutusScript } from "@meshsdk/core";
import { vestingScript } from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";

// The on-chain -> off-chain contract (AGENTS.md, golden rule 1): every script
// and name this package uses comes from ../blueprint/plutus.json, bundled at
// build time by scripts/bundle-blueprint.mjs. Never from on-chain sources.
// When the blueprint is missing (golden rule 2) nothing here crashes at import
// time: `hasBundledBlueprint()` is false and `loadScripts()` throws a clear
// error only when a transaction is actually requested.

/** Plutus language version of the on-chain validators. */
export const LANGUAGE_VERSION = "V3" as const;

/** CIP-57 blueprint shape; only the fields read here are named. */
export type Blueprint = {
  validators: { title: string; compiledCode: string; hash?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** Blueprint titles this package binds to (stable ABI with on-chain). */
export const VALIDATOR_TITLES = {
  streamMint: "stream.stream.mint",
  streamSpend: "stream.stream.spend",
  vestingSpend: "vesting.linear_vesting.spend",
} as const;

/** A compiled script read from the blueprint. */
export type BlueprintScript = {
  /** Script in the form MeshJS expects (double CBOR). */
  script: PlutusScript;
  /** Blake2b-224 script hash (= policy id for a minting script). */
  hash: string;
};

export type ProtocolScripts = {
  /**
   * The multi-purpose `stream` validator. Its hash is both the payment
   * credential of the stream address and the seal policy id.
   */
  stream: BlueprintScript;
  /** The `linear_vesting` validator (ContractsLibrary, used for tranches). */
  vesting: BlueprintScript;
};

export class MissingBlueprintError extends Error {
  constructor() {
    super(
      "No blueprint was bundled into this build (../blueprint/plutus.json is missing). " +
        "Build the on-chain component first (`just build` from the project root, or " +
        "`just -f on-chain/Justfile build`), then rebuild the off-chain component.",
    );
    this.name = "MissingBlueprintError";
  }
}

export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

function findValidator(blueprint: Blueprint, title: string) {
  const v = blueprint.validators.find((x) => x.title === title);
  if (!v) {
    const known = blueprint.validators.map((x) => x.title).join(", ");
    throw new Error(`Validator "${title}" not found in the blueprint. Available: ${known}`);
  }
  return v;
}

function toScript(compiledCode: string, declaredHash: string | undefined, title: string): BlueprintScript {
  const script: PlutusScript = { code: applyCborEncoding(compiledCode), version: LANGUAGE_VERSION };
  const hash = resolveScriptHash(script.code, LANGUAGE_VERSION);
  if (declaredHash !== undefined && declaredHash !== hash) {
    throw new Error(
      `Blueprint hash of ${title} (${declaredHash}) does not match its compiled code (${hash}).`,
    );
  }
  return { script, hash };
}

/**
 * Read the protocol's scripts from a blueprint. Checks that:
 * - `stream.stream.mint` and `stream.stream.spend` are the same script (the
 *   seal policy id must equal the stream script hash);
 * - `vesting.linear_vesting.spend` is byte-identical to the ContractsLibrary
 *   validator bundled in `@contracts-library/meshjs`, because the tranche
 *   transactions are built with that library's `lockParts` / `claimParts`.
 */
export function scriptsFromBlueprint(blueprint: Blueprint): ProtocolScripts {
  const mintV = findValidator(blueprint, VALIDATOR_TITLES.streamMint);
  const spendV = findValidator(blueprint, VALIDATOR_TITLES.streamSpend);
  const vestV = findValidator(blueprint, VALIDATOR_TITLES.vestingSpend);
  if (mintV.compiledCode !== spendV.compiledCode) {
    throw new Error("stream.mint and stream.spend must share the same compiled code (seal policy).");
  }
  const stream = toScript(spendV.compiledCode, spendV.hash, VALIDATOR_TITLES.streamSpend);
  const vesting = toScript(vestV.compiledCode, vestV.hash, VALIDATOR_TITLES.vestingSpend);
  const libraryVestingHash = resolveScriptHash(vestingScript().code, LANGUAGE_VERSION);
  if (vesting.hash !== libraryVestingHash) {
    throw new Error(
      `The blueprint's linear_vesting (${vesting.hash}) differs from the ContractsLibrary ` +
        `validator (${libraryVestingHash}) used by @contracts-library/meshjs. Align the ` +
        "on-chain dependency and the npm package versions.",
    );
  }
  return { stream, vesting };
}

let cached: ProtocolScripts | undefined;

/** The scripts of the bundled blueprint; throws `MissingBlueprintError` if none. */
export function loadScripts(): ProtocolScripts {
  if (bundledBlueprint === null) throw new MissingBlueprintError();
  cached ??= scriptsFromBlueprint(bundledBlueprint);
  return cached;
}
