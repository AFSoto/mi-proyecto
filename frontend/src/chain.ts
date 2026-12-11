import type { UTxO } from "@meshsdk/core";

// Chain clock and confirmation waits. Lessons from the preprod deployment:
// - Blockfrost indexes a transaction before the address index shows it, so
//   after a submit we wait for the tx AND for the addresses to reflect it
//   (and for the wallet to stop offering the spent UTxOs) before the next
//   action or a refresh;
// - the local clock ran ~11-13 s ahead of the last block, so transactions use
//   the chain tip: Claim/Recover lower bound = min(local, tip) (never ahead of
//   the ledger), CancelEarly upper bound from max(local, tip).

/** The part of a provider used here (BlockfrostProvider satisfies it). */
export type ChainReader = {
  fetchLatestBlock(): Promise<{ time: number }>;
  fetchUTxOs(hash: string, index?: number): Promise<UTxO[]>;
  fetchAddressUTxOs(address: string): Promise<UTxO[]>;
};

/** Time of the latest block, POSIX ms. */
export async function chainTipMs(p: Pick<ChainReader, "fetchLatestBlock">): Promise<number> {
  const b = await p.fetchLatestBlock();
  const t = Number(b?.time);
  if (!Number.isFinite(t) || t <= 0) throw new Error("Blockfrost no devolvió el último bloque");
  return t * 1000;
}

/** "Now" for a lower bound (Claim, Recover): never ahead of the chain. */
export const nowForLowerBound = (local: number, tip: number) => Math.min(local, tip);
/** "Now" for CancelEarly's upper bound: the later clock, so the window is not already short. */
export const nowForUpperBound = (local: number, tip: number) => Math.max(local, tip);

export type WaitStage = "submitted" | "in-block" | "indexed" | "wallet-synced";

export type WaitOptions = {
  /** Addresses whose UTxO set must show an output of the tx. */
  watchAddresses?: string[];
  /** Wallet UTxOs this tx spent ("txHash#index"); waits until the wallet stops reporting them. */
  spentByWallet?: string[];
  /** Current wallet UTxOs ("txHash#index"). */
  walletOutRefs?: () => Promise<Set<string>>;
  onStage?: (stage: WaitStage, attempt: number) => void;
  timeoutMs?: number;
  /** First poll interval; grows by 1.5x up to `maxPollMs`. */
  pollMs?: number;
  maxPollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  signal?: AbortSignal;
};

export class ConfirmTimeoutError extends Error {
  constructor(
    readonly txHash: string,
    readonly stage: WaitStage,
  ) {
    super(`CONFIRM_TIMEOUT: transaction ${txHash} not confirmed (last stage: ${stage})`);
    this.name = "ConfirmTimeoutError";
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Wait until a submitted tx is in a block, the watched addresses show one of
 * its outputs and the wallet no longer reports the UTxOs it spent. Errors of
 * single polls (404 while not indexed, 429, network) are retried.
 */
export async function waitForConfirmation(p: ChainReader, txHash: string, opts: WaitOptions = {}): Promise<WaitStage> {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.timeoutMs ?? 15 * 60_000);
  let poll = opts.pollMs ?? 5_000;
  const maxPoll = opts.maxPollMs ?? 15_000;
  let stage: WaitStage = "submitted";
  let attempt = 0;
  const pending = new Set(opts.watchAddresses ?? []);

  while (now() < deadline) {
    if (opts.signal?.aborted) throw new Error("ABORTED");
    attempt++;
    try {
      if (stage === "submitted") {
        const outs = await p.fetchUTxOs(txHash);
        if (outs.length > 0) stage = "in-block";
      }
      if (stage === "in-block") {
        for (const a of [...pending]) {
          const utxos = await p.fetchAddressUTxOs(a);
          if (utxos.some((u) => u.input.txHash === txHash)) pending.delete(a);
        }
        if (pending.size === 0) stage = "indexed";
      }
      if (stage === "indexed") {
        if (!opts.walletOutRefs || !opts.spentByWallet?.length) return (stage = "wallet-synced");
        const refs = await opts.walletOutRefs();
        if (!opts.spentByWallet.some((r) => refs.has(r))) return (stage = "wallet-synced");
      }
    } catch {
      // not indexed yet (404), rate limit or network: retry
    }
    opts.onStage?.(stage, attempt);
    await sleep(poll);
    poll = Math.min(maxPoll, Math.round(poll * 1.5));
  }
  throw new ConfirmTimeoutError(txHash, stage);
}
