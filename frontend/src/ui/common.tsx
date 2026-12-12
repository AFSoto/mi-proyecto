import { useEffect, useState, type ReactNode } from "react";
import type { BuiltTx } from "@meshsdk/core";

import { formatUnits, shorten } from "../format";

/** A clock that ticks every `ms` (local time: only for the live counters). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function ErrorBox({ error, onClose }: { error: { message: string; detail: string }; onClose: () => void }) {
  return (
    <section className="card error" role="alert">
      <p>
        <b>{error.message}</b>
      </p>
      {error.detail && (
        <details>
          <summary>Detalle técnico</summary>
          <pre className="mono small">{error.detail}</pre>
        </details>
      )}
      <button className="link" onClick={onClose}>
        Cerrar
      </button>
    </section>
  );
}

/** Long hash / address shown as text, shortened, with the full value on hover. */
export function Mono({ value, head = 10, tail = 6 }: { value: string; head?: number; tail?: number }) {
  return (
    <span className="mono" title={value}>
      {shorten(value, head, tail)}
    </span>
  );
}

/**
 * What the user reviews BEFORE signing: a summary built by the caller plus the
 * network fee of the built transaction.
 */
export function Review({
  title,
  built,
  children,
  busy,
  onConfirm,
  onCancel,
  showNetworkFee = true,
}: {
  title: string;
  built: BuiltTx;
  children: ReactNode;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** false when `children` already itemise the network fee (creation summary). */
  showNetworkFee?: boolean;
}) {
  return (
    <div className="review">
      <h3>{title}</h3>
      {children}
      {showNetworkFee && (
        <p>
          Comisión de red (estimada al construir): <b>{formatUnits(built.fee)} ADA</b>
        </p>
      )}
      <p className="muted small">Revisa los datos. Al firmar, tu billetera te mostrará la transacción; nada se envía sin tu firma.</p>
      <div className="row">
        <button className="primary" disabled={busy} onClick={onConfirm}>
          Firmar y enviar
        </button>
        <button disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && !error && <small className="muted">{hint}</small>}
      {error && <small className="bad">{error}</small>}
    </label>
  );
}
