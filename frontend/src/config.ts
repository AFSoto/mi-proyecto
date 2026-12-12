import { MAX_FEE_BPS, MAX_FIXED_FEE_LOVELACE, parsePlatformFee, TUSD_NAME_HEX, type PlatformFee } from "mi-proyecto-off-chain";

import { PLATFORM_FEE_DEFAULTS, PREPROD_DEPLOYMENT } from "./deployment";

// Configuration of the web. The public data of the preprod deployment
// (README "Preprod deployment") are versioned defaults in src/deployment.ts; every value can
// be overridden with a VITE_* variable in frontend/.env. The only value with
// no default is the Blockfrost project id: each person uses their own.

export { PLATFORM_FEE_DEFAULTS, PREPROD_DEPLOYMENT, EXPLORER_TX } from "./deployment";

export type AppConfig = {
  blockfrostProjectId: string;
  streamScriptHash: string;
  streamReference: { txHash: string; outputIndex: number };
  tusdPolicyId: string;
  tusdUnit: string;
  fee: PlatformFee | null;
};

export type ConfigResult = { ok: true; config: AppConfig } | { ok: false; errors: string[] };

type Env = Partial<Record<string, string | undefined>>;

/** A Blockfrost project id for preprod: "preprod" + 32 alphanumerics. */
export const BLOCKFROST_PREPROD_ID = /^preprod[A-Za-z0-9]{32}$/;

/**
 * Resolve the configuration from VITE_* variables over the public defaults.
 * Never echoes the Blockfrost key in an error.
 */
export function resolveConfig(env: Env): ConfigResult {
  const v = (k: string, d = "") => (env[k] ?? "").trim() || d;
  const errors: string[] = [];

  const blockfrostProjectId = v("VITE_BLOCKFROST_PROJECT_ID");
  if (!blockfrostProjectId) {
    errors.push(
      "Falta VITE_BLOCKFROST_PROJECT_ID en frontend/.env (copia frontend/.env.example y pon tu clave de Blockfrost para preprod).",
    );
  } else if (!BLOCKFROST_PREPROD_ID.test(blockfrostProjectId)) {
    errors.push('VITE_BLOCKFROST_PROJECT_ID no parece una clave de Blockfrost para preprod (debe empezar por "preprod").');
  }

  const streamScriptHash = v("VITE_STREAM_SCRIPT_HASH", PREPROD_DEPLOYMENT.streamScriptHash).toLowerCase();
  if (!/^[0-9a-f]{56}$/.test(streamScriptHash)) errors.push("VITE_STREAM_SCRIPT_HASH debe tener 56 caracteres hexadecimales.");

  const ref = /^([0-9a-fA-F]{64})#(\d{1,5})$/.exec(v("VITE_STREAM_REFERENCE_UTXO", PREPROD_DEPLOYMENT.streamReferenceUtxo));
  if (!ref) errors.push('VITE_STREAM_REFERENCE_UTXO debe tener la forma "txHash#índice".');

  const tusdPolicyId = v("VITE_TUSD_POLICY_ID", PREPROD_DEPLOYMENT.tusdPolicyId).toLowerCase();
  if (!/^[0-9a-f]{56}$/.test(tusdPolicyId)) errors.push("VITE_TUSD_POLICY_ID debe tener 56 caracteres hexadecimales.");

  const fee = resolvePlatformFee(env, errors);

  if (errors.length || !ref) return { ok: false, errors };
  return {
    ok: true,
    config: {
      blockfrostProjectId,
      streamScriptHash,
      streamReference: { txHash: ref[1]!.toLowerCase(), outputIndex: Number(ref[2]) },
      tusdPolicyId,
      tusdUnit: tusdPolicyId + TUSD_NAME_HEX,
      fee,
    },
  };
}

/**
 * Platform fee from VITE_PLATFORM_FEE_ADDRESS / _BPS / _LOVELACE.
 *  - address: blank = the deployment's platform address; "none" = no fee.
 *  - bps: blank = 25 (0.25 %); a whole number 0..100.
 *  - lovelace (fixed part): blank = 0; a whole number 0..5000000.
 * Anything else is an error (no silent fallback): pushes a Spanish message
 * to `errors` and returns null. The off-chain parser checks it again.
 */
export function resolvePlatformFee(env: Env, errors: string[]): PlatformFee | null {
  const v = (k: string) => (env[k] ?? "").trim();
  const address = v("VITE_PLATFORM_FEE_ADDRESS") || PREPROD_DEPLOYMENT.platformFeeAddress;
  if (address.toLowerCase() === "none") return null;
  const bps = v("VITE_PLATFORM_FEE_BPS") || String(PLATFORM_FEE_DEFAULTS.bps);
  const fixed = v("VITE_PLATFORM_FEE_LOVELACE") || PLATFORM_FEE_DEFAULTS.fixedLovelace;
  const before = errors.length;
  if (!address.startsWith("addr_test1")) {
    errors.push('VITE_PLATFORM_FEE_ADDRESS debe ser una dirección de preprod (addr_test1…) o "none" para no cobrar comisión.');
  }
  if (!/^\d{1,3}$/.test(bps) || Number(bps) > MAX_FEE_BPS) {
    errors.push(`VITE_PLATFORM_FEE_BPS debe ser un número entero de 0 a ${MAX_FEE_BPS} (puntos básicos: 25 = 0,25 %, 100 = 1 %).`);
  }
  if (!/^\d{1,7}$/.test(fixed) || BigInt(fixed) > MAX_FIXED_FEE_LOVELACE) {
    errors.push(`VITE_PLATFORM_FEE_LOVELACE debe ser un número entero de lovelace de 0 a ${MAX_FIXED_FEE_LOVELACE} (5 ADA).`);
  }
  if (errors.length > before) return null;
  try {
    return parsePlatformFee(address, bps, fixed, 0);
  } catch (e) {
    errors.push(`Comisión de la plataforma mal configurada: ${(e as Error).message}`);
    return null;
  }
}

export type BlueprintCheck =
  | { ok: true; streamHash: string }
  | { ok: false; reason: "missing" | "invalid" | "mismatch"; message: string };

/**
 * Compare the blueprint's `stream` hash with the deployment's. The web only
 * sends transactions when they match (the reference script on preprod is the
 * deployed one).
 */
export function checkBlueprint(streamHashFromBlueprint: string | null, error: string | null, expected: string): BlueprintCheck {
  if (error !== null) return { ok: false, reason: "invalid", message: `El blueprint no es válido: ${error}` };
  if (streamHashFromBlueprint === null) {
    return {
      ok: false,
      reason: "missing",
      message: "Falta blueprint/plutus.json. Ejecuta `just build` en la raíz del proyecto y vuelve a arrancar la web.",
    };
  }
  if (streamHashFromBlueprint !== expected) {
    return {
      ok: false,
      reason: "mismatch",
      message:
        `El hash del validador stream del blueprint (${streamHashFromBlueprint}) no coincide con el desplegado en preprod ` +
        `(${expected}). Las transacciones quedan bloqueadas: reconstruye on-chain desde el commit desplegado o actualiza ` +
        "VITE_STREAM_SCRIPT_HASH y VITE_STREAM_REFERENCE_UTXO con un despliegue nuevo.",
    };
  }
  return { ok: true, streamHash: streamHashFromBlueprint };
}
