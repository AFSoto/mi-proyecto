// Remembers, in this browser only, the worker's full address used when a
// stream was created (keyed by seal name), to prefill the CancelEarly payout
// address. It is PUBLIC data (an address); nothing secret is ever stored.

const KEY = "streamflow:beneficiaryBySeal";
const MAX = 200;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function read(store: StorageLike): Record<string, string> {
  try {
    const v = JSON.parse(store.getItem(KEY) ?? "{}") as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, string> = {};
    for (const [k, a] of Object.entries(v)) {
      if (/^[0-9a-f]{64}$/.test(k) && typeof a === "string" && /^addr_test1[02-9ac-hj-np-z]{20,200}$/.test(a)) out[k] = a;
    }
    return out;
  } catch {
    return {};
  }
}

export function rememberBeneficiary(store: StorageLike | undefined, sealName: string, address: string): void {
  if (!store) return;
  const all = read(store);
  all[sealName] = address;
  const entries = Object.entries(all).slice(-MAX);
  try {
    store.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // storage full or disabled: the address can be typed again
  }
}

export function recallBeneficiary(store: StorageLike | undefined, sealName: string): string {
  return store ? (read(store)[sealName] ?? "") : "";
}

export const browserStorage = (): StorageLike | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};
