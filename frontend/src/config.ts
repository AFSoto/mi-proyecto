import { parsePlatformFee, TUSD_NAME_HEX, type PlatformFee } from "mi-proyecto-off-chain";

// Configuration of the web. The public data of the preprod deployment
// (README "Preprod deployment") are versioned defaults below; every value can
// be overridden with a VITE_* variable in frontend/.env. The only value with
// no default is the Blockfrost project id: each person uses their own.

/** Public data of the preprod deployment (README, "Preprod deployment"). */
export const PREPROD_DEPLOYMENT = {
  network: "preprod",
  networkId: 0,
  streamScriptHash: "f49032b01493a32fa318f22b7c4f917b56cb00adcdde576a62bea8e1",
  streamReferenceUtxo: "1a6211bc4b2be756e70596a3179cafae094779567d05682fe401b4e0cece380f#0",
  tusdPolicyId: "f37c8f3c491617dd17a44e33298b469c9f12b8d26c90a1a7a60ed175",
  platformFeeAddress:
    "addr_test1qq634cmxzmfnd9q8zll727ewyf8xr6sw5fzk9eapynjsrhx66czn673hvelsjs2yle6vmkem3gusawvlvlwc7qzlcpps0j943q",
  platformFeeLovelace: "2000000",
} as const;

export const EXPLORER_TX = "https://preprod.cardanoscan.io/transaction/";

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

  let fee: PlatformFee | null = null;
  try {
    // "none" disables the fee explicitly; blank keeps the public default.
    const addr = v("VITE_PLATFORM_FEE_ADDRESS", PREPROD_DEPLOYMENT.platformFeeAddress);
    fee = addr === "none" ? null : parsePlatformFee(addr, v("VITE_PLATFORM_FEE_LOVELACE", PREPROD_DEPLOYMENT.platformFeeLovelace), 0);
  } catch (e) {
    errors.push(`Comisión de la plataforma mal configurada: ${(e as Error).message}`);
  }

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
