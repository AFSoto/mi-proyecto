// Error messages in Spanish. Raw errors from the wallet, MeshJS or Blockfrost
// are matched by code / text and translated; anything shown is redacted so the
// Blockfrost key never reaches the screen.

const KEY_PATTERN = /(mainnet|preprod|preview)[A-Za-z0-9]{32}/g;

/** Remove anything that looks like a Blockfrost project id (and the given secrets). */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text.replace(KEY_PATTERN, "***");
  for (const s of secrets) if (s) out = out.split(s).join("***");
  return out;
}

type ErrLike = { code?: unknown; info?: unknown; message?: unknown; name?: unknown; cause?: unknown; details?: unknown };

function collectText(e: unknown, depth = 0): string {
  if (depth > 3 || e === null || e === undefined) return "";
  if (typeof e === "string") return e;
  if (typeof e !== "object") return String(e);
  const o = e as ErrLike;
  const parts = [o.name, o.code, o.info, o.message].filter((x) => typeof x === "string" || typeof x === "number").map(String);
  let details = "";
  try {
    details = o.details ? JSON.stringify(o.details, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).slice(0, 600) : "";
  } catch {
    details = "";
  }
  return [...parts, details, collectText(o.cause, depth + 1)].filter(Boolean).join(" | ");
}

/**
 * A clear Spanish message for an error, plus the (redacted, shortened)
 * technical detail for whoever wants it.
 */
export function explainError(e: unknown, secrets: readonly string[] = []): { message: string; detail: string } {
  const raw = collectText(e);
  const text = raw.toLowerCase();
  const code = typeof (e as ErrLike)?.code === "number" ? ((e as ErrLike).code as number) : undefined;
  const detail = redact(raw, secrets).slice(0, 800);
  const m = (message: string) => ({ message, detail });

  if (text.includes("wallet_not_found")) return m("No se encontró la billetera. ¿Está instalada y desbloqueada?");
  if (text.includes("wallet_timeout")) {
    if (text.includes("getcollateral"))
      return m("La billetera no entregó colateral a tiempo. En Lace ve a Configuración → Colateral y créalo (5 tADA); en Eternl actívalo en la configuración de la cuenta. Luego vuelve a intentar.");
    if (text.includes("signtx")) return m("La billetera no respondió a la solicitud de firma. No se envió nada. Vuelve a intentar.");
    if (text.includes("submittx"))
      return m("La billetera tardó demasiado en enviar la transacción. Puede que sí se haya enviado: espera un par de minutos y refresca tus contratos antes de volver a intentar.");
    return m("La billetera no respondió a tiempo. Abre Lace/Eternl, desbloquéala y espera a que termine de sincronizar en Preprod; luego vuelve a intentar. Si sigue igual, recarga la página y conecta de nuevo.");
  }
  if (text.includes("sign_declined") || text.includes("user declined") || text.includes("user rejected") || text.includes("declined") || (code === 2 && text.includes("sign")))
    return m("Firma rechazada en la billetera. No se envió nada.");
  if (code === -3 || text.includes("refused") || text.includes("user canceled") || text.includes("user cancelled"))
    return m("La billetera rechazó la conexión. Ábrela, desbloquéala y acepta el acceso.");
  if (text.includes("account change") || code === -4) return m("Cambiaste de cuenta en la billetera. Vuelve a conectar.");
  if (text.includes("network") && (text.includes("mismatch") || text.includes("network_mismatch")))
    return m("Red equivocada: la billetera no está en preprod. Cambia la red a Preprod y vuelve a conectar.");
  if (text.includes("insufficient") || text.includes("not enough") || text.includes("insufficient_funds") || text.includes("valuenotconserved"))
    return m("Fondos insuficientes en la billetera para el monto, el depósito mínimo (min-ADA) y las comisiones. Consigue tADA en el faucet de preprod (o tUSD) e inténtalo de nuevo.");
  if (text.includes("the wallet has no utxos") || text.includes("no utxos"))
    return m("La billetera no tiene fondos en preprod. Pide tADA en el faucet de Cardano.");
  if (text.includes("collateral")) return m("Falta colateral: la billetera necesita un UTxO de solo ADA (unos 5 tADA). En Lace/Eternl activa o crea el colateral.");
  if (text.includes("outsidevalidityinterval") || text.includes("expired"))
    return m("La transacción expiró antes de llegar a un bloque. Vuelve a revisarla y fírmala enseguida.");
  if (text.includes("badinputs") || text.includes("bad inputs") || text.includes("already spent"))
    return m("Algunos fondos ya se gastaron en otra transacción (la red aún no lo refleja). Espera un momento, refresca y vuelve a intentar.");
  if (text.includes("too close to end_time")) return m("Faltan menos de 60 s para el final: ya no se puede cancelar anticipadamente. Al terminar, el trabajador retira todo.");
  if (text.includes("has not started")) return m("El contrato aún no empieza: no hay nada para retirar.");
  if (text.includes("recovery_time has not passed")) return m("Todavía no se cumple la fecha de recuperación.");
  if (text.includes("403") || text.includes("project_id") || text.includes("invalid project token") || text.includes("forbidden"))
    return m("Blockfrost rechazó la clave. Revisa VITE_BLOCKFROST_PROJECT_ID (debe ser de un proyecto preprod).");
  if (text.includes("429") || text.includes("rate limit")) return m("Blockfrost limitó las consultas (demasiadas seguidas). Espera unos segundos.");
  if (text.includes("failed to fetch") || text.includes("networkerror") || text.includes("econn"))
    return m("No hay conexión con Blockfrost. Revisa tu internet e inténtalo de nuevo.");
  if (text.includes("script_failed") || text.includes("script") && text.includes("fail"))
    return m("El contrato rechazó la transacción (validación del script). No se gastaron fondos.");
  if (text.includes("confirm_timeout") || text.includes("not confirmed"))
    return m("La transacción se envió pero aún no aparece confirmada. Revisa el enlace del explorador y refresca en unos minutos.");
  return m("Ocurrió un error inesperado. Revisa el detalle técnico.");
}
