import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { BuiltTx } from "@meshsdk/core";
import { amountsAt, unitOf, type StreamUtxo, type TrancheUtxo, type AssetView } from "mi-proyecto-off-chain";

import type { AppCtx } from "../App";
import { nowForLowerBound, nowForUpperBound } from "../chain";
import { assetLabel, formatAsset, formatDate, formatDuration } from "../format";
import { browserStorage, recallBeneficiary } from "../memory";
import {
  liveView,
  myStreams,
  myTranches,
  refOf,
  streamActions,
  STREAM_CLAIMED_LABEL,
  TRANCHE_MISSING_LABEL,
  WARNING_TEXT,
  type Mine,
  type Role,
} from "../streams";
import { beneficiaryError } from "../validation";
import { paymentCredentialOf } from "mi-proyecto-off-chain";
import { Field, Mono, Review, useNow } from "./common";

type Pending = { key: string; title: string; built: BuiltTx; summary: ReactNode; what: string };

const STATUS: Record<string, string> = {
  "not-started": "Aún no empieza",
  streaming: "En curso",
  ended: "Terminado (el beneficiario puede retirar todo)",
  recoverable: "Plazo vencido (la empresa puede recuperar)",
};

export function ContractsPanel({ ctx }: { ctx: AppCtx }) {
  const [streams, setStreams] = useState<Mine<StreamUtxo> | null>(null);
  const [tranches, setTranches] = useState<Mine<TrancheUtxo> | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [building, setBuilding] = useState<string | null>(null);
  const now = useNow(1000);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [s, t] = await Promise.all([
        myStreams(ctx.contract, ctx.wallet.credentials),
        myTranches(ctx.contract, ctx.wallet.credentials, nowForLowerBound(Date.now(), await ctx.tip())),
      ]);
      setStreams(s);
      setTranches(t);
    } catch (e) {
      ctx.showError(e);
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.contract, ctx.wallet, ctx.refreshKey]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Build an action, catching errors; the review is shown with the built tx. */
  async function prepare(key: string, make: () => Promise<Omit<Pending, "key">>) {
    setBuilding(key);
    setPending(null);
    try {
      setPending({ key, ...(await make()) });
    } catch (e) {
      ctx.showError(e);
    } finally {
      setBuilding(null);
    }
  }

  async function confirm() {
    if (!pending) return;
    const ok = await ctx.send(pending.built, pending.what);
    if (ok) setPending(null);
  }

  const disabled = ctx.busy || building !== null || loading;
  const fmt = (q: bigint, a: { policyId: string; assetName: string }) => formatAsset(q, a, { tusdUnit: ctx.cfg.tusdUnit });

  // --- stream actions --------------------------------------------------------

  const claim = (s: StreamUtxo) =>
    prepare(refOf(s.utxo), async () => {
      const t = nowForLowerBound(Date.now(), await ctx.tip());
      const preview = ctx.contract.previewClaim(s, t);
      const built = await ctx.contract.claim([s], { now: t });
      return {
        title: preview.final ? "Retiro final" : "Retiro parcial",
        what: "Retirar",
        built,
        summary: (
          <>
            <p>Recibirás en tu billetera:</p>
            <ul>
              {preview.assets.map((a) => (
                <li key={a.unit}>
                  <b>{fmt(a.available, a)}</b>
                </li>
              ))}
            </ul>
            <p className="muted small">
              Calculado al tiempo del último bloque ({formatDate(preview.lowerBound)}), igual que el contrato.{" "}
              {preview.final ? "El contrato se cierra y su sello se quema." : "El resto sigue bloqueado y continúa liberándose."}
            </p>
          </>
        ),
      };
    });

  const cancel = (s: StreamUtxo, workerAddress: string) =>
    prepare(refOf(s.utxo), async () => {
      const err = beneficiaryError(workerAddress);
      if (err) throw new Error(err);
      const pc = paymentCredentialOf(workerAddress.trim());
      if (pc.hash !== s.datum.beneficiary.hash) throw new Error("Esa dirección no es la del beneficiario de este contrato.");
      const t = nowForUpperBound(Date.now(), await ctx.tip());
      const preview = ctx.contract.previewCancelEarly(s, t);
      const built = await ctx.contract.cancelEarly([{ stream: s, beneficiaryAddress: workerAddress.trim() }], { now: t });
      const held = (unit: string) => s.utxo.output.amount.filter((a) => a.unit === unit).reduce((x, a) => x + BigInt(a.quantity), 0n);
      return {
        title: "Cancelación anticipada",
        what: "Cancelar anticipadamente",
        built,
        summary: (
          <>
            <table className="kv">
              <thead>
                <tr>
                  <th>Activo</th>
                  <th>Recibe el trabajador</th>
                  <th>Vuelve a la empresa</th>
                </tr>
              </thead>
              <tbody>
                {s.datum.vesting.map((a) => {
                  const unit = unitOf(a);
                  const owed = preview.owed.find((o) => o.unit === unit)?.owed ?? 0n;
                  return (
                    <tr key={unit}>
                      <td>{assetLabel(a)}</td>
                      <td>
                        <b>{fmt(owed, a)}</b>
                      </td>
                      <td>{fmt(held(unit) - owed, a)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="muted small">
              Lo ganado se calcula hasta {formatDate(preview.upperBound)} (límite de validez de la transacción, como exige el contrato). El
              pago va a <Mono value={workerAddress.trim()} head={16} tail={8} />. La empresa aporta el depósito mínimo (min-ADA) del pago
              y recupera el depósito del contrato. Firma en los próximos minutos o la transacción expira.
            </p>
          </>
        ),
      };
    });

  const recover = (s: StreamUtxo) =>
    prepare(refOf(s.utxo), async () => {
      const t = nowForLowerBound(Date.now(), await ctx.tip());
      const built = await ctx.contract.recover([s], { now: t });
      return {
        title: "Recuperar tras el plazo",
        what: "Recuperar",
        built,
        summary: (
          <ul>
            {s.datum.vesting.map((a) => (
              <li key={unitOf(a)}>
                Vuelve a la empresa: <b>{fmt(s.utxo.output.amount.filter((x) => x.unit === unitOf(a)).reduce((x, y) => x + BigInt(y.quantity), 0n), a)}</b>
              </li>
            ))}
          </ul>
        ),
      };
    });

  const claimTranche = (tr: TrancheUtxo) =>
    prepare(refOf(tr.utxo), async () => {
      const t = nowForLowerBound(Date.now(), await ctx.tip());
      const assets = amountsAt(tr.datum, tr.utxo.output.amount, ctx.contract.lowerBound(t).time);
      const built = await ctx.contract.claimTranches([tr], { now: t });
      return {
        title: "Retirar tramo",
        what: "Retirar tramo",
        built,
        summary: (
          <ul>
            {assets.map((a) => (
              <li key={a.unit}>
                Recibirás: <b>{fmt(a.available, a)}</b>
              </li>
            ))}
          </ul>
        ),
      };
    });

  // --- render ----------------------------------------------------------------

  const reviewFor = (key: string) =>
    pending?.key === key ? (
      <Review title={pending.title} built={pending.built} busy={ctx.busy} onConfirm={confirm} onCancel={() => setPending(null)}>
        {pending.summary}
      </Review>
    ) : null;

  const section = (title: string, role: Role, items: StreamUtxo[] | undefined) => (
    <div>
      <h3>{title}</h3>
      {!items?.length ? (
        <p className="muted">Ninguno.</p>
      ) : (
        items.map((s) => (
          <StreamCard
            key={refOf(s.utxo) + role}
            s={s}
            role={role}
            now={now}
            ctx={ctx}
            disabled={disabled}
            building={building === refOf(s.utxo)}
            onClaim={() => claim(s)}
            onCancel={(addr) => cancel(s, addr)}
            onRecover={() => recover(s)}
            review={reviewFor(refOf(s.utxo))}
          />
        ))
      )}
    </div>
  );

  const trancheSection = (title: string, role: Role, items: TrancheUtxo[] | undefined) =>
    items?.length ? (
      <div>
        <h3>{title}</h3>
        {items.map((t) => {
          const view = liveView(t, now, ctx.cfg.tusdUnit);
          const key = refOf(t.utxo);
          const ready = view.assets.some((a) => a.available > 0n) && now > t.datum.startTime;
          return (
            <div key={key + role} className="item">
              <p>
                <b>Tramo</b> · se libera el {formatDate(t.datum.endTime)} ·{" "}
                {now >= t.datum.endTime ? <span className="ok">liberado</span> : <span>faltan {formatDuration(t.datum.endTime - now)}</span>}
              </p>
              <AssetTable assets={view.assets} fmt={fmt} missingLabel={TRANCHE_MISSING_LABEL} />
              <Warnings warnings={view.warnings} />
              {role === "worker" && (
                <button disabled={disabled || !ready} onClick={() => claimTranche(t)}>
                  {building === key ? "Construyendo…" : "Retirar tramo"}
                </button>
              )}
              {reviewFor(key)}
            </div>
          );
        })}
      </div>
    ) : null;

  return (
    <section className="card">
      <h2>
        <span className="step-badge" aria-hidden="true">3</span> Mis contratos
      </h2>
      <p className="muted small">
        Solo se muestran pagos con su sello válido (creados por el contrato con todos sus fondos). Los montos suben en vivo con el reloj de tu
        equipo; las transacciones usan el tiempo del último bloque.{" "}
        <button className="link" disabled={disabled} onClick={() => void load()}>
          {loading ? "Cargando…" : "Refrescar"}
        </button>
      </p>
      {section("Como trabajador (beneficiario)", "worker", streams?.asWorker)}
      {section("Como empresa", "company", streams?.asCompany)}
      {trancheSection("Tramos de vesting que recibes", "worker", tranches?.asWorker)}
      {trancheSection("Tramos de vesting que creaste", "company", tranches?.asCompany)}
    </section>
  );
}

function Warnings({ warnings }: { warnings: (keyof typeof WARNING_TEXT)[] }) {
  return (
    <>
      {warnings.map((w) => (
        <p key={w} className="banner bad">
          {WARNING_TEXT[w]}
        </p>
      ))}
    </>
  );
}

function AssetTable({
  assets,
  fmt,
  missingLabel,
}: {
  assets: AssetView[];
  fmt: (q: bigint, a: { policyId: string; assetName: string }) => string;
  missingLabel: string;
}) {
  return (
    <table className="kv assets">
      <thead>
        <tr>
          <th>Activo</th>
          <th>Total</th>
          <th>Ganado</th>
          <th>{missingLabel}</th>
          <th>Disponible</th>
        </tr>
      </thead>
      <tbody>
        {assets.map((a) => (
          <tr key={a.unit}>
            <td>
              {assetLabel(a)}{" "}
              {a.isConfiguredTusd ? <span className="tag ok">tUSD genuino</span> : a.policyId === "" ? null : <span className="tag warn">no es el tUSD del proyecto</span>}
              {a.policyId && (
                <div className="small">
                  policy <Mono value={a.policyId} />
                </div>
              )}
            </td>
            <td>{fmt(a.total, a)}</td>
            <td className="live">{fmt(a.vested, a)}</td>
            <td>{fmt(a.claimed, a)}</td>
            <td className="live">
              <b>{fmt(a.available, a)}</b>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function StreamCard({
  s,
  role,
  now,
  ctx,
  disabled,
  building,
  onClaim,
  onCancel,
  onRecover,
  review,
}: {
  s: StreamUtxo;
  role: Role;
  now: number;
  ctx: AppCtx;
  disabled: boolean;
  building: boolean;
  onClaim: () => void;
  onCancel: (workerAddress: string) => void;
  onRecover: () => void;
  review: ReactNode;
}) {
  const view = liveView(s, now, ctx.cfg.tusdUnit);
  const actions = streamActions(s.datum, view, role, now);
  const [askAddress, setAskAddress] = useState(false);
  const [workerAddress, setWorkerAddress] = useState(() => recallBeneficiary(browserStorage(), s.sealName));
  const fmt = (q: bigint, a: { policyId: string; assetName: string }) => formatAsset(q, a, { tusdUnit: ctx.cfg.tusdUnit });

  return (
    <div className="item">
      <p>
        <b>Pago por segundo</b> · {STATUS[view.status]} · sello <Mono value={s.sealName} head={8} tail={4} />
      </p>
      <div
        className="progress"
        role="progressbar"
        aria-label="Avance del pago"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(view.progress * 100)}
      >
        <div style={{ width: `${(view.progress * 100).toFixed(2)}%` }} />
      </div>
      <p className="small">
        {formatDate(s.datum.startTime)} → {formatDate(s.datum.endTime)}
        {view.status === "streaming" && <> · faltan {formatDuration(s.datum.endTime - now)}</>} · recuperación desde {formatDate(s.datum.recoveryTime)}
      </p>
      <AssetTable assets={view.assets} fmt={fmt} missingLabel={STREAM_CLAIMED_LABEL} />
      <Warnings warnings={view.warnings} />

      <div className="row">
        {role === "worker" && (
          <button className="primary" disabled={disabled || !actions.claim.enabled} title={actions.claim.reason} onClick={onClaim}>
            {building ? "Construyendo…" : view.status === "streaming" ? "Retirar lo disponible" : "Retirar todo"}
          </button>
        )}
        {role === "company" && (
          <>
            <button disabled={disabled || !actions.cancel.enabled} title={actions.cancel.reason} onClick={() => setAskAddress(true)}>
              Cancelar anticipadamente
            </button>
            {actions.recover.enabled && (
              <button disabled={disabled} onClick={onRecover}>
                {building ? "Construyendo…" : "Recuperar"}
              </button>
            )}
          </>
        )}
      </div>
      {role === "worker" && !actions.claim.enabled && actions.claim.reason && <p className="muted small">{actions.claim.reason}</p>}
      {role === "company" && !actions.cancel.enabled && actions.cancel.reason && <p className="muted small">{actions.cancel.reason}</p>}

      {role === "company" && askAddress && actions.cancel.enabled && (
        <div className="review">
          <Field
            label="Dirección completa del trabajador (para pagarle lo ganado)"
            hint="Debe ser la dirección del beneficiario de este contrato (se comprueba)."
          >
            <input value={workerAddress} onChange={(e) => setWorkerAddress(e.target.value)} spellCheck={false} maxLength={200} placeholder="addr_test1q…" />
          </Field>
          <div className="row">
            <button disabled={disabled} onClick={() => onCancel(workerAddress)}>
              {building ? "Construyendo…" : "Ver lo que recibe cada parte"}
            </button>
            <button className="link" onClick={() => setAskAddress(false)}>
              Cerrar
            </button>
          </div>
        </div>
      )}
      {review}
    </div>
  );
}
