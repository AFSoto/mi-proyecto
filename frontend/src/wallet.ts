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

/** Ask the wallet for access and read what the app needs. */
export async function connectWallet(cardano: Record<string, unknown> | undefined, key: string): Promise<ConnectedWallet> {
  const w = cardano?.[key] as InjectedWallet | undefined;
  if (!w || typeof w.enable !== "function") throw new Error("WALLET_NOT_FOUND");
  const api = (await (w.enable as () => Promise<WalletApi>)()) as WalletApi;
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
