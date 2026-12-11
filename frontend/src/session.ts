import { BlockfrostProvider, type BuiltTx, type UTxO } from "@meshsdk/core";
import { scriptsFromBlueprint, StreamflowContract, type Blueprint, type ProtocolScripts } from "mi-proyecto-off-chain";

import { waitForConfirmation, type ChainReader, type WaitStage } from "./chain";
import { checkBlueprint, type AppConfig, type BlueprintCheck } from "./config";
import { walletOutRefs, type ConnectedWallet } from "./wallet";

// Wiring: Blockfrost (preprod) + the browser wallet + the off-chain
// StreamflowContract. All transaction logic is the off-chain library's.

export function loadBlueprintScripts(blueprint: Blueprint | null, expectedStreamHash: string): { scripts: ProtocolScripts | null; check: BlueprintCheck } {
  if (blueprint === null) return { scripts: null, check: checkBlueprint(null, null, expectedStreamHash) };
  try {
    const scripts = scriptsFromBlueprint(blueprint);
    return { scripts, check: checkBlueprint(scripts.stream.hash, null, expectedStreamHash) };
  } catch (e) {
    return { scripts: null, check: checkBlueprint(null, (e as Error).message, expectedStreamHash) };
  }
}

export function createProvider(cfg: AppConfig): BlockfrostProvider {
  return new BlockfrostProvider(cfg.blockfrostProjectId);
}

/** The deployed reference script UTxO (must hold the blueprint's stream script). */
export async function fetchReference(p: Pick<ChainReader, "fetchUTxOs">, ref: AppConfig["streamReference"], streamHash: string): Promise<UTxO> {
  const utxos = await p.fetchUTxOs(ref.txHash, ref.outputIndex);
  const u = utxos.find((x) => x.input.outputIndex === ref.outputIndex);
  if (!u) throw new Error("No se encontró en preprod el UTxO del reference script (VITE_STREAM_REFERENCE_UTXO).");
  if (u.output.scriptHash !== streamHash) {
    throw new Error("El reference script de preprod no es el validador stream del blueprint (hash distinto).");
  }
  return u;
}

export function createContract(opts: {
  cfg: AppConfig;
  provider: BlockfrostProvider;
  scripts: ProtocolScripts;
  wallet: ConnectedWallet;
  reference: UTxO;
}): StreamflowContract {
  return new StreamflowContract({
    provider: opts.provider,
    network: "preprod",
    wallet: opts.wallet.api,
    fee: opts.cfg.fee,
    streamReference: opts.reference,
    scripts: opts.scripts,
    tusdUnit: opts.cfg.tusdUnit,
  });
}

/** Addresses to watch after a tx: change and script outputs (what the next screen reads). */
export function addressesToWatch(built: Pick<BuiltTx, "outputs" | "change">, scriptAddresses: readonly string[]): string[] {
  const set = new Set<string>();
  for (const c of built.change) set.add(c.address);
  for (const o of built.outputs) if (scriptAddresses.includes(o.address)) set.add(o.address);
  return [...set];
}

export type SendProgress = "signing" | "submitting" | WaitStage;

/**
 * Sign with the wallet, submit through Blockfrost and wait until the change
 * is visible to Blockfrost AND to the wallet. Returns the tx hash; `onHash`
 * gets it as soon as it is submitted (so the explorer link shows while waiting).
 */
export async function signSubmitAndWait(
  built: BuiltTx,
  ctx: { provider: ChainReader; wallet: ConnectedWallet; scriptAddresses: string[] },
  onProgress: (p: SendProgress) => void,
  onHash: (h: string) => void,
): Promise<string> {
  onProgress("signing");
  await built.sign();
  onProgress("submitting");
  await built.submit();
  onHash(built.txHash);
  onProgress("submitted");
  await waitForConfirmation(ctx.provider, built.txHash, {
    watchAddresses: addressesToWatch(built, ctx.scriptAddresses),
    spentByWallet: built.inputs.map((i) => `${i.txHash}#${i.outputIndex}`),
    walletOutRefs: () => walletOutRefs(ctx.wallet.api),
    onStage: (s) => onProgress(s),
  });
  onProgress("wallet-synced");
  return built.txHash;
}
