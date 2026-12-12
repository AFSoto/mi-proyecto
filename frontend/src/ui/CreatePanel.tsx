import { useState } from "react";
import type { BuiltTx } from "@meshsdk/core";
import { TUSD_NAME_HEX, type PlatformFeeBreakdown } from "mi-proyecto-off-chain";

import type { AppCtx } from "../App";
import { nowForLowerBound } from "../chain";
import { buildCostSummary, contractDeposit, unitOf } from "../costSummary";
import { formatAsset, formatDate, formatDuration, formatUnits, ratePerSecond } from "../format";
import { browserStorage, rememberBeneficiary } from "../memory";
import { DEFAULT_FORM, validateCreate, type CreateForm, type FieldErrors, type ValidCreate } from "../validation";
import { Field, Mono, Review } from "./common";
import { CostRows } from "./CostSummary";

// `platformFee` is the breakdown the off-chain library returned WITH `built`:
// the review shows exactly the fee output being signed.
type Pending = { value: ValidCreate; built: BuiltTx; sealNames: string[]; platformFee: PlatformFeeBreakdown | null };

export function CreatePanel({ ctx, onCreated }: { ctx: AppCtx; onCreated: () => void }) {
  const [form, setForm] = useState<CreateForm>(DEFAULT_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [building, setBuilding] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const set = <K extends keyof CreateForm>(k: K, v: CreateForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setPending(null);
  };

  async function review() {
    setBuilding(true);
    setPending(null);
    try {
      // Start "now" = min(local clock, chain tip): never ahead of the ledger.
      const now = nowForLowerBound(Date.now(), await ctx.tip());
      const r = validateCreate(form, { now, tusdPolicyId: ctx.cfg.tusdPolicyId, tusdAssetName: TUSD_NAME_HEX });
      if (!r.ok) {
        setErrors(r.errors);
        return;
      }
      setErrors({});
      if (r.value.kind === "stream") {
        const { built, sealNames, platformFee } = await ctx.contract.createStreams(r.value.inputs);
        setPending({ value: r.value, built, sealNames, platformFee });
      } else {
        const { built, platformFee } = await ctx.contract.createTranches(r.value.inputs);
        setPending({ value: r.value, built, sealNames: [], platformFee });
      }
    } catch (e) {
      ctx.showError(e);
    } finally {
      setBuilding(false);
    }
  }

  async function confirm() {
    if (!pending) return;
    const p = pending;
    const ok = await ctx.send(p.built, p.value.kind === "stream" ? "Crear pago por segundo" : "Crear tramos de vesting", () => {
      for (const s of p.sealNames) rememberBeneficiary(browserStorage(), s, form.beneficiary.trim());
    });
    if (ok) {
      setPending(null);
      setForm({ ...DEFAULT_FORM, kind: form.kind, asset: form.asset });
      onCreated();
    }
  }

  const v = pending?.value;
  const cost =
    pending && v
      ? (() => {
          const locked = { unit: unitOf(v.asset), amount: v.totalAmount };
          return buildCostSummary({
            fee: pending.platformFee,
            locked,
            networkFee: pending.built.fee,
            deposit: contractDeposit(pending.built.outputs, [ctx.contract.streamAddress, ctx.contract.vestingAddress], locked),
            tusdUnit: ctx.cfg.tusdUnit,
          });
        })()
      : null;
  const assetName = form.asset === "ada" ? "ADA" : "tUSD";
  const disabled = ctx.busy || building;

  return (
    <section className="card">
      <h2>
        <span className="step-badge" aria-hidden="true">2</span> Crear
      </h2>
      <fieldset className="choice-group">
        <legend>Tipo de contrato</legend>
        <label className="radio">
          <input type="radio" name="kind" checked={form.kind === "stream"} onChange={() => set("kind", "stream")} /> Pago por segundo (cancelable)
        </label>
        <label className="radio">
          <input type="radio" name="kind" checked={form.kind === "tranches"} onChange={() => set("kind", "tranches")} /> Vesting por tramos (irrevocable)
        </label>
      </fieldset>

      <div className="grid">
        <Field label="Beneficiario (dirección completa addr_test1…)" error={errors.beneficiary}>
          <input
            value={form.beneficiary}
            onChange={(e) => set("beneficiary", e.target.value)}
            spellCheck={false}
            autoComplete="off"
            maxLength={200}
            placeholder="addr_test1q…"
          />
        </Field>
        <Field label="Activo" hint={form.asset === "tusd" ? <span key="tusd">tUSD de prueba · policy <Mono value={ctx.cfg.tusdPolicyId} /></span> : <span key="ada">ADA de prueba (tADA)</span>}>
          <select value={form.asset} onChange={(e) => set("asset", e.target.value as CreateForm["asset"])}>
            <option value="tusd">tUSD</option>
            <option value="ada">ADA</option>
          </select>
        </Field>
        <Field label={form.kind === "stream" ? `Monto total (${assetName})` : `Monto de CADA tramo (${assetName})`} error={errors.amount}>
          <input value={form.amount} onChange={(e) => set("amount", e.target.value)} inputMode="decimal" maxLength={24} placeholder="1000" />
        </Field>
        <Field label="Inicio" error={errors.startAt}>
          <div className="row">
            <select value={form.startMode} onChange={(e) => set("startMode", e.target.value as CreateForm["startMode"])}>
              <option value="now">Ahora</option>
              <option value="at">En una fecha</option>
            </select>
            {form.startMode === "at" && <input type="datetime-local" value={form.startAt} onChange={(e) => set("startAt", e.target.value)} />}
          </div>
        </Field>
        <Field label={form.kind === "stream" ? "Duración" : "Un tramo cada"} error={errors.durationValue}>
          <div className="row">
            <input value={form.durationValue} onChange={(e) => set("durationValue", e.target.value)} inputMode="numeric" maxLength={6} className="short" />
            <select value={form.durationUnit} onChange={(e) => set("durationUnit", e.target.value as CreateForm["durationUnit"])}>
              <option value="min">minutos</option>
              <option value="h">horas</option>
              <option value="d">días</option>
            </select>
          </div>
        </Field>
        {form.kind === "tranches" && (
          <Field label="Número de tramos" error={errors.trancheCount}>
            <input value={form.trancheCount} onChange={(e) => set("trancheCount", e.target.value)} inputMode="numeric" maxLength={2} className="short" />
          </Field>
        )}
        <Field
          label="Días de gracia hasta la recuperación"
          error={errors.recoveryDays}
          hint="Tras el final, el beneficiario tiene este plazo para retirar; luego la empresa puede recuperar lo no retirado. Recomendado: 7 o más."
        >
          <input value={form.recoveryDays} onChange={(e) => set("recoveryDays", e.target.value)} inputMode="numeric" maxLength={4} className="short" />
        </Field>
      </div>

      <p className="muted small">
        {form.kind === "stream"
          ? "El trabajador gana cada segundo y retira cuando quiera. La empresa puede cancelar antes del final: lo ganado va al trabajador y el resto vuelve a la empresa."
          : "Cada tramo se libera completo en su fecha (contrato Linear Vesting de ContractsLibrary). No se puede cancelar."}
      </p>

      {!pending && (
        <button className="primary" disabled={disabled} onClick={review}>
          {building ? "Construyendo…" : "Revisar"}
        </button>
      )}

      {pending && v && (
        <Review title="Revisa antes de firmar" built={pending.built} busy={ctx.busy} showNetworkFee={false} onConfirm={confirm} onCancel={() => setPending(null)}>
          <table className="kv">
            <tbody>
              <tr>
                <th>Tipo</th>
                <td>{v.kind === "stream" ? "Pago por segundo (cancelable por la empresa)" : `${v.inputs.length} tramos de vesting (irrevocables)`}</td>
              </tr>
              <tr>
                <th>Beneficiario</th>
                <td>
                  <Mono value={form.beneficiary.trim()} head={20} tail={10} />
                </td>
              </tr>
              <tr>
                <th>Monto bloqueado</th>
                <td>
                  <b>{formatAsset(v.totalAmount, v.asset, { tusdUnit: ctx.cfg.tusdUnit })}</b>
                  {v.asset.policyId && (
                    <>
                      {" "}
                      · policy <Mono value={v.asset.policyId} />
                    </>
                  )}
                </td>
              </tr>
              {v.kind === "stream" ? (
                <>
                  <tr>
                    <th>Desde / hasta</th>
                    <td>
                      {formatDate(v.startTime)} → {formatDate(v.endTime)} ({formatDuration(v.endTime - v.startTime)})
                    </td>
                  </tr>
                  <tr>
                    <th>Ritmo aprox.</th>
                    <td>
                      {formatUnits(ratePerSecond(v.totalAmount, v.startTime, v.endTime))} {assetName}/segundo
                    </td>
                  </tr>
                </>
              ) : (
                <tr>
                  <th>Fechas de liberación</th>
                  <td>
                    <ol className="small">
                      {v.inputs.map((i) => (
                        <li key={i.endTime}>
                          {formatDate(i.endTime)}: {formatAsset(v.asset.total, v.asset, { tusdUnit: ctx.cfg.tusdUnit })}
                        </li>
                      ))}
                    </ol>
                  </td>
                </tr>
              )}
              <tr>
                <th>Recuperación desde</th>
                <td>{formatDate(v.recoveryTime)}</td>
              </tr>
              {cost && <CostRows summary={cost} />}
            </tbody>
          </table>
          {v.warnings.map((w) => (
            <p key={w} className="banner warn">
              {w}
            </p>
          ))}
        </Review>
      )}
    </section>
  );
}
