import type { CostSummary } from "../costSummary";
import { Mono } from "./common";

const join = (xs: { text: string }[]) => xs.map((x) => x.text).join(" + ");

/**
 * Rows of the review table with the cost of a creation: platform fee
 * (itemised), contract deposits, network fee and the total that leaves the
 * wallet. `summary` must come from buildCostSummary over the breakdown
 * returned with the built transaction.
 */
export function CostRows({ summary }: { summary: CostSummary }) {
  const p = summary.platform;
  return (
    <>
      <tr>
        <th>Comisión de plataforma</th>
        <td>
          {p ? (
            <>
              <b>{p.percentLabel}</b> del monto bloqueado: {join(p.percent)}
            </>
          ) : (
            "Sin comisión de plataforma en esta transacción."
          )}
        </td>
      </tr>
      {p && (
        <>
          <tr>
            <th>Parte fija</th>
            <td>{p.fixed.text}</td>
          </tr>
          <tr>
            <th>Relleno min-ADA</th>
            <td>
              {p.minAdaTopUp.text}
              <br />
              <small className="muted">
                La red exige un mínimo de ADA en cada salida (min-ADA); este relleno completa ese mínimo en la salida de la comisión y
                lo recibe la plataforma.
              </small>
            </td>
          </tr>
          <tr>
            <th>Total de la comisión</th>
            <td>
              <b>{join(p.total)}</b> a <Mono value={p.address} head={16} tail={8} />
            </td>
          </tr>
        </>
      )}
      <tr>
        <th>Depósito de los contratos</th>
        <td>
          {summary.deposit.text}
          <br />
          <small className="muted">
            Min-ADA que viaja con cada contrato. Al cerrarse lo recibe quien lo cierra (el beneficiario en el retiro final; la empresa al
            cancelar o recuperar).
          </small>
        </td>
      </tr>
      <tr>
        <th>Comisión de red</th>
        <td>{summary.networkFee.text} (estimada al construir)</td>
      </tr>
      <tr className="total">
        <th>TOTAL que sale de tu billetera</th>
        <td>
          <b>{join(summary.walletTotal)}</b>
          <br />
          <small className="muted">Monto bloqueado + depósito de los contratos + comisión de plataforma + comisión de red.</small>
        </td>
      </tr>
    </>
  );
}
