import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  type NetworkInput,
  type UTxO,
  YaciProvider,
} from "@meshsdk/core";

import { parsePlatformFee, type PlatformFee } from "./fee.js";
import { StreamflowContract } from "./streamflow.js";
import { TUSD_NAME_HEX } from "./tusd.js";

// Node-only helpers: configuration from .env files and provider/wallet
// wiring. Frontends import the package root and bring a CIP-30 wallet.
//
// Where each key is read from (AGENTS.md golden rule 3):
//   • Connection (INDEXER_URL, YACI_ADMIN_URL): process env, then the shared
//     root ../.env ONLY. It is written by whichever component provisions a
//     local endpoint (the devnet's `just dev`); this code never names that
//     tool, it reacts to the key being present.
//   • Off-chain settings and secrets (MNEMONIC, BLOCKFROST_PROJECT_ID,
//     DEMETER_API_KEY, PLATFORM_FEE_*, STREAM_REFERENCE_UTXO, CARDANO_NETWORK
//     override): process env, then off-chain/.env.local, then off-chain/.env
//     (both gitignored; see .env.example). CARDANO_NETWORK falls back to ../.env.

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

const here = dirname(fileURLToPath(import.meta.url));
/** off-chain/ (this file is in src/ or dist/). */
export const OFFCHAIN_DIR = resolve(here, "..");
export const ROOT_ENV = resolve(OFFCHAIN_DIR, "..", ".env");
const LOCAL_ENVS = [resolve(OFFCHAIN_DIR, ".env.local"), resolve(OFFCHAIN_DIR, ".env")];

function readEnvFile(path: string): Record<string, string> {
  return existsSync(path) ? parseDotenv(readFileSync(path)) : {};
}

/** An endpoint we accept: HTTPS anywhere, or plain HTTP only on this machine. */
export function isAllowedEndpoint(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; projectId: string }
  | { kind: "blockfrost-url"; url: string };

export type OffchainEnv = {
  network: Network;
  networkId: 0 | 1;
  provider?: ProviderConfig;
  mnemonic?: string[];
  fee: PlatformFee | null;
  /** "txHash#index" of the deployed stream reference script. */
  streamReference?: string;
  /** The genuine tUSD unit of this environment (from TUSD_POLICY_ID). */
  tusdUnit?: string;
};

export type EnvResult = { ok: true; env: OffchainEnv; missing: string[] } | { ok: false; missing: string[] };

/**
 * Resolve the configuration. `missing` lists what is needed to submit
 * transactions; `ok` is false only for invalid values.
 */
export function loadEnv(
  sources: { process?: NodeJS.ProcessEnv; root?: Record<string, string>; local?: Record<string, string> } = {},
  opts: { mnemonicKey?: string } = {},
): EnvResult {
  const proc = sources.process ?? process.env;
  const root = sources.root ?? readEnvFile(ROOT_ENV);
  const local = sources.local ?? Object.assign({}, ...LOCAL_ENVS.slice().reverse().map(readEnvFile));
  const conn = (k: string) => (proc[k] ?? root[k] ?? "").trim();
  const own = (k: string) => (proc[k] ?? local[k] ?? "").trim();

  const missing: string[] = [];
  const network = (own("CARDANO_NETWORK") || conn("CARDANO_NETWORK") || "preprod") as Network;
  if (!(network in NETWORK_IDS)) return { ok: false, missing: ["CARDANO_NETWORK (preview | preprod | mainnet)"] };
  const networkId = NETWORK_IDS[network];

  let provider: ProviderConfig | undefined;
  const indexerUrl = conn("INDEXER_URL");
  for (const [k, v] of [["INDEXER_URL", indexerUrl], ["YACI_ADMIN_URL", conn("YACI_ADMIN_URL")]] as const) {
    if (v && !isAllowedEndpoint(v)) return { ok: false, missing: [`${k} must be https:// or http://localhost / 127.0.0.1`] };
  }
  if (indexerUrl) {
    provider = { kind: "yaci", url: indexerUrl, adminUrl: conn("YACI_ADMIN_URL") || undefined };
  } else if (own("BLOCKFROST_PROJECT_ID")) {
    provider = { kind: "blockfrost", projectId: own("BLOCKFROST_PROJECT_ID") };
  } else if (own("DEMETER_API_KEY")) {
    if (!/^[A-Za-z0-9]+$/.test(own("DEMETER_API_KEY"))) return { ok: false, missing: ["DEMETER_API_KEY must be alphanumeric"] };
    provider = {
      kind: "blockfrost-url",
      url: `https://${own("DEMETER_API_KEY")}.cardano-${network}.blockfrost-m1.demeter.run/api/v0`,
    };
  } else {
    missing.push("a chain connection: INDEXER_URL in ../.env (local devnet), or BLOCKFROST_PROJECT_ID / DEMETER_API_KEY");
  }

  // Which wallet signs: MNEMONIC by default; WORKER_MNEMONIC etc. for scripts
  // that drive several wallets (e.g. scripts/preprod-demo.ts).
  const mnemonicKey = opts.mnemonicKey ?? "MNEMONIC";
  if (!/^[A-Z][A-Z0-9_]*$/.test(mnemonicKey)) return { ok: false, missing: ["mnemonicKey must be an env var name"] };
  const words = own(mnemonicKey);
  if (!words) missing.push(mnemonicKey);

  let fee: PlatformFee | null;
  try {
    fee = parsePlatformFee(own("PLATFORM_FEE_ADDRESS"), own("PLATFORM_FEE_BPS"), own("PLATFORM_FEE_LOVELACE"), networkId);
  } catch (e) {
    return { ok: false, missing: [(e as Error).message] };
  }

  const tusdPolicyId = own("TUSD_POLICY_ID").toLowerCase();
  if (tusdPolicyId && !/^[0-9a-f]{56}$/.test(tusdPolicyId)) return { ok: false, missing: ["TUSD_POLICY_ID must be 56 hex characters"] };

  return {
    ok: true,
    missing,
    env: {
      network,
      networkId,
      provider,
      mnemonic: words ? words.split(/\s+/) : undefined,
      fee,
      streamReference: own("STREAM_REFERENCE_UTXO") || undefined,
      tusdUnit: tusdPolicyId ? tusdPolicyId + TUSD_NAME_HEX : undefined,
    },
  };
}

export type ChainProvider = BlockfrostProvider | YaciProvider;

export function createProvider(config: ProviderConfig): ChainProvider {
  switch (config.kind) {
    case "yaci":
      return config.adminUrl ? new YaciProvider(config.url, config.adminUrl) : new YaciProvider(config.url);
    case "blockfrost":
      return new BlockfrostProvider(config.projectId);
    case "blockfrost-url":
      return new BlockfrostProvider(config.url);
  }
}

/**
 * The network to build for. A public network by name; a local devnet as a
 * `customNetwork` with its own slot clock: slot length and epoch length from
 * the indexer's `/genesis` when served (else 1 s slots), start from the
 * latest block's time and slot.
 */
export async function resolveNetwork(env: Pick<OffchainEnv, "network" | "provider">, provider: ChainProvider): Promise<NetworkInput> {
  if (env.provider?.kind !== "yaci") return env.network;
  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    // Ignore implausible values from the indexer (keep the defaults).
    const sl = Number(genesis?.slot_length);
    if (sl >= 0.01 && sl <= 60) slotLengthMs = Math.round(sl * 1000);
    const el = Number(genesis?.epoch_length);
    if (Number.isInteger(el) && el >= 10 && el <= 10_000_000) epochLength = el;
    if (Number.isSafeInteger(genesis?.network_magic)) magic = genesis.network_magic;
  } catch {
    // Yaci Store serves no genesis endpoint: keep 1 s slots.
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) throw new Error("The devnet returned no latest block");
  return customNetwork({ name: "devnet", magic, systemStart: time * 1000 - slot * slotLengthMs, slotLengthMs, epochLength });
}

/** Parse "txHash#index" and fetch that UTxO. */
export async function fetchOutRef(provider: ChainProvider, ref: string): Promise<UTxO> {
  const m = /^([0-9a-f]{64})#(\d+)$/i.exec(ref.trim());
  if (!m) throw new Error(`Expected "txHash#index", got "${ref}"`);
  const utxos = await provider.fetchUTxOs(m[1]!.toLowerCase(), Number(m[2]));
  const u = utxos.find((x) => x.input.outputIndex === Number(m[2]));
  if (!u) throw new Error(`UTxO ${ref} not found`);
  return u;
}

/**
 * Provider + mnemonic wallet + StreamflowContract from the environment. The
 * wallet and the contract share one provider object on purpose (Mesh's UTxO
 * cache is cleared by each submit).
 */
export async function createContractFromEnv(env: OffchainEnv): Promise<{
  contract: StreamflowContract;
  wallet: MeshWallet;
  provider: ChainProvider;
  network: NetworkInput;
}> {
  if (!env.provider) throw new Error("No chain connection configured (see off-chain/.env.example)");
  if (!env.mnemonic) throw new Error("MNEMONIC is not set (see off-chain/.env.example)");
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();
  const network = await resolveNetwork(env, provider);
  const streamReference = env.streamReference ? await fetchOutRef(provider, env.streamReference) : undefined;
  const contract = new StreamflowContract({ provider, network, wallet, fee: env.fee, streamReference, tusdUnit: env.tusdUnit });
  return { contract, wallet, provider, network };
}

/** Fund an address from the devnet faucet (ADA, not lovelace). No-op elsewhere. */
export async function topupOnDevnet(provider: ChainProvider, address: string, ada: string): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
