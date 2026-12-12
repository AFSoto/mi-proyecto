import { useCallback, useEffect, useMemo, useState } from "react";
import blueprint from "virtual:blueprint";
import type { BlockfrostProvider, BuiltTx } from "@meshsdk/core";
import type { StreamflowContract } from "mi-proyecto-off-chain";

import { chainTipMs } from "./chain";
import { resolveConfig, EXPLORER_TX, type AppConfig } from "./config";
import { explainError } from "./errors";
import { shorten } from "./format";
import { createContract, createProvider, fetchReference, loadBlueprintScripts, signSubmitAndWait, type SendProgress } from "./session";
import { checkNetwork, connectWallet, detectWallets, subscribeWalletActivity, type ConnectedWallet, type DetectedWallet } from "./wallet";
import { CreatePanel } from "./ui/CreatePanel";
import { ContractsPanel } from "./ui/ContractsPanel";
import { ErrorBox } from "./ui/common";
import { Brand } from "./ui/Logo";
import { LANDING_HASH } from "./route";

export type AppCtx = {
  cfg: AppConfig;
  provider: BlockfrostProvider;
  contract: StreamflowContract;
  wallet: ConnectedWallet;
  /** True while a transaction is being signed / confirmed: every action is disabled. */
  busy: boolean;
  /** Time of the latest block (POSIX ms). */
  tip: () => Promise<number>;
  /** Sign, submit and wait for confirmation; then refresh "my contracts". */
  send: (built: BuiltTx, what: string, after?: (txHash: string) => void) => Promise<boolean>;
  showError: (e: unknown) => void;
  refreshKey: number;
};

type TxState = { what: string; progress: SendProgress; txHash?: string; done?: boolean; failed?: boolean };

const PROGRESS_TEXT: Record<SendProgress, string> = {
  signing: "Esperando tu firma en la billetera…",
  submitting: "Enviando a la red…",
  submitted: "Enviada. Esperando confirmación (un bloque tarda ~20 s)…",
  "in-block": "En un bloque. Esperando a que Blockfrost la indexe…",
  indexed: "Indexada. Esperando a que tu billetera la refleje…",
  "wallet-synced": "Confirmada.",
};

const cardano = () => (window as unknown as { cardano?: Record<string, unknown> }).cardano;

export function App() {
  const configResult = useMemo(() => resolveConfig(import.meta.env as unknown as Record<string, string>), []);
  const bp = useMemo(
    () => loadBlueprintScripts(blueprint, configResult.ok ? configResult.config.streamScriptHash : ""),
    [configResult],
  );
  const [wallets, setWallets] = useState<DetectedWallet[]>([]);
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [contract, setContract] = useState<StreamflowContract | null>(null);
  const [netError, setNetError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<{ message: string; detail: string } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [tx, setTx] = useState<TxState | null>(null);
  const [tab, setTab] = useState<"create" | "mine">("mine");
  // Wallet calls waiting for more than 3 s (e.g. Lace still syncing): shown so
  // the screen never looks stuck without a reason.
  const [slowWallet, setSlowWallet] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeWalletActivity(({ pending }) => {
      clearTimeout(timer);
      if (pending.length === 0) return setSlowWallet(null);
      const method = pending[0]!;
      timer = setTimeout(() => setSlowWallet(method), 3000);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, []);
  const [refreshKey, setRefreshKey] = useState(0);

  const cfg = configResult.ok ? configResult.config : null;
  const provider = useMemo(() => (cfg ? createProvider(cfg) : null), [cfg]);
  const secrets = useMemo(() => (cfg ? [cfg.blockfrostProjectId] : []), [cfg]);
  const showError = useCallback((e: unknown) => setError(explainError(e, secrets)), [secrets]);

  // Extensions inject window.cardano shortly after load: look a few times.
  useEffect(() => {
    const look = () => setWallets(detectWallets(cardano()));
    look();
    const t1 = setTimeout(look, 500);
    const t2 = setTimeout(look, 2000);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  const tip = useCallback(async () => chainTipMs(provider!), [provider]);

  async function connect(key: string) {
    if (!cfg || !provider || !bp.scripts || !bp.check.ok) return;
    setError(null);
    setNetError(null);
    setNotes([]);
    setConnecting(true);
    setWallet(null);
    setContract(null);
    try {
      const w = await connectWallet(cardano(), key);
      setWallet(w);
      const net = checkNetwork(w.networkId);
      if (!net.ok) {
        setNetError(net.message);
        return;
      }
      if (!w.changeAddress.startsWith("addr_test1")) {
        setNetError("La billetera devolvió una dirección de mainnet. Cambia la red a Preprod y vuelve a conectar.");
        return;
      }
      const reference = await fetchReference(provider, cfg.streamReference, bp.check.streamHash);
      setContract(createContract({ cfg, provider, scripts: bp.scripts, wallet: w, reference }));
      // Hints: clock skew and a wallet on preview (networkId 0 too).
      const n: string[] = [];
      try {
        const skew = Math.round((Date.now() - (await chainTipMs(provider))) / 1000);
        if (Math.abs(skew) > 60) n.push(`Tu reloj difiere ${skew} s del último bloque. Las transacciones usan el tiempo de la cadena.`);
      } catch {
        /* informative only */
      }
      try {
        const utxos = (await w.api.getUtxos()) ?? [];
        if (utxos.length === 0) n.push("Tu billetera no tiene fondos en preprod: pide tADA en el faucet (enlace abajo).");
        else {
          const own = await provider.fetchAddressUTxOs(w.changeAddress).catch(() => null);
          if (own && own.length === 0) n.push("Blockfrost (preprod) no ve fondos en tu dirección: ¿tu billetera está en Preview en vez de Preprod?");
        }
      } catch {
        /* informative only */
      }
      setNotes(n);
      setTab("mine");
    } catch (e) {
      showError(e);
    } finally {
      setConnecting(false);
    }
  }

  function disconnect() {
    setWallet(null);
    setContract(null);
    setNetError(null);
    setNotes([]);
  }

  const send = useCallback(
    async (built: BuiltTx, what: string, after?: (txHash: string) => void) => {
      if (!wallet || !provider || !contract) return false;
      setError(null);
      setTx({ what, progress: "signing" });
      try {
        await signSubmitAndWait(
          built,
          { provider, wallet, scriptAddresses: [contract.streamAddress, contract.vestingAddress] },
          (progress) => setTx((t) => (t ? { ...t, progress } : t)),
          (txHash) => {
            setTx((t) => (t ? { ...t, txHash } : t));
            after?.(txHash);
          },
        );
        setTx((t) => (t ? { ...t, progress: "wallet-synced", done: true } : t));
        setRefreshKey((k) => k + 1);
        return true;
      } catch (e) {
        setTx((t) => (t ? { ...t, failed: true } : t));
        showError(e);
        setRefreshKey((k) => k + 1);
        return false;
      }
    },
    [wallet, provider, contract, showError],
  );

  const busy = connecting || (tx !== null && !tx.done && !tx.failed);
  const ctx: AppCtx | null =
    cfg && provider && contract && wallet ? { cfg, provider, contract, wallet, busy, tip, send, showError, refreshKey } : null;

  return (
    <div className="app-shell">
      <a
        className="skip-link"
        href="#app-main"
        onClick={(e) => {
          // A plain hash link would leave the "#/app" route.
          e.preventDefault();
          document.getElementById("app-main")?.focus();
        }}
      >
        Saltar al contenido
      </a>
      <header className="app-header">
        <div className="container app-header-inner">
          <Brand href={LANDING_HASH} />
          <span className="pill pill-net" title="Red de prueba de Cardano">
            <span className="dot" aria-hidden="true" /> preprod
          </span>
          <a className="app-back" href={LANDING_HASH}>
            ← Inicio
          </a>
        </div>
      </header>
      <main className="page" id="app-main" tabIndex={-1}>
        <div className="app-intro">
          <h1>Tus pagos en flujo</h1>
          <p className="muted">Pagos por segundo y vesting por tramos en Cardano · red de prueba <b>preprod</b></p>
        </div>

        {!configResult.ok && (
          <section className="card error">
            <h2>Falta configuración</h2>
            <ul>
              {configResult.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </section>
        )}
        {configResult.ok && !bp.check.ok && (
          <section className="card error">
            <h2>Blueprint</h2>
            <p>{bp.check.message}</p>
          </section>
        )}

        {cfg && bp.check.ok && (
          <section className="card">
            <h2>
              <span className="step-badge" aria-hidden="true">1</span> Billetera
            </h2>
            {!wallet && (
              <>
                {wallets.length === 0 && (
                  <p>
                    No se detectó ninguna billetera CIP-30. Instala <b>Lace</b> o <b>Eternl</b>, ponla en <b>Preprod</b> y recarga la página.{" "}
                    <button className="link" onClick={() => setWallets(detectWallets(cardano()))}>
                      Buscar de nuevo
                    </button>
                  </p>
                )}
                <div className="row">
                  {wallets.map((w) => (
                    <button key={w.key} className="wallet-btn" disabled={connecting} onClick={() => connect(w.key)}>
                      {w.icon && <img src={w.icon} alt="" width={20} height={20} />} Conectar {w.name}
                    </button>
                  ))}
                </div>
                {connecting && (
                  <p className="muted loading-line" role="status">
                    <span className="spinner" aria-hidden="true" /> Conectando… acepta el acceso en la billetera.
                  </p>
                )}
              </>
            )}
            {wallet && (
              <div>
                <p className="wallet-line">
                  <b>{wallet.name}</b> · red:{" "}
                  {wallet.networkId === 0 ? <span className="ok">Preprod (networkId 0)</span> : <span className="bad">networkId {wallet.networkId}</span>}{" "}
                  · <span className="mono" title={wallet.changeAddress}>{shorten(wallet.changeAddress, 16, 8)}</span>{" "}
                  <button className="link" disabled={busy} onClick={disconnect}>
                    Desconectar
                  </button>
                </p>
                {netError && <p className="banner bad">{netError}</p>}
                {notes.map((n) => (
                  <p key={n} className="banner warn">
                    {n}
                  </p>
                ))}
              </div>
            )}
          </section>
        )}

        {slowWallet && (
          <p className="banner warn loading-line" role="status">
            <span className="spinner" aria-hidden="true" />
            {slowWallet === "signTx"
              ? "Esperando tu firma en la billetera. Revisa la ventana de Lace/Eternl."
              : `Esperando respuesta de la billetera (${slowWallet})… Abre Lace/Eternl: puede estar sincronizando o pidiendo una confirmación.`}
          </p>
        )}

        {error && <ErrorBox error={error} onClose={() => setError(null)} />}

        {tx && (
          <section className={`card ${tx.failed ? "error" : tx.done ? "success" : "pending"}`} role="status" aria-live="polite">
            <p className="loading-line">
              {!tx.done && !tx.failed && <span className="spinner" aria-hidden="true" />}
              <span>
                <b>{tx.what}</b>: {tx.failed ? "no se completó." : PROGRESS_TEXT[tx.progress]}
              </span>
            </p>
            {tx.txHash && (
              <p>
                Transacción:{" "}
                <a href={EXPLORER_TX + tx.txHash} target="_blank" rel="noopener noreferrer" className="mono">
                  {shorten(tx.txHash, 12, 8)}
                </a>{" "}
                (Cardanoscan preprod)
              </p>
            )}
            {(tx.done || tx.failed) && (
              <button className="link" onClick={() => setTx(null)}>
                Cerrar
              </button>
            )}
          </section>
        )}

        {ctx && (
          <>
            <nav className="tabs" aria-label="Secciones de la app">
              <button className={tab === "mine" ? "active" : ""} aria-pressed={tab === "mine"} onClick={() => setTab("mine")}>
                Mis contratos
              </button>
              <button className={tab === "create" ? "active" : ""} aria-pressed={tab === "create"} onClick={() => setTab("create")}>
                Crear
              </button>
            </nav>
            {tab === "create" ? <CreatePanel ctx={ctx} onCreated={() => setTab("mine")} /> : <ContractsPanel ctx={ctx} />}
          </>
        )}

      </main>
      <footer className="app-footer muted">
        <div className="container">
          <p>
            ¿Sin tADA? Faucet oficial:{" "}
            <a href="https://docs.cardano.org/cardano-testnets/tools/faucet" target="_blank" rel="noopener noreferrer">
              docs.cardano.org/cardano-testnets/tools/faucet
            </a>{" "}
            (elige Preprod). Esta web nunca pide tu frase semilla: solo firma con tu billetera.
          </p>
        </div>
      </footer>
    </div>
  );
}
