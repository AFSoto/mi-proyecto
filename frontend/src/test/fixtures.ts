import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { core, MeshWallet } from "@meshsdk/core";
import type { Blueprint } from "mi-proyecto-off-chain";

/** A fresh, offline test address (base, key payment credential). */
export async function freshAddress(): Promise<string> {
  const w = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  await w.init();
  return w.getChangeAddress();
}

/** Same payment key, no stake part (an "enterprise" address). */
export function enterpriseOf(base: string): string {
  const addr = core.Address.fromBech32(base);
  const pay = addr.asBase()!.getPaymentCredential();
  return core.EnterpriseAddress.fromCredentials(0, pay).toAddress().toBech32();
}

export const toHex = (bech32: string) => core.Address.fromBech32(bech32).toBytes() as string;

/** The project's blueprint when it was built (tests depending on it skip otherwise). */
export function readBlueprint(): Blueprint | null {
  const p = resolve(__dirname, "..", "..", "..", "blueprint", "plutus.json");
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf-8")) as Blueprint) : null;
}
