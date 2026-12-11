import { describe, expect, it } from "vitest";

import { explainError, redact } from "./errors";

const KEY = "preprod" + "Zz09".repeat(8);

describe("errors", () => {
  it("never shows the Blockfrost key", () => {
    expect(redact(`GET https://x/?project_id=${KEY} failed`)).not.toContain(KEY);
    const e = explainError(new Error(`403 Forbidden: Invalid project token ${KEY}`), [KEY]);
    expect(e.message).toContain("Blockfrost rechazó la clave");
    expect(e.detail).not.toContain(KEY);
    expect(e.message).not.toContain(KEY);
  });
  it("translates the usual wallet and funds errors", () => {
    expect(explainError({ code: "SIGN_DECLINED", message: "user declined" }).message).toMatch(/Firma rechazada/);
    expect(explainError({ code: 2, info: "User declined to sign" }).message).toMatch(/Firma rechazada/);
    expect(explainError({ code: -3, info: "Refused" }).message).toMatch(/rechazó la conexión/);
    expect(explainError(new Error("Insufficient funds to fully fund the transaction (lovelace: need 5, wallet has 1)")).message).toMatch(/Fondos insuficientes/);
    expect(explainError(new Error("The wallet has no UTxOs")).message).toMatch(/faucet/);
    expect(explainError({ code: "NETWORK_MISMATCH", message: "network mismatch" }).message).toMatch(/Red equivocada/);
    expect(explainError(new Error("OutsideValidityIntervalUTxO")).message).toMatch(/expiró/);
    expect(explainError(new Error("Too close to end_time to cancel early")).message).toMatch(/60 s/);
    expect(explainError(new Error("whatever")).message).toMatch(/inesperado/);
  });
  it("reads nested causes", () => {
    const e = { message: "submit failed", cause: { message: "BadInputsUTxO" } };
    expect(explainError(e).message).toMatch(/ya se gastaron/);
  });

  it("explains wallet timeouts (sync, collateral, signing)", () => {
    expect(explainError(new Error("WALLET_TIMEOUT: the wallet did not answer getUtxos within 60 s")).message).toMatch(/sincronizar/);
    expect(explainError(new Error("WALLET_TIMEOUT: the wallet did not answer getCollateral within 120 s")).message).toMatch(/Colateral/);
    expect(explainError(new Error("WALLET_TIMEOUT: the wallet did not answer signTx within 900 s")).message).toMatch(/firma/);
    expect(explainError(new Error("WALLET_TIMEOUT: the wallet did not answer submitTx within 120 s")).message).toMatch(/refresca/);
  });
});
