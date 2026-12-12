// End-to-end demo on a PUBLIC test network (preprod) with two wallets:
//   company = MNEMONIC (creates the stream, cancels early, issues tUSD)
//   worker  = WORKER_MNEMONIC (claims)
//
//   just -f off-chain/Justfile preprod-demo            # run / resume
//   just -f off-chain/Justfile preprod-demo --fresh    # new stream (keeps deploy + tUSD)
//
// Steps (each one is skipped when already done, so the script can be re-run
// after an interruption): 1 publish the `stream` reference script, 2 mint
// tUSD, 3 fund the worker, 4 create a tUSD stream (with the platform fee),
// 5 partial Claim by the worker, 6 CancelEarly by the company, 7 verify.
//
// Everything comes from the environment (off-chain/.env, see .env.example).
// STREAM_REFERENCE_UTXO and TUSD_POLICY_ID are written back into
// off-chain/.env once known. The summary (hashes, addresses, policy ids,
// amounts; NO secrets) goes to off-chain/preprod-demo.json (gitignored) and
// to the output. Every printed line goes through `redact`, which removes the
// provider key and seed phrases should an error message ever contain them.
//
// Spends real TEST ada of both wallets. Refuses to run on a local devnet or
// on mainnet.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { parse as parseDotenv } from "dotenv";
import { output, type MeshWallet, type UTxO } from "@meshsdk/core";

import { unitOf } from "../src/datum.js";
import { quantityOf } from "../src/math.js";
import { describePlatformFee } from "../src/fee.js";
import { createContractFromEnv, loadEnv, OFFCHAIN_DIR, type ChainProvider, type OffchainEnv } from "../src/node.js";
import { type StreamflowContract, type StreamUtxo } from "../src/streamflow.js";
import { mintTusdParts, TUSD_NAME_HEX, tusdPolicy } from "../src/tusd.js";

const ENV_FILE = resolve(OFFCHAIN_DIR, ".env");
const STATE_FILE = resolve(OFFCHAIN_DIR, "preprod-demo.json");
const EXPLORER = "https://preprod.cardanoscan.io/transaction/";

// --- demo parameters (env overrides) -----------------------------------------
const num = (k: string, d: number) => {
  const v = (process.env[k] ?? "").trim();
  if (v === "") return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${k} must be a positive number`);
  return n;
};
const TUSD_MINT = BigInt(num("DEMO_TUSD_MINT", 10_000)) * 1_000_000n; // 10,000 tUSD
const STREAM_TUSD = BigInt(num("DEMO_STREAM_TUSD", 1_000)) * 1_000_000n; // 1,000 tUSD
const STREAM_MINUTES = num("DEMO_STREAM_MINUTES", 60);
const CLAIM_AFTER_MIN = num("DEMO_CLAIM_AFTER_MINUTES", 5);
const CANCEL_AFTER_MIN = num("DEMO_CANCEL_AFTER_MINUTES", 3);
const WORKER_ADA = BigInt(num("DEMO_WORKER_ADA", 20)) * 1_000_000n;
const RECOVERY_GRACE_MS = 8 * 24 * 3600_000; // > 7 days: no "short-recovery"

// --- secrets never printed ---------------------------------------------------
const secrets: string[] = [];
function collectSecrets(): void {
  const vals = existsSync(ENV_FILE) ? parseDotenv(readFileSync(ENV_FILE)) : {};
  for (const [k, v] of Object.entries({ ...vals, ...process.env })) {
    if (!v || !/MNEMONIC|PROJECT_ID|API_KEY|SECRET|SKEY|PRIVATE/i.test(k)) continue;
    secrets.push(v.trim());
    // Also each run of 3+ consecutive words of a phrase.
    const words = v.trim().split(/\s+/);
    if (words.length >= 12) for (let i = 0; i + 3 <= words.length; i++) secrets.push(words.slice(i, i + 3).join(" "));
  }
  secrets.sort((a, b) => b.length - a.length);
}
function redact(s: string): string {
  let out = s;
  for (const x of secrets) if (x.length >= 8) out = out.split(x).join("[redacted]");
  return out;
}
const fmt = (v: unknown) =>
  typeof v === "string" ? v : JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);
const say = (...a: unknown[]) => console.log(redact(a.map(fmt).join(" ")));

// --- off-chain/.env: set one key, keep everything else (and its mode) ---------
function setEnvKey(key: string, value: string): void {
  if (!/^[A-Z_]+$/.test(key) || /["\r\n]/.test(value)) throw new Error("bad env key/value");
  const text = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  // Quoted: dotenv reads an unquoted "#" as the start of a comment
  // ("txHash#0" would lose its index).
  const line = `${key}="${value}"`;
  const re = new RegExp(`^${key}=.*$`, "m");
  const next = re.test(text) ? text.replace(re, line) : `${text.replace(/\n?$/, "\n")}${line}\n`;
  writeFileSync(ENV_FILE, next); // existing file keeps its permissions (600)
  process.env[key] = value;
  say(`off-chain/.env: ${key} set`);
}

// --- state --------------------------------------------------------------------
type TxRecord = { step: string; txHash: string; explorer: string; note: string };
type State = {
  network?: string;
  streamScriptHash?: string;
  streamAddress?: string;
  linearVestingScriptHash?: string;
  linearVestingAddress?: string;
  streamReferenceUtxo?: string;
  tusdPolicyId?: string;
  tusdAssetName?: string;
  tusdUnit?: string;
  companyAddress?: string;
  workerAddress?: string;
  platformFee?: { address: string; bps?: number; lovelace: string };
  stream?: {
    sealName: string;
    sealUnit: string;
    startTime: number;
    endTime: number;
    recoveryTime: number;
    totalTusdUnits: string;
  };
  claim?: { lowerBound: number; claimedUnits: string; continuationUnits: string };
  cancelEarly?: { upperBound: number; owedUnits: string; returnedToCompanyUnits: string };
  verified?: Record<string, unknown>;
  txs: TxRecord[];
};
const state: State = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : { txs: [] };
const save = () => writeFileSync(STATE_FILE, redact(fmt(state)) + "\n", { mode: 0o600 });
const recordTx = (step: string, txHash: string, note: string) => {
  state.txs = state.txs.filter((t) => t.step !== step);
  state.txs.push({ step, txHash, explorer: EXPLORER + txHash, note });
  save();
};
const txOf = (step: string) => state.txs.find((t) => t.step === step)?.txHash;

// --- chain helpers ------------------------------------------------------------
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function chainTipMs(p: ChainProvider): Promise<number> {
  const b = await p.get("blocks/latest");
  const t = Number(b?.time);
  if (!Number.isFinite(t)) throw new Error("no latest block");
  return t * 1000;
}

/**
 * Wait until the tx is indexed AND the payer's address already shows its
 * change (Blockfrost's address index can lag behind its tx index; building
 * the next tx before that re-selects inputs that are already spent).
 */
async function confirmed(p: ChainProvider, txHash: string, label: string, payer?: string): Promise<UTxO[]> {
  say(`  waiting for ${label} (${txHash}) ...`);
  for (let i = 0; i < 90; i++) {
    try {
      const u = await p.fetchUTxOs(txHash);
      const settled =
        !payer ||
        !u.some((x) => x.output.address === payer) ||
        (await p.fetchAddressUTxOs(payer)).some((x) => x.input.txHash === txHash);
      if (u.length > 0 && settled) {
        await wait(5_000);
        say(`  confirmed: ${EXPLORER}${txHash}`);
        return u;
      }
    } catch {
      // not indexed yet
    }
    await wait(10_000);
  }
  throw new Error(`${label} ${txHash} not confirmed after 15 minutes`);
}

async function send(
  p: ChainProvider,
  built: { sign(): Promise<unknown>; submit(): Promise<unknown>; txHash: string; fee: bigint },
  label: string,
  payer: string,
): Promise<{ txHash: string; utxos: UTxO[] }> {
  await built.sign();
  await built.submit();
  say(`  submitted ${label}: ${built.txHash} (network fee ${built.fee} lovelace)`);
  return { txHash: built.txHash, utxos: await confirmed(p, built.txHash, label, payer) };
}

async function balance(p: ChainProvider, address: string, unit: string): Promise<bigint> {
  return (await p.fetchAddressUTxOs(address)).reduce((s, u) => s + quantityOf(u.output.amount, unit), 0n);
}

/** Wait until the chain tip passes `t` (POSIX ms). */
async function waitChainPast(p: ChainProvider, t: number, why: string): Promise<void> {
  let last = 0;
  for (;;) {
    const tip = await chainTipMs(p);
    if (tip > t) return;
    if (Date.now() - last > 60_000) {
      say(`  ${why}: ${Math.ceil((t - tip) / 1000)} s to go (chain tip ${new Date(tip).toISOString()})`);
      last = Date.now();
    }
    await wait(15_000);
  }
}

// --- wallets ----------------------------------------------------------------------
type Party = { env: OffchainEnv; contract: StreamflowContract; wallet: MeshWallet; provider: ChainProvider; address: string };

async function party(mnemonicKey: string): Promise<Party> {
  const r = loadEnv({}, { mnemonicKey });
  if (!r.ok) throw new Error(`Invalid configuration: ${r.missing.join(", ")}`);
  if (r.missing.length) throw new Error(`Missing configuration: ${r.missing.join(", ")} (off-chain/.env)`);
  const env = r.env;
  if (env.network !== "preprod") throw new Error(`This demo runs on preprod only (CARDANO_NETWORK=${env.network})`);
  if (!env.provider || env.provider.kind === "yaci") {
    throw new Error("INDEXER_URL is set (a local devnet): the preprod demo needs Blockfrost/Demeter and a blank INDEXER_URL");
  }
  const { contract, wallet, provider } = await createContractFromEnv(env);
  return { env, contract, wallet, provider, address: await wallet.getChangeAddress() };
}

// --- main -----------------------------------------------------------------------
async function main(): Promise<void> {
  collectSecrets();
  if (process.argv.includes("--fresh")) {
    delete state.stream;
    delete state.claim;
    delete state.cancelEarly;
    delete state.verified;
    state.txs = state.txs.filter((t) => ["deploy-reference", "mint-tusd", "fund-worker"].includes(t.step));
    save();
  }

  let company = await party("MNEMONIC");
  const worker = await party("WORKER_MNEMONIC");
  const p = company.provider;
  const fee = company.env.fee;
  if (!fee) throw new Error("PLATFORM_FEE_ADDRESS is blank: the demo must show the platform fee");
  if (company.address === worker.address) throw new Error("MNEMONIC and WORKER_MNEMONIC are the same wallet");

  Object.assign(state, {
    network: company.env.network,
    streamScriptHash: company.contract.sealPolicy,
    streamAddress: company.contract.streamAddress,
    linearVestingScriptHash: company.contract.scripts.vesting.hash,
    linearVestingAddress: company.contract.vestingAddress,
    companyAddress: company.address,
    workerAddress: worker.address,
    platformFee: { address: fee.address, bps: fee.bps, lovelace: fee.fixedLovelace.toString() },
  });
  save();
  say("network:", company.env.network, "| company:", company.address, "| worker:", worker.address);
  say("platform fee:", `${fee.bps} bps + ${fee.fixedLovelace} lovelace to ${fee.address}`);
  const tipSkew = Date.now() - (await chainTipMs(p));
  say(`local clock - chain tip: ${Math.round(tipSkew / 1000)} s (blocks every ~20 s on preprod)`);

  const companyAda = await balance(p, company.address, "lovelace");
  say(`company balance: ${Number(companyAda) / 1e6} ada`);
  if (companyAda < 40_000_000n && !state.stream) throw new Error("The company wallet needs at least ~40 test ada (faucet)");

  // 1. reference script ------------------------------------------------------------
  say("\n[1] stream reference script");
  const refEnv = company.env.streamReference;
  if (refEnv) {
    say(`  already deployed: ${refEnv}`);
    state.streamReferenceUtxo = refEnv;
  } else {
    const built = await company.contract.deployStreamReference();
    const idx = built.outputs.findIndex((o) => o.label === "reference");
    const { txHash } = await send(p, built, "deploy-reference", company.address);
    const ref = `${txHash}#${idx}`;
    recordTx("deploy-reference", txHash, `stream script published as reference script (${ref}), parked at an unspendable native-script address`);
    state.streamReferenceUtxo = ref;
    setEnvKey("STREAM_REFERENCE_UTXO", ref);
    company = await party("MNEMONIC"); // reload with the reference UTxO
  }
  save();

  // 2. tUSD ---------------------------------------------------------------------------
  say("\n[2] tUSD");
  const policy = tusdPolicy(company.address);
  Object.assign(state, { tusdPolicyId: policy.policyId, tusdAssetName: `tUSD (hex ${TUSD_NAME_HEX})`, tusdUnit: policy.unit });
  const haveTusd = await balance(p, company.address, policy.unit);
  if (txOf("mint-tusd") || haveTusd >= STREAM_TUSD) {
    say(`  company already holds ${Number(haveTusd) / 1e6} tUSD`);
  } else {
    const built = await company.contract.builder.build(mintTusdParts(policy, [{ address: company.address, amount: TUSD_MINT }]), {
      payer: company.wallet,
    });
    const { txHash } = await send(p, built, "mint-tusd", company.address);
    recordTx("mint-tusd", txHash, `minted ${Number(TUSD_MINT) / 1e6} tUSD to the company`);
  }
  if (company.env.tusdUnit !== policy.unit) {
    setEnvKey("TUSD_POLICY_ID", policy.policyId);
    company = await party("MNEMONIC");
  }
  save();

  // 3. fund the worker ---------------------------------------------------------------
  say("\n[3] worker ada (network fees)");
  const workerAda = await balance(p, worker.address, "lovelace");
  if (txOf("fund-worker") || workerAda >= 10_000_000n) {
    say(`  worker holds ${Number(workerAda) / 1e6} ada`);
  } else {
    const built = await company.contract.builder.build([output({ address: worker.address, value: { lovelace: WORKER_ADA } })], {
      payer: company.wallet,
    });
    const { txHash } = await send(p, built, "fund-worker", company.address);
    recordTx("fund-worker", txHash, `company sent ${Number(WORKER_ADA) / 1e6} ada to the worker`);
  }

  // 4. create the stream -------------------------------------------------------------
  say("\n[4] create stream");
  if (!state.stream) {
    // Start at the chain tip (never in the future of the ledger's clock).
    const start = Math.min(Date.now(), await chainTipMs(p));
    const end = start + STREAM_MINUTES * 60_000;
    const { built, sealNames, platformFee } = await company.contract.createStreams([
      {
        beneficiary: worker.address,
        vesting: [{ policyId: policy.policyId, assetName: TUSD_NAME_HEX, total: STREAM_TUSD }],
        startTime: start,
        endTime: end,
        recoveryTime: end + RECOVERY_GRACE_MS,
      },
    ]);
    say(`  ${Number(STREAM_TUSD) / 1e6} tUSD over ${STREAM_MINUTES} min; platform fee: ${describePlatformFee(platformFee)}`);
    const { txHash } = await send(p, built, "create-stream", company.address);
    state.stream = {
      sealName: sealNames[0]!,
      sealUnit: company.contract.sealPolicy + sealNames[0]!,
      startTime: start,
      endTime: end,
      recoveryTime: end + RECOVERY_GRACE_MS,
      totalTusdUnits: STREAM_TUSD.toString(),
    };
    recordTx(
      "create-stream",
      txHash,
      `company locked ${Number(STREAM_TUSD) / 1e6} tUSD for the worker over ${STREAM_MINUTES} min (seal minted, reference script, ` +
        `platform fee ${describePlatformFee(platformFee)})`,
    );
  } else {
    say(`  existing stream, seal ${state.stream.sealName}`);
  }
  const st = state.stream!;

  const findStream = async (c: StreamflowContract): Promise<StreamUtxo | undefined> => c.findStream(st.sealName);

  // 5. partial claim by the worker ---------------------------------------------------
  // Amounts come from the transactions' own outputs, not from address
  // balances (Blockfrost's address index can lag behind a confirmed tx).
  say("\n[5] partial claim (worker)");
  if (!txOf("claim")) {
    await waitChainPast(p, st.startTime + CLAIM_AFTER_MIN * 60_000, "waiting before the claim");
    const s = await findStream(worker.contract);
    if (!s) throw new Error("stream not found (spent?)");
    // Lower bound at the chain tip: never ahead of the ledger's clock.
    const now = Math.min(Date.now(), await chainTipMs(p));
    const preview = worker.contract.previewClaim(s, now);
    const a = preview.assets[0]!;
    say(`  preview: lower bound ${new Date(preview.lowerBound).toISOString()}, can take ${Number(a.available) / 1e6} tUSD, ` +
      `remains locked ${Number(a.unvested) / 1e6}`);
    const held = quantityOf(s.utxo.output.amount, policy.unit);
    const built = await worker.contract.claim([s], { now });
    recordTx("claim", built.txHash, "worker partial claim (pending confirmation)");
    const { txHash, utxos } = await send(p, built, "claim", worker.address);
    const cont = utxos.find((u) => u.output.address === company.contract.streamAddress);
    if (!cont || quantityOf(cont.output.amount, st.sealUnit) !== 1n) throw new Error("claim: no continuation with the seal");
    const kept = quantityOf(cont.output.amount, policy.unit);
    const got = held - kept;
    if (got !== a.available) throw new Error(`claim: took ${got}, preview said ${a.available}`);
    state.claim = { lowerBound: preview.lowerBound, claimedUnits: got.toString(), continuationUnits: kept.toString() };
    recordTx("claim", txHash, `worker claimed ${Number(got) / 1e6} tUSD; continuation keeps ${Number(kept) / 1e6} tUSD and the seal`);
  } else {
    say("  done earlier");
  }

  // 6. cancel early by the company -----------------------------------------------------
  say("\n[6] CancelEarly (company)");
  if (!txOf("cancel-early")) {
    await waitChainPast(p, (state.claim?.lowerBound ?? st.startTime) + CANCEL_AFTER_MIN * 60_000, "waiting before the cancel");
    const s = await findStream(company.contract);
    if (!s) throw new Error("stream not found (spent?)");
    const now = Math.max(Date.now(), await chainTipMs(p));
    const preview = company.contract.previewCancelEarly(s, now);
    const owed = preview.owed[0]!.owed;
    const held = quantityOf(s.utxo.output.amount, policy.unit);
    say(`  preview: upper bound ${new Date(preview.upperBound).toISOString()}, worker gets ${Number(owed) / 1e6} tUSD, ` +
      `company recovers ${Number(held - owed) / 1e6} tUSD`);
    const built = await company.contract.cancelEarly([{ stream: s, beneficiaryAddress: worker.address }], { now });
    state.cancelEarly = { upperBound: preview.upperBound, owedUnits: owed.toString(), returnedToCompanyUnits: (held - owed).toString() };
    recordTx("cancel-early", built.txHash, "company CancelEarly (pending confirmation)");
    await send(p, built, "cancel-early", company.address);
  } else {
    say("  submitted earlier");
  }
  {
    const txHash = txOf("cancel-early")!;
    const outs = await confirmed(p, txHash, "cancel-early");
    const held = BigInt(state.claim?.continuationUnits ?? st.totalTusdUnits);
    const payout = outs.filter((u) => u.output.address === worker.address);
    const paid = payout.reduce((t, u) => t + quantityOf(u.output.amount, policy.unit), 0n);
    if (paid < BigInt(state.cancelEarly?.owedUnits ?? "0")) throw new Error(`worker payout ${paid} < owed ${state.cancelEarly?.owedUnits}`);
    if (!payout.some((u) => u.output.plutusData)) throw new Error("payout without the OutputReference datum");
    state.cancelEarly = { upperBound: state.cancelEarly?.upperBound ?? 0, owedUnits: paid.toString(), returnedToCompanyUnits: (held - paid).toString() };
    recordTx(
      "cancel-early",
      txHash,
      `company cancelled: worker received ${Number(paid) / 1e6} tUSD, company recovered ${Number(held - paid) / 1e6} tUSD, seal burned`,
    );
  }

  // 7. verify on-chain ------------------------------------------------------------------
  say("\n[7] verify");
  const createTx = txOf("create-stream")!;
  const createOut = await p.fetchUTxOs(createTx);
  const feeOut = createOut.find((u) => u.output.address === fee.address);
  const feeLovelace = feeOut ? quantityOf(feeOut.output.amount, "lovelace") : 0n;
  // Expected with the CURRENT fee configuration (the historical run used a
  // fixed 2 ada fee, before the percentage existed).
  const expectedFee = await company.contract.previewCreateFee([
    { vesting: [{ policyId: state.tusdPolicyId!, assetName: TUSD_NAME_HEX, total: BigInt(st.totalTusdUnits) }] },
  ]);
  let sealSupply = "unknown";
  try {
    sealSupply = String((await p.get(`assets/${st.sealUnit}`))?.quantity ?? "unknown");
  } catch (e) {
    sealSupply = `query failed: ${(e as Error)?.message ?? e}`;
  }
  const leftAtScript = (await p.fetchAddressUTxOs(company.contract.streamAddress)).filter((u) =>
    u.output.amount.some((a) => a.unit === st.sealUnit),
  ).length;
  const ref = state.streamReferenceUtxo!.split("#");
  const refUtxo = (await p.fetchUTxOs(ref[0]!, Number(ref[1]))).find((u) => u.input.outputIndex === Number(ref[1]));
  const claimed = BigInt(state.claim?.claimedUnits ?? "0");
  const owed = BigInt(state.cancelEarly?.owedUnits ?? "0");
  const returned = BigInt(state.cancelEarly?.returnedToCompanyUnits ?? "0");
  state.verified = {
    platformFeeOutputLovelace: feeLovelace.toString(),
    platformFeeOk: feeLovelace === (expectedFee?.outputValue.lovelace ?? 0n),
    sealSupplyAfterCancel: sealSupply,
    sealBurned: sealSupply === "0" && leftAtScript === 0,
    referenceScriptHash: refUtxo?.output.scriptHash ?? null,
    referenceScriptOk: refUtxo?.output.scriptHash === company.contract.sealPolicy,
    workerReceivedTusdUnits: (claimed + owed).toString(),
    companyRecoveredTusdUnits: returned.toString(),
    conservationOk: claimed + owed + returned === BigInt(st.totalTusdUnits),
    tusdUnitInStream: unitOf({ policyId: policy.policyId, assetName: TUSD_NAME_HEX }),
  };
  save();
  say(state.verified);
  say("\nsummary written to off-chain/preprod-demo.json");
  for (const t of state.txs) say(`  ${t.step.padEnd(17)} ${t.explorer}  ${t.note}`);
}

main().catch((err) => {
  const msg = err instanceof Error ? `${err.message}${err.cause ? ` | ${fmt(err.cause)}` : ""}` : fmt(err);
  console.error(redact(msg));
  process.exit(1);
});
