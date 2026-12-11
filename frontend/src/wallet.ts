import { core, type Cip30WalletApi } from "@meshsdk/core";
import { paymentCredentialOf, type Credential } from "mi-proyecto-off-chain";

// CIP-30 wallets (Lace, Eternl, ... whatever the browser injects in
// window.cardano). The web never sees keys or seed phrases: it reads
// addresses and UTxOs and asks the wallet to sign.

/** What a wallet extension injects under window.cardano[key]. */
export type InjectedWallet = {
  name?: unknown;
  icon?: unknown;
  apiVersion?: unknown;
  enable?: unknown;
};

export type DetectedWallet = { key: string; name: string; icon: string | null };

/** The full CIP-30 api we use (a superset of what the tx builder needs). */
export type WalletApi = Cip30WalletApi & {
  getUsedAddresses?(): Promise<string[]>;
  getUnusedAddresses?(): Promise<string[]>;
  getRewardAddresses?(): Promise<string[]>;
};

const SAFE_ICON = /^data:image\/(png|svg\+xml|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/**
 * Wallets injected in `window.cardano` that look like CIP-30 (have `enable`).
 * Names are cut and icons kept only when they are a plain base64 data image.
 */
export function detectWallets(cardano: Record<string, unknown> | undefined): DetectedWallet[] {
  if (!cardano || typeof cardano !== "object") return [];
  const out: DetectedWallet[] = [];
  for (const [key, w] of Object.entries(cardano)) {
    if (!w || typeof w !== "object") continue;
    const iw = w as InjectedWallet;
    if (typeof iw.enable !== "function") continue;
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(key)) continue;
    const name = typeof iw.name === "string" && iw.name.trim() ? iw.name.trim().slice(0, 40) : key;
    const icon = typeof iw.icon === "string" && iw.icon.length < 200_000 && SAFE_ICON.test(iw.icon) ? iw.icon : null;
    if (out.some((o) => o.name.toLowerCase() === name.toLowerCase())) continue; // aliases (e.g. "lace" twice)
    out.push({ key, name, icon });
  }
  // Lace and Eternl first (the ones this project is tested with).
  const rank = (w: DetectedWallet) => (/lace/i.test(w.name) ? 0 : /eternl/i.test(w.name) ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export const PREPROD_NETWORK_ID = 0;

export type NetworkCheck = { ok: true } | { ok: false; message: string };

/** CIP-30 networkId 0 = a test network (preprod or preview), 1 = mainnet. */
export function checkNetwork(networkId: number): NetworkCheck {
  if (networkId === PREPROD_NETWORK_ID) return { ok: true };
  if (networkId === 1) {
    return {
      ok: false,
      message: "Tu billetera está en MAINNET. Esta web solo funciona en preprod: cambia la red de la billetera a Preprod y vuelve a conectar.",
    };
  }
  return { ok: false, message: `Red desconocida (networkId ${networkId}). Cambia la billetera a Preprod y vuelve a conectar.` };
}

/** Address from CIP-30 (hex or bech32) to bech32. */
export function toBech32(address: string): string {
  if (address.startsWith("addr")) return address;
  return core.Address.fromString(address)!.toBech32();
}

export type ConnectedWallet = {
  key: string;
  name: string;
  api: WalletApi;
  networkId: number;
  changeAddress: string;
  /** Payment credentials of every address the wallet reports (for "my streams"). */
  credentials: Credential[];
};

/** Payment credentials of a list of addresses, without duplicates. */
export function uniqueCredentials(addresses: readonly string[]): Credential[] {
  const out: Credential[] = [];
  for (const a of addresses) {
    try {
      const c = paymentCredentialOf(toBech32(a));
      if (!out.some((o) => o.kind === c.kind && o.hash === c.hash)) out.push(c);
    } catch {
      // stake/reward or unreadable addresses: skipped
    }
  }
  return out;
}

/**
 * A wallet call that got no answer in time. Lace, for example, does not answer
 * `getUtxos` until it has finished syncing, and asks the user to set collateral
 * on `getCollateral`: without a limit the web would wait forever, silently.
 */
export class WalletTimeoutError extends Error {
  constructor(readonly method: string, readonly ms: number) {
    super(`WALLET_TIMEOUT: the wallet did not answer ${method} within ${Math.round(ms / 1000)} s`);
    this.name = "WalletTimeoutError";
  }
}

/** Per-method limits: reads are quick; signing waits for the person to approve. */
export const WALLET_TIMEOUTS_MS: Record<string, number> = {
  signTx: 15 * 60_000,
  signData: 15 * 60_000,
  submitTx: 2 * 60_000,
  getCollateral: 2 * 60_000,
};
export const WALLET_READ_TIMEOUT_MS = 60_000;

const CIP30_METHODS = [
  "getNetworkId",
  "getChangeAddress",
  "getUtxos",
  "getCollateral",
  "getBalance",
  "getUsedAddresses",
  "getUnusedAddresses",
  "getRewardAddresses",
  "getExtensions",
  "signTx",
  "signData",
  "submitTx",
] as const;

/** Which wallet calls are waiting for an answer (method names only, no data). */
export type WalletActivity = { pending: string[] };
type ActivityListener = (a: WalletActivity) => void;
const pendingCalls = new Map<number, string>();
const listeners = new Set<ActivityListener>();
let callSeq = 0;
const emitActivity = () => {
  const a = { pending: [...pendingCalls.values()] };
  for (const l of listeners) l(a);
};
export function subscribeWalletActivity(listener: ActivityListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The same CIP-30 api with a time limit on every call. A call that does not
 * answer in time rejects with WalletTimeoutError (the late answer is ignored).
 * Calls keep their `this` (the original api object).
 */
export function withTimeouts(api: WalletApi, limits: Record<string, number> = WALLET_TIMEOUTS_MS, readMs = WALLET_READ_TIMEOUT_MS): WalletApi {
  const wrapped: Record<string, unknown> = {};
  const raw = api as unknown as Record<string, unknown>;
  for (const method of CIP30_METHODS) {
    const fn = raw[method];
    if (typeof fn !== "function") continue;
    const ms = limits[method] ?? readMs;
    wrapped[method] = (...args: unknown[]) => {
      const id = ++callSeq;
      const started = Date.now();
      pendingCalls.set(id, method);
      emitActivity();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new WalletTimeoutError(method, ms)), ms);
      });
      return Promise.race([Promise.resolve().then(() => (fn as (...a: unknown[]) => unknown).apply(api, args)), limit]).finally(() => {
        clearTimeout(timer);
        pendingCalls.delete(id);
        emitActivity();
        // Timing only (no arguments or answers): helps tell which call is slow.
        console.debug(`[wallet] ${method} ${Date.now() - started} ms`);
      });
    };
  }
  // Some wallets (older Lace) expose getCollateral only under `experimental`.
  const exp = raw.experimental as Record<string, unknown> | undefined;
  if (exp && typeof exp === "object" && typeof exp.getCollateral === "function") {
    const inner = withTimeouts({ getCollateral: (exp.getCollateral as (...a: unknown[]) => unknown).bind(exp) } as unknown as WalletApi, limits, readMs);
    wrapped.experimental = { getCollateral: (inner as unknown as Record<string, unknown>).getCollateral };
  }
  return wrapped as unknown as WalletApi;
}

/** Ask the wallet for access and read what the app needs. */
export async function connectWallet(cardano: Record<string, unknown> | undefined, key: string): Promise<ConnectedWallet> {
  const w = cardano?.[key] as InjectedWallet | undefined;
  if (!w || typeof w.enable !== "function") throw new Error("WALLET_NOT_FOUND");
  const api = withTimeouts((await (w.enable as () => Promise<WalletApi>)()) as WalletApi);
  return readWallet(key, typeof w.name === "string" ? w.name.slice(0, 40) : key, api);
}

export async function readWallet(key: string, name: string, api: WalletApi): Promise<ConnectedWallet> {
  const networkId = await api.getNetworkId();
  const changeAddress = toBech32(await api.getChangeAddress());
  const used = (await api.getUsedAddresses?.().catch(() => [])) ?? [];
  const unused = (await api.getUnusedAddresses?.().catch(() => [])) ?? [];
  const credentials = uniqueCredentials([changeAddress, ...used, ...unused]);
  return { key, name, api, networkId, changeAddress, credentials };
}

export function hasCredential(creds: readonly Credential[], c: Credential): boolean {
  return creds.some((x) => x.kind === c.kind && x.hash === c.hash);
}

/** OutRefs ("txHash#index") of the UTxOs the wallet reports (CBOR from CIP-30). */
export async function walletOutRefs(api: WalletApi): Promise<Set<string>> {
  const raw = (await api.getUtxos()) ?? [];
  const out = new Set<string>();
  for (const cbor of raw) {
    try {
      const u = core.TransactionUnspentOutput.fromCbor(core.HexBlob(cbor));
      out.add(`${u.input().transactionId()}#${u.input().index()}`);
    } catch {
      // ignore an undecodable entry
    }
  }
  return out;
}
