import { beforeAll, describe, expect, it } from "vitest";
import { paymentCredentialOf } from "mi-proyecto-off-chain";

import { checkNetwork, connectWallet, detectWallets, hasCredential, readWallet, subscribeWalletActivity, toBech32, uniqueCredentials, withTimeouts, WalletTimeoutError, type WalletApi } from "./wallet";
import { enterpriseOf, freshAddress, toHex } from "./test/fixtures";

const ICON = "data:image/png;base64,iVBORw0KGgo=";
let a = "";
let b = "";
beforeAll(async () => {
  a = await freshAddress();
  b = await freshAddress();
});

describe("detectWallets", () => {
  it("lists CIP-30 wallets, Lace and Eternl first, and sanitizes icons and names", () => {
    const enable = async () => ({});
    const found = detectWallets({
      nami: { name: "Nami", icon: ICON, enable },
      eternl: { name: "eternl", icon: ICON, enable },
      lace: { name: "lace", icon: "javascript:alert(1)", enable },
      notAWallet: { name: "x" },
      "bad key!": { name: "Evil", enable },
      long: { name: "N".repeat(500), enable, icon: "data:image/svg+xml;base64,PHN2Zz4=" },
    });
    expect(found.map((w) => w.key)).toEqual(["lace", "eternl", "nami", "long"]);
    expect(found[0]!.icon).toBeNull();
    expect(found[1]!.icon).toBe(ICON);
    expect(found[3]!.name).toHaveLength(40);
  });
  it("handles no window.cardano", () => {
    expect(detectWallets(undefined)).toEqual([]);
  });
});

describe("network", () => {
  it("only networkId 0 (preprod) is accepted", () => {
    expect(checkNetwork(0).ok).toBe(true);
    const m = checkNetwork(1);
    expect(m.ok).toBe(false);
    expect(!m.ok && m.message).toMatch(/MAINNET/);
    expect(checkNetwork(7).ok).toBe(false);
  });
});

describe("addresses and credentials", () => {
  it("converts CIP-30 hex addresses", () => {
    expect(toBech32(toHex(a))).toBe(a);
    expect(toBech32(a)).toBe(a);
  });
  it("collects unique payment credentials (base and enterprise share one)", () => {
    const creds = uniqueCredentials([a, enterpriseOf(a), toHex(b), "garbage"]);
    expect(creds).toHaveLength(2);
    expect(hasCredential(creds, paymentCredentialOf(b))).toBe(true);
  });
  it("reads a mocked CIP-30 api", async () => {
    const api = {
      getNetworkId: async () => 0,
      getChangeAddress: async () => toHex(a),
      getUsedAddresses: async () => [toHex(b)],
      getUnusedAddresses: async () => {
        throw new Error("not supported");
      },
      getUtxos: async () => [],
      signTx: async () => "",
    } satisfies WalletApi;
    const w = await readWallet("lace", "Lace", api);
    expect(w.changeAddress).toBe(a);
    expect(w.networkId).toBe(0);
    expect(w.credentials).toHaveLength(2);
    await expect(connectWallet({}, "lace")).rejects.toThrow("WALLET_NOT_FOUND");
    const conn = await connectWallet({ lace: { name: "Lace", enable: async () => api } }, "lace");
    expect(conn.name).toBe("Lace");
  });
});

describe("withTimeouts", () => {
  it("passes answers through and keeps `this`", async () => {
    const api = { tag: "lace", async getNetworkId(this: { tag: string }) { return this.tag === "lace" ? 0 : 9; } };
    const w = withTimeouts(api as unknown as WalletApi);
    await expect(w.getNetworkId()).resolves.toBe(0);
  });

  it("rejects with WalletTimeoutError when the wallet never answers (Lace still syncing)", async () => {
    const never = () => new Promise<never>(() => {});
    const w = withTimeouts({ getUtxos: never, getNetworkId: async () => 0 } as unknown as WalletApi, {}, 30);
    const err = await w.getUtxos().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletTimeoutError);
    expect((err as WalletTimeoutError).method).toBe("getUtxos");
    expect(String((err as Error).message)).toContain("WALLET_TIMEOUT");
  });

  it("passes wallet errors through unchanged", async () => {
    const w = withTimeouts({ signTx: async () => { throw Object.assign(new Error("user declined"), { code: 2 }); } } as unknown as WalletApi);
    await expect(w.signTx("00")).rejects.toThrow("user declined");
  });

  it("wraps experimental.getCollateral too, and drops unknown members", async () => {
    const never = () => new Promise<never>(() => {});
    const w = withTimeouts({ experimental: { getCollateral: never }, evil: () => 1 } as unknown as WalletApi, {}, 30) as unknown as Record<string, any>;
    expect(w.evil).toBeUndefined();
    await expect(w.experimental.getCollateral()).rejects.toBeInstanceOf(WalletTimeoutError);
  });

  it("reports pending calls by method name", async () => {
    let release!: (v: string) => void;
    const w = withTimeouts({ getChangeAddress: () => new Promise<string>((r) => (release = r)) } as unknown as WalletApi);
    const seen: string[][] = [];
    const off = subscribeWalletActivity((a) => seen.push(a.pending));
    const p = w.getChangeAddress();
    await Promise.resolve(); // the wallet is called on the next microtask
    release("addr");
    await p;
    off();
    expect(seen[0]).toEqual(["getChangeAddress"]);
    expect(seen.at(-1)).toEqual([]);
  });
});
