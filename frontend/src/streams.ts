import {
  viewAt,
  type Credential,
  type ScheduleView,
  type StreamUtxo,
  type TrancheUtxo,
  type VestingDatum,
} from "mi-proyecto-off-chain";
import type { UTxO } from "@meshsdk/core";

import { hasCredential } from "./wallet";

// "My contracts": which listed streams / tranches belong to the connected
// wallet, and how a UI reads them. Listing itself is the off-chain's
// (`listStreams`: only UTxOs with exactly one valid seal; `listTranches`:
// only tranches that hold what their schedule needs).

export type Role = "worker" | "company";

/** Anything that can list streams (a StreamflowContract). */
export type StreamLister = { listStreams(): Promise<StreamUtxo[]> };
export type TrancheLister = { listTranches(filter?: undefined, now?: number): Promise<TrancheUtxo[]> };

export type Mine<T> = { asWorker: T[]; asCompany: T[] };

/** Split by role; a schedule where the wallet is both appears in both lists. */
export function splitByRole<T extends { datum: VestingDatum }>(items: readonly T[], creds: readonly Credential[]): Mine<T> {
  const byStart = (a: T, b: T) => a.datum.startTime - b.datum.startTime;
  return {
    asWorker: items.filter((s) => hasCredential(creds, s.datum.beneficiary)).sort(byStart),
    asCompany: items.filter((s) => hasCredential(creds, s.datum.locker)).sort(byStart),
  };
}

/** Genuine (sealed) streams of the wallet, by role. */
export async function myStreams(contract: StreamLister, creds: readonly Credential[]): Promise<Mine<StreamUtxo>> {
  return splitByRole(await contract.listStreams(), creds);
}

/** Usable tranches of the wallet, by role. */
export async function myTranches(contract: TrancheLister, creds: readonly Credential[], now: number): Promise<Mine<TrancheUtxo>> {
  return splitByRole(await contract.listTranches(undefined, now), creds);
}

/** Key of a schedule UTxO ("txHash#index"). */
export const refOf = (u: UTxO) => `${u.input.txHash}#${u.input.outputIndex}`;

export type ActionState = { enabled: boolean; reason?: string };

/** Which actions make sense now, for the buttons (the builder re-checks). */
export function streamActions(datum: VestingDatum, view: ScheduleView, role: Role, now: number): Record<"claim" | "cancel" | "recover", ActionState> {
  const anyAvailable = view.assets.some((a) => a.available > 0n);
  const claim: ActionState =
    role !== "worker"
      ? { enabled: false }
      : now <= datum.startTime
        ? { enabled: false, reason: "Aún no empieza." }
        : !anyAvailable
          ? { enabled: false, reason: "Nada disponible todavía." }
          : { enabled: true };
  const cancel: ActionState =
    role !== "company"
      ? { enabled: false }
      : datum.endTime - now < 2 * 60_000
        ? { enabled: false, reason: "Ya terminó o falta muy poco: el trabajador retira todo con «Retirar»." }
        : { enabled: true };
  const recover: ActionState =
    role !== "company"
      ? { enabled: false }
      : now <= datum.recoveryTime
        ? { enabled: false, reason: "Disponible después de la fecha de recuperación." }
        : { enabled: true };
  return { claim, cancel, recover };
}

/** Live view of a stream with the configured tUSD (re-exported for the UI). */
export function liveView(s: { datum: VestingDatum; utxo: UTxO }, now: number, tusdUnit: string): ScheduleView {
  return viewAt(s.datum, s.utxo.output.amount, now, { tusdUnit });
}

/**
 * Label of the part of a TRANCHE that is no longer in its UTxO. Tranches are
 * not sealed (nothing on-chain checks the lock), so `total - held` may be
 * money withdrawn OR money that was never deposited: never call it
 * "retirado".
 */
export const TRANCHE_MISSING_LABEL = "No disponible (retirado o nunca depositado)";
/** For sealed streams the seal proves full funding, so `total - held` was withdrawn. */
export const STREAM_CLAIMED_LABEL = "Retirado";

export const WARNING_TEXT: Record<ScheduleView["warnings"][number], string> = {
  "lookalike-tusd":
    "ATENCIÓN: un activo se llama «tUSD» pero NO es el tUSD de este proyecto (otro policy id). Cualquiera puede crear un token con ese nombre: no lo trates como tUSD.",
  "short-recovery":
    "ATENCIÓN: la fecha de recuperación está a menos de 7 días del final. Después de esa fecha la empresa puede llevarse lo que no se haya retirado: retira pronto.",
};
