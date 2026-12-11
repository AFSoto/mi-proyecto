import {
  addressNetworkId,
  hasStakePart,
  paymentCredentialOf,
  MAX_TRANCHES_PER_TX,
  StreamflowContract,
  type ScheduleInput,
  type VestedAsset,
} from "mi-proyecto-off-chain";

import { parseAmount } from "./format";

// Validation of the creation form, BEFORE anything is built. The off-chain
// library validates the datum again (assertWellFormedDatum) and the wallet
// funds; this layer gives clear Spanish messages per field.

export type Kind = "stream" | "tranches";
export type AssetChoice = "ada" | "tusd";
export type TimeUnit = "min" | "h" | "d";

export type CreateForm = {
  kind: Kind;
  beneficiary: string;
  asset: AssetChoice;
  /** Stream: total. Tranches: amount of EACH tranche. */
  amount: string;
  startMode: "now" | "at";
  /** <input type="datetime-local"> value, used when startMode = "at". */
  startAt: string;
  /** Stream: duration. Tranches: interval between unlocks. */
  durationValue: string;
  durationUnit: TimeUnit;
  /** Tranches only: how many (1..MAX_TRANCHES_PER_TX). */
  trancheCount: string;
  /** Days between the end (or each unlock) and recovery_time. */
  recoveryDays: string;
};

export const DEFAULT_FORM: CreateForm = {
  kind: "stream",
  beneficiary: "",
  asset: "tusd",
  amount: "",
  startMode: "now",
  startAt: "",
  durationValue: "60",
  durationUnit: "min",
  trancheCount: "4",
  recoveryDays: "7",
};

/** An ada stream below this is mostly min-ada (the surplus is not protected). */
export const MIN_ADA_LOVELACE = 2_000_000n;
/** Shortest stream: CancelEarly needs a window of at least 60 s before the end. */
export const MIN_STREAM_MS = 5 * 60_000;
export const MAX_SCHEDULE_MS = 10 * 365 * 24 * 3600_000;
export const RECOMMENDED_RECOVERY_DAYS = 7;
const UNIT_MS: Record<TimeUnit, number> = { min: 60_000, h: 3600_000, d: 24 * 3600_000 };
const DAY = 24 * 3600_000;

export type FieldErrors = Partial<Record<keyof CreateForm, string>>;

export type ValidCreate = {
  kind: Kind;
  inputs: ScheduleInput[];
  /** Asset and amounts, for the summary shown before signing. */
  asset: VestedAsset;
  totalAmount: bigint;
  startTime: number;
  endTime: number;
  recoveryTime: number;
  warnings: string[];
};

export type ValidationResult = { ok: true; value: ValidCreate } | { ok: false; errors: FieldErrors };

/** Check a beneficiary address; returns an error message or null. */
export function beneficiaryError(address: string): string | null {
  const a = address.trim();
  if (a === "") return "Escribe la dirección del beneficiario.";
  if (!/^addr_test1[02-9ac-hj-np-z]+$/.test(a)) {
    return a.startsWith("addr1")
      ? "Es una dirección de mainnet: esta web solo funciona en preprod (addr_test1…)."
      : "No es una dirección de Cardano válida para preprod (debe empezar por addr_test1).";
  }
  try {
    if (addressNetworkId(a) !== 0) return "La dirección no es de una red de prueba.";
    const cred = paymentCredentialOf(a);
    if (cred.kind !== "key") return "El beneficiario debe ser una billetera (llave), no un contrato.";
    if (!hasStakePart(a)) {
      return "Usa la dirección completa (base) del beneficiario, la que muestra su billetera al recibir: la cancelación anticipada le paga ahí.";
    }
  } catch {
    return "La dirección no se pudo leer: revisa que esté completa.";
  }
  return null;
}

/**
 * Validate the form. `now` is the time the schedule starts from when
 * "start now" is chosen (the caller passes min(local clock, chain tip)).
 */
export function validateCreate(form: CreateForm, opts: { now: number; tusdPolicyId: string; tusdAssetName: string }): ValidationResult {
  const errors: FieldErrors = {};

  const be = beneficiaryError(form.beneficiary);
  if (be) errors.beneficiary = be;

  const amount = parseAmount(form.amount);
  if (amount === null) errors.amount = "Escribe un monto válido (hasta 6 decimales).";
  else if (amount <= 0n) errors.amount = "El monto debe ser mayor que 0.";
  else if (form.asset === "ada" && amount < MIN_ADA_LOVELACE) errors.amount = "Con ADA el mínimo es 2 ADA por contrato.";

  const dv = Number(form.durationValue);
  let stepMs = 0;
  if (!/^\d{1,6}$/.test(form.durationValue.trim()) || dv <= 0) {
    errors.durationValue = form.kind === "stream" ? "La duración debe ser un número entero mayor que 0." : "El intervalo debe ser un número entero mayor que 0.";
  } else {
    stepMs = dv * UNIT_MS[form.durationUnit];
  }

  let count = 1;
  if (form.kind === "tranches") {
    count = Number(form.trancheCount);
    if (!/^\d{1,2}$/.test(form.trancheCount.trim()) || count < 1 || count > MAX_TRANCHES_PER_TX) {
      errors.trancheCount = `Entre 1 y ${MAX_TRANCHES_PER_TX} tramos por transacción.`;
    }
  }

  let start = opts.now;
  if (form.startMode === "at") {
    const t = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(form.startAt) ? new Date(form.startAt).getTime() : NaN;
    if (!Number.isFinite(t)) errors.startAt = "Elige la fecha y hora de inicio.";
    else if (t < opts.now - 60_000) errors.startAt = "La fecha de inicio ya pasó; elige una futura o «Ahora».";
    else start = t;
  }

  if (stepMs > 0 && !errors.durationValue) {
    if (form.kind === "stream" && stepMs < MIN_STREAM_MS) errors.durationValue = "La duración mínima es 5 minutos.";
    if (stepMs * count > MAX_SCHEDULE_MS) errors.durationValue = "El calendario no puede pasar de 10 años.";
  }

  const rd = Number(form.recoveryDays);
  if (!/^\d{1,4}$/.test(form.recoveryDays.trim()) || rd < 1 || rd > 3650) {
    errors.recoveryDays = "Entre 1 y 3650 días.";
  }

  if (Object.keys(errors).length || amount === null) return { ok: false, errors };

  const asset: VestedAsset =
    form.asset === "ada"
      ? { policyId: "", assetName: "", total: amount }
      : { policyId: opts.tusdPolicyId, assetName: opts.tusdAssetName, total: amount };
  const recoveryMs = rd * DAY;
  const beneficiary = form.beneficiary.trim();
  const inputs: ScheduleInput[] = [];
  if (form.kind === "stream") {
    inputs.push({ beneficiary, vesting: [asset], startTime: start, endTime: start + stepMs, recoveryTime: start + stepMs + recoveryMs });
  } else {
    for (let i = 1; i <= count; i++) {
      const { startTime, endTime } = StreamflowContract.cliff(start + i * stepMs);
      inputs.push({ beneficiary, vesting: [asset], startTime, endTime, recoveryTime: endTime + recoveryMs });
    }
  }
  const warnings: string[] = [];
  if (rd < RECOMMENDED_RECOVERY_DAYS) {
    warnings.push(
      `Recuperación a ${rd} día(s) del final: después de ese plazo la empresa puede llevarse lo que el beneficiario no haya retirado. Se recomiendan al menos ${RECOMMENDED_RECOVERY_DAYS} días.`,
    );
  }
  const last = inputs[inputs.length - 1]!;
  return {
    ok: true,
    value: {
      kind: form.kind,
      inputs,
      asset,
      totalAmount: amount * BigInt(inputs.length),
      startTime: inputs[0]!.startTime,
      endTime: last.endTime,
      recoveryTime: last.recoveryTime,
      warnings,
    },
  };
}
