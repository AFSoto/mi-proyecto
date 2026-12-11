import type { UTxO } from "@meshsdk/core";
import { describe, expect, it, vi } from "vitest";

import { chainTipMs, ConfirmTimeoutError, nowForLowerBound, nowForUpperBound, waitForConfirmation, type ChainReader } from "./chain";

const TX = "aa".repeat(32);
const u = (txHash: string, address = "addr_test1x"): UTxO => ({
  input: { txHash, outputIndex: 0 },
  output: { address, amount: [{ unit: "lovelace", quantity: "1" }] },
});

/** A fake clock + sleep: no real waiting, no network. */
function fakeTime() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe("clock rules", () => {
  it("claim uses min(local, tip); cancel uses max(local, tip)", () => {
    expect(nowForLowerBound(1_012_000, 1_000_000)).toBe(1_000_000);
    expect(nowForUpperBound(1_012_000, 1_000_000)).toBe(1_012_000);
  });
  it("reads the tip in ms", async () => {
    expect(await chainTipMs({ fetchLatestBlock: async () => ({ time: 1_700_000_000 }) })).toBe(1_700_000_000_000);
    await expect(chainTipMs({ fetchLatestBlock: async () => ({ time: NaN }) })).rejects.toThrow();
  });
});

describe("waitForConfirmation", () => {
  it("waits for the tx, then the address index, then the wallet", async () => {
    let txPolls = 0;
    let addrPolls = 0;
    let walletPolls = 0;
    const p: ChainReader = {
      fetchLatestBlock: async () => ({ time: 0 }),
      // 404 twice (not indexed yet), then found
      fetchUTxOs: async () => {
        if (++txPolls < 3) throw new Error("404 not found");
        return [u(TX)];
      },
      // the address index lags one more poll
      fetchAddressUTxOs: async () => (++addrPolls < 2 ? [u("bb".repeat(32))] : [u(TX)]),
    };
    const stages: string[] = [];
    const { now, sleep } = fakeTime();
    const r = await waitForConfirmation(p, TX, {
      watchAddresses: ["addr_test1change"],
      spentByWallet: ["cc".repeat(32) + "#1"],
      walletOutRefs: async () => (++walletPolls < 2 ? new Set(["cc".repeat(32) + "#1"]) : new Set()),
      onStage: (s) => stages.push(s),
      now,
      sleep,
    });
    expect(r).toBe("wallet-synced");
    expect(txPolls).toBe(3);
    expect(addrPolls).toBe(2);
    expect(walletPolls).toBe(2);
    expect(stages).toContain("in-block");
    expect(stages).toContain("indexed");
  });

  it("times out with a clear error, never resolving early", async () => {
    const p: ChainReader = {
      fetchLatestBlock: async () => ({ time: 0 }),
      fetchUTxOs: async () => [],
      fetchAddressUTxOs: async () => [],
    };
    const { now, sleep } = fakeTime();
    const err = await waitForConfirmation(p, TX, { timeoutMs: 60_000, now, sleep }).catch((e) => e);
    expect(err).toBeInstanceOf(ConfirmTimeoutError);
    expect((err as ConfirmTimeoutError).stage).toBe("submitted");
  });

  it("backs off between polls", async () => {
    const p: ChainReader = {
      fetchLatestBlock: async () => ({ time: 0 }),
      fetchUTxOs: async () => [],
      fetchAddressUTxOs: async () => [],
    };
    const sleeps: number[] = [];
    let t = 0;
    await waitForConfirmation(p, TX, {
      timeoutMs: 100_000,
      pollMs: 4_000,
      maxPollMs: 10_000,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    }).catch(() => undefined);
    expect(sleeps.slice(0, 4)).toEqual([4_000, 6_000, 9_000, 10_000]);
  });

  it("retries on rate limits and network errors", async () => {
    const fetchUTxOs = vi.fn().mockRejectedValueOnce(new Error("429")).mockRejectedValueOnce(new Error("Failed to fetch")).mockResolvedValue([u(TX)]);
    const { now, sleep } = fakeTime();
    const r = await waitForConfirmation({ fetchLatestBlock: async () => ({ time: 0 }), fetchUTxOs, fetchAddressUTxOs: async () => [] }, TX, { now, sleep });
    expect(r).toBe("wallet-synced");
    expect(fetchUTxOs).toHaveBeenCalledTimes(3);
  });
});
