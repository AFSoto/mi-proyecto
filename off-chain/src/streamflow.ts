import {
  deserializeAddress,
  mint,
  minCoin,
  output,
  spend,
  TxBuilder,
  validity,
  type Budget,
  type BuiltTx,
  type IFetcher,
  type ISubmitter,
  type NetworkInput,
  type OutputParams,
  type PartEntry,
  type PlutusScriptInput,
  type Protocol,
  type PayerSnapshotInput,
  type TxWallet,
  type UTxO,
  type Utxo,
} from "@meshsdk/core";
import {
  authorizationParts,
  claimParts,
  lockParts,
  sortVestingBundle,
  vestingScriptAddress,
  type ScriptAuthorizer,
} from "@contracts-library/meshjs";

import { loadScripts, type ProtocolScripts } from "./blueprint.js";
import {
  assertWellFormedDatum,
  burnSealsRedeemer,
  cancelEarlyRedeemer,
  cancelRedeemer,
  claimRedeemer,
  createStreamsRedeemer,
  outputReferenceToData,
  parseVestingDatum,
  sameDatum,
  unitOf,
  vestingDatumToData,
  type Credential,
  type OutRef,
  type VestedAsset,
  type VestingDatum,
} from "./datum.js";
import {
  assertPlatformFee,
  computePlatformFee,
  platformFeeParts,
  scheduleTotals,
  type PlatformFee,
  type PlatformFeeBreakdown,
} from "./fee.js";
import { amountsAt, owedOnCancelEarly, progressAt, quantityOf, type AssetAmounts } from "./math.js";
import { sealNames } from "./seal.js";
import { ALWAYS_FAIL_SCRIPT, alwaysFailAddress } from "./tusd.js";

// Transactions of the protocol (spec/stream.md "Transactions" and "Off-chain
// checklist"). Framework-agnostic: no Node-only imports, so a browser
// frontend can use it with a CIP-30 wallet.

// --- Batch limits (spec/stream.md "Batch limits") ----------------------------
export const MAX_CREATES_PER_TX = 15;
export const MAX_CLAIMS_PER_TX = 8;
/** Claims of streams with the exact same datum are much more expensive. */
export const MAX_IDENTICAL_CLAIMS_PER_TX = 4;
export const MAX_CANCEL_EARLY_PER_TX = 15;
/** `Cancel` (recovery) was not measured on-chain; kept like `Claim`. */
export const MAX_RECOVER_PER_TX = 8;
/** Tranche locks run no script; bounded by the transaction size. */
export const MAX_TRANCHES_PER_TX = 20;
export const MAX_TRANCHE_CLAIMS_PER_TX = 8;

/** Default length of the CancelEarly validity window (upper bound - now). */
export const DEFAULT_CANCEL_WINDOW_MS = 5 * 60_000;
/**
 * Minimum CancelEarly window: below it the transaction would likely expire
 * before reaching a block.
 */
export const MIN_CANCEL_WINDOW_MS = 60_000;

export type StreamflowProvider = IFetcher & ISubmitter;
/** A signing wallet, or (offline tests / previews) a payer given as data. */
export type StreamflowPayer = TxWallet | PayerSnapshotInput;

export type StreamflowConfig = {
  /**
   * Reads the chain and submits; give the wallet the same provider object.
   * May be omitted only together with `params` and `costModels` (offline
   * builds, used by the unit tests).
   */
  provider?: StreamflowProvider;
  /** Protocol parameters, instead of reading them (offline builds). */
  params?: Protocol;
  /** Cost models, V1 first, instead of reading them (offline builds). */
  costModels?: number[][];
  /** "preprod", "preview", "mainnet" or a devnet's `customNetwork(...)`. */
  network: NetworkInput;
  /** Pays, receives change and signs: a MeshWallet or a CIP-30 wallet API. */
  wallet: StreamflowPayer;
  /** Platform fee added to creation transactions; null/undefined = none. */
  fee?: PlatformFee | null;
  /**
   * A UTxO holding the `stream` script as reference script (see
   * `deployStreamReference`). When absent the script is attached inline.
   */
  streamReference?: UTxO;
  /** Scripts; defaults to the bundled blueprint. */
  scripts?: ProtocolScripts;
  /** The genuine tUSD unit (policy id + name) of this environment, for views. */
  tusdUnit?: string;
};

/** A genuine stream: at the stream address, one seal, valid inline datum. */
export type StreamUtxo = {
  utxo: UTxO;
  datum: VestingDatum;
  /** Seal asset name (hex) held by this UTxO. */
  sealName: string;
};

/** A tranche UTxO at the `linear_vesting` address (no seal). */
export type TrancheUtxo = {
  utxo: UTxO;
  datum: VestingDatum;
  /** What the UTxO holds of each listed asset, by unit. */
  held: Record<string, bigint>;
};

/** What the caller gives to create one stream or tranche. */
export type ScheduleInput = {
  /** The worker / investor: a bech32 address (its payment credential is used) or a credential. */
  beneficiary: string | Credential;
  /** The company. Defaults to the payment key of the wallet's change address. */
  locker?: Credential;
  /** Assets and ORIGINAL totals; sorted automatically. ada = policyId "" and assetName "". */
  vesting: VestedAsset[];
  /** POSIX milliseconds. */
  startTime: number;
  endTime: number;
  recoveryTime: number;
};

/** Options common to the actions. */
export type ActionOptions = {
  /** "Now" in POSIX ms (defaults to the local clock). */
  now?: number;
  /**
   * Fixed execution units for every redeemer, and NO local evaluation. Only
   * for tests that must reach the node with a transaction the scripts reject.
   */
  unsafeExUnits?: Budget;
  /** Authorizer for script credentials (withdraw-0); see ContractsLibrary. */
  authorizer?: ScriptAuthorizer;
  /** Tests only: leave out the required signer of the authorized party. */
  unsafeSkipAuth?: boolean;
};

export type CreateResult = {
  built: BuiltTx;
  sealNames: string[];
  datums: VestingDatum[];
  seed: OutRef;
  /** The platform fee output of this transaction, itemised; null = none. */
  platformFee: PlatformFeeBreakdown | null;
};

export type CreateTranchesResult = {
  built: BuiltTx;
  datums: VestingDatum[];
  /** The platform fee output of this transaction, itemised; null = none. */
  platformFee: PlatformFeeBreakdown | null;
};

/** Credential of an address' payment part. */
export function paymentCredentialOf(address: string): Credential {
  const d = deserializeAddress(address);
  if (d.pubKeyHash) return { kind: "key", hash: d.pubKeyHash };
  if (d.scriptHash) return { kind: "script", hash: d.scriptHash };
  throw new Error(`Address has no payment credential: ${address}`);
}

/** Whether an address has a stake credential (a "base" address). */
export function hasStakePart(address: string): boolean {
  const d = deserializeAddress(address);
  return Boolean(d.stakeCredentialHash || d.stakeScriptCredentialHash);
}

const sameCred = (a: Credential, b: Credential) => a.kind === b.kind && a.hash === b.hash;

/**
 * Check a batch of streams for `Claim`: count and identical-datum limits.
 * Exported for unit tests.
 */
export function assertClaimBatch(streams: readonly { datum: VestingDatum }[]): void {
  if (streams.length === 0) throw new Error("Nothing to claim");
  if (streams.length > MAX_CLAIMS_PER_TX) {
    throw new Error(`At most ${MAX_CLAIMS_PER_TX} claims per transaction (got ${streams.length}); split the batch`);
  }
  for (const s of streams) {
    const same = streams.filter((o) => sameDatum(o.datum, s.datum)).length;
    if (same > MAX_IDENTICAL_CLAIMS_PER_TX) {
      throw new Error(
        `At most ${MAX_IDENTICAL_CLAIMS_PER_TX} claims of streams with an identical datum per transaction (got ${same})`,
      );
    }
  }
}

/**
 * Recognize a genuine stream UTxO (spec "Listing"): exactly one token of the
 * seal policy, with quantity 1; an inline datum that decodes as a
 * well-formed `VestingDatum` (same rules as the seal mint). Anything else
 * (a fake or unsealed UTxO, a datum hash, a broken datum) is `undefined`.
 */
export function asStream(utxo: UTxO, sealPolicy: string): StreamUtxo | undefined {
  const own = utxo.output.amount.filter((a) => a.unit !== "lovelace" && a.unit.startsWith(sealPolicy));
  if (own.length !== 1 || own[0]!.quantity !== "1" || own[0]!.unit.length !== 56 + 64) return undefined;
  const datum = parseVestingDatum(utxo.output.plutusData);
  if (!datum) return undefined;
  try {
    assertWellFormedDatum(datum, { forbiddenPolicy: sealPolicy });
  } catch {
    return undefined;
  }
  return { utxo, datum, sealName: own[0]!.unit.slice(56) };
}

/**
 * Recognize a usable tranche UTxO: inline well-formed datum, and for every
 * listed asset `held >= total - vested(now)`, the amount the contract keeps
 * locked at `now`. A fresh tranche holds the full total; after a partial
 * `Claim` at time t its continuation holds `total - vested(t)`, which is still
 * >= `total - vested(now)` for any later `now`, so it stays listed. The chain
 * does not check tranche locks (spec "Tranches are not sealed"): an
 * underfunded lock is hidden as soon as it holds less than the schedule needs.
 */
export function asTranche(utxo: UTxO, now: number = Date.now()): TrancheUtxo | undefined {
  if (utxo.output.scriptRef) return undefined;
  const datum = parseVestingDatum(utxo.output.plutusData);
  if (!datum) return undefined;
  try {
    assertWellFormedDatum(datum);
  } catch {
    return undefined;
  }
  const held: Record<string, bigint> = {};
  for (const a of amountsAt(datum, utxo.output.amount, now)) {
    if (a.held < a.unvested) return undefined;
    held[a.unit] = a.held;
  }
  return { utxo, datum, held };
}

/** Minimum grace period between end_time and recovery_time before a UI warns. */
export const MIN_RECOVERY_GRACE_MS = 7 * 24 * 3600_000;

/** One listed asset in a view: amounts plus what a UI must show about it. */
export type AssetView = AssetAmounts & {
  /** True only for the configured tUSD unit (policy id + name). */
  isConfiguredTusd: boolean;
};

/** Live view of a stream or tranche, for a UI. */
export type ScheduleView = {
  status: "not-started" | "streaming" | "ended" | "recoverable";
  /** Fraction of the schedule elapsed, 0..1. */
  progress: number;
  assets: AssetView[];
  /**
   * Things the UI must show prominently. A seal proves the stream is funded as
   * its datum says, NOT that its assets are what they look like:
   * - "lookalike-tusd": an asset named "tUSD" whose policy id is not the
   *   configured tUSD (anyone can mint a token called tUSD);
   * - "short-recovery": recovery_time is less than 7 days after end_time (the
   *   company may take back unclaimed earnings soon after the end).
   */
  warnings: ("lookalike-tusd" | "short-recovery")[];
};

const TUSD_HEX = "74555344"; // "tUSD"

/** Live amounts at `now` (same formula and rounding as the contract). */
export function viewAt(
  datum: VestingDatum,
  amount: UTxO["output"]["amount"],
  now: number,
  opts: { tusdUnit?: string } = {},
): ScheduleView {
  const status =
    now <= datum.startTime ? "not-started" : now < datum.endTime ? "streaming" : now <= datum.recoveryTime ? "ended" : "recoverable";
  const assets = amountsAt(datum, amount, now).map((a) => ({ ...a, isConfiguredTusd: opts.tusdUnit !== undefined && a.unit === opts.tusdUnit }));
  const warnings: ScheduleView["warnings"] = [];
  if (assets.some((a) => a.assetName === TUSD_HEX && !a.isConfiguredTusd)) warnings.push("lookalike-tusd");
  if (datum.recoveryTime - datum.endTime < MIN_RECOVERY_GRACE_MS) warnings.push("short-recovery");
  return { status, progress: progressAt(datum, now), assets, warnings };
}

export class StreamflowContract {
  readonly wallet: StreamflowPayer;
  private readonly _provider?: StreamflowProvider;
  private readonly builderOptions: { params?: Protocol; costModels?: number[][] };
  readonly builder: TxBuilder;
  readonly scripts: ProtocolScripts;
  readonly fee: PlatformFee | null;
  readonly tusdUnit?: string;
  readonly networkId: 0 | 1;
  /** Address of the `stream` validator (no stake part). */
  readonly streamAddress: string;
  /** Seal policy id = `stream` script hash. */
  readonly sealPolicy: string;
  /** Address of `linear_vesting` (tranches). */
  readonly vestingAddress: string;
  private readonly network: NetworkInput;
  private streamReference?: UTxO;
  private uncheckedBuilder?: TxBuilder;

  constructor(cfg: StreamflowConfig) {
    this._provider = cfg.provider;
    this.wallet = cfg.wallet;
    this.network = cfg.network;
    this.builderOptions = { params: cfg.params, costModels: cfg.costModels };
    this.builder = new TxBuilder({ network: cfg.network, provider: cfg.provider, ...this.builderOptions });
    this.scripts = cfg.scripts ?? loadScripts();
    this.networkId = this.builder.network.networkId as 0 | 1;
    this.sealPolicy = this.scripts.stream.hash;
    this.streamAddress = this.builder.scriptAddress(this.scripts.stream.script);
    this.vestingAddress = this.builder.scriptAddress(this.scripts.vesting.script);
    if (this.vestingAddress !== vestingScriptAddress(this.networkId)) {
      throw new Error("linear_vesting address differs from the ContractsLibrary's");
    }
    this.fee = cfg.fee ?? null;
    this.tusdUnit = cfg.tusdUnit;
    if (this.fee) assertPlatformFee(this.fee, this.networkId);
    this.streamReference = cfg.streamReference;
    if (cfg.streamReference && cfg.streamReference.output.scriptHash && cfg.streamReference.output.scriptHash !== this.sealPolicy) {
      throw new Error("The stream reference UTxO holds another script");
    }
  }

  // --- helpers ---------------------------------------------------------------

  /** The chain provider (throws for an offline contract). */
  get provider(): StreamflowProvider {
    if (!this._provider) throw new Error("This contract was built offline: no provider");
    return this._provider;
  }

  /** The builder to use: evaluating, or (tests only) one with fixed units. */
  private builderFor(opts?: ActionOptions): TxBuilder {
    if (!opts?.unsafeExUnits) return this.builder;
    this.uncheckedBuilder ??= new TxBuilder({ network: this.network, provider: this._provider, evaluator: null, ...this.builderOptions });
    return this.uncheckedBuilder;
  }

  /** How the `stream` script is supplied: by reference when deployed. */
  streamScript(): PlutusScriptInput {
    return this.streamReference ? { reference: this.streamReference } : this.scripts.stream.script;
  }

  /** Use a deployed reference script from now on. */
  useStreamReference(utxo: UTxO): void {
    if (utxo.output.scriptHash && utxo.output.scriptHash !== this.sealPolicy) {
      throw new Error("The reference UTxO holds another script");
    }
    this.streamReference = utxo;
  }

  private async params(): Promise<Protocol> {
    return (await this.builder.chain()).params;
  }

  /**
   * The platform fee that creating `inputs` (streams or tranches, ONE
   * transaction) would add, with the chain's protocol parameters. Same value
   * `createStreams` / `createTranches` put in the transaction; call it to
   * show the fee before building. Null = no fee output.
   */
  async previewCreateFee(inputs: readonly Pick<ScheduleInput, "vesting">[]): Promise<PlatformFeeBreakdown | null> {
    if (!this.fee) return null;
    return computePlatformFee(this.fee, scheduleTotals(inputs), await this.params());
  }

  /** Min-ada of an output (computed with a generous lovelace placeholder). */
  async minLovelace(p: Omit<OutputParams, "value"> & { value: Record<string, bigint> }): Promise<bigint> {
    const params = await this.params();
    return minCoin(output({ ...p, value: { ...p.value, lovelace: 100_000_000_000n } }), params);
  }

  /** The lower validity bound for "now": the slot containing `now`, and its start time. */
  lowerBound(now: number): { slot: number; time: number } {
    const slot = this.builder.slotAt(now, "down");
    return { slot, time: this.builder.timeAt(slot) };
  }

  private redeemer(data: ReturnType<typeof claimRedeemer>, opts?: ActionOptions) {
    return opts?.unsafeExUnits ? { data, exUnits: opts.unsafeExUnits } : { data };
  }

  private authParts(creds: Credential[], opts?: ActionOptions): PartEntry[] {
    if (opts?.unsafeSkipAuth) return [];
    const unique: Credential[] = [];
    for (const c of creds) if (!unique.some((u) => sameCred(u, c))) unique.push(c);
    return unique.map((c) => authorizationParts(c, opts?.authorizer));
  }

  private async lockerDefault(): Promise<Credential> {
    const { changeAddress } = await this.builder.readPayer(this.wallet);
    return paymentCredentialOf(changeAddress);
  }

  /** Normalize and validate a schedule into a datum. */
  async toDatum(input: ScheduleInput, forbidSealPolicy: boolean): Promise<VestingDatum> {
    const beneficiary = typeof input.beneficiary === "string" ? paymentCredentialOf(input.beneficiary) : input.beneficiary;
    const datum: VestingDatum = {
      beneficiary,
      locker: input.locker ?? (await this.lockerDefault()),
      vesting: sortVestingBundle(input.vesting.map((a) => ({ ...a, policyId: a.policyId.toLowerCase(), assetName: a.assetName.toLowerCase() }))),
      startTime: input.startTime,
      endTime: input.endTime,
      recoveryTime: input.recoveryTime,
    };
    assertWellFormedDatum(datum, forbidSealPolicy ? { forbiddenPolicy: this.sealPolicy } : {});
    return datum;
  }

  /** Throw a clear error if the wallet cannot pay `need` (by unit). */
  private assertFunds(utxos: readonly Utxo[], need: Map<string, bigint>): void {
    const have = new Map<string, bigint>();
    for (const u of utxos) for (const [unit, q] of Object.entries(u.value)) have.set(unit, (have.get(unit) ?? 0n) + BigInt(q as bigint));
    const short: string[] = [];
    for (const [unit, q] of need) {
      const h = have.get(unit) ?? 0n;
      if (h < q) short.push(`${unit === "lovelace" ? "lovelace" : unit}: need ${q}, wallet has ${h}`);
    }
    if (short.length) throw new Error(`Insufficient funds to fully fund the transaction (${short.join("; ")})`);
  }

  // --- streams: create -------------------------------------------------------

  /**
   * Create 1..15 streams in one transaction (spec "Create streams"): spends a
   * wallet UTxO as `seed`, mints seal i = seal_name(seed, i) with
   * `CreateStreams { seed }`, and locks stream i with its seal, the inline
   * `VestingDatum` and the FULL amounts (+ min-ada). Adds ONE platform fee output
   * (percentage of the summed totals + fixed part; see `previewCreateFee`).
   * Everything is validated before building.
   */
  async createStreams(inputs: readonly ScheduleInput[], opts?: ActionOptions): Promise<CreateResult> {
    if (inputs.length === 0) throw new Error("No streams to create");
    if (inputs.length > MAX_CREATES_PER_TX) {
      throw new Error(`At most ${MAX_CREATES_PER_TX} streams per transaction (got ${inputs.length}); split the batch`);
    }
    const datums: VestingDatum[] = [];
    for (const i of inputs) datums.push(await this.toDatum(i, true));

    const payer = await this.builder.readPayer(this.wallet);
    if (payer.utxos.length === 0) throw new Error("The wallet has no UTxOs");
    // Seed: the wallet's largest pure-ada UTxO (any wallet UTxO would do).
    const pure = payer.utxos.filter((u) => Object.keys(u.value).every((k) => k === "lovelace"));
    const seedUtxo = [...(pure.length ? pure : payer.utxos)].sort((a, b) =>
      BigInt(a.value.lovelace ?? 0n) > BigInt(b.value.lovelace ?? 0n) ? -1 : 1,
    )[0]!;
    const seed: OutRef = { txHash: seedUtxo.txHash, outputIndex: seedUtxo.outputIndex };
    const names = sealNames(seed, datums.length);

    const need = new Map<string, bigint>();
    const add = (unit: string, q: bigint) => need.set(unit, (need.get(unit) ?? 0n) + q);
    const outputs: PartEntry[] = [];
    for (const [i, datum] of datums.entries()) {
      const value: Record<string, bigint> = {};
      for (const a of datum.vesting) value[unitOf(a)] = a.total;
      value[this.sealPolicy + names[i]] = 1n;
      const datumField = { type: "inline" as const, data: vestingDatumToData(datum) };
      const min = await this.minLovelace({ address: this.streamAddress, value, datum: datumField });
      // ada listed: lock exactly the total (raised to min-ada if smaller);
      // tokens only: min-ada deposit.
      value.lovelace = (value.lovelace ?? 0n) > min ? value.lovelace! : min;
      for (const [unit, q] of Object.entries(value)) if (!unit.startsWith(this.sealPolicy)) add(unit, q);
      outputs.push(output({ address: this.streamAddress, value, datum: datumField, label: `stream:${i}` }));
    }
    const platformFee = await this.previewCreateFee(datums);
    if (platformFee) for (const [unit, q] of Object.entries(platformFee.totalCharged)) add(unit, q);
    this.assertFunds(payer.utxos, need);

    const parts: PartEntry[] = [
      spend.pubKey({ utxo: seedUtxo, label: "seed" }),
      mint.plutus({
        script: this.streamScript(),
        redeemer: this.redeemer(createStreamsRedeemer(seed), opts),
        assets: Object.fromEntries(names.map((n) => [n, 1n])),
        policyId: this.sealPolicy,
        label: "seals",
      }),
      outputs,
      platformFeeParts(platformFee),
    ];
    const built = await this.builderFor(opts).build(parts, { payer: this.wallet });
    return { built, sealNames: names, datums, seed, platformFee };
  }

  // --- streams: read ---------------------------------------------------------

  /** Every genuine stream at the stream address (fakes and unsealed UTxOs are ignored). */
  async listStreams(filter?: { beneficiary?: Credential; locker?: Credential }): Promise<StreamUtxo[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.streamAddress);
    return utxos
      .map((u) => asStream(u, this.sealPolicy))
      .filter((s): s is StreamUtxo => s !== undefined)
      .filter((s) => !filter?.beneficiary || sameCred(s.datum.beneficiary, filter.beneficiary))
      .filter((s) => !filter?.locker || sameCred(s.datum.locker, filter.locker));
  }

  /** The stream holding a given seal, if any. */
  async findStream(sealName: string): Promise<StreamUtxo | undefined> {
    return (await this.listStreams()).find((s) => s.sealName === sealName);
  }

  /** UTxOs at the stream address WITHOUT a valid seal (rescue with `recover`). */
  async listUnsealed(): Promise<{ utxo: UTxO; datum?: VestingDatum }[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.streamAddress);
    return utxos
      .filter((u) => !asStream(u, this.sealPolicy) && !u.output.scriptRef)
      .map((u) => ({ utxo: u, datum: parseVestingDatum(u.output.plutusData) }));
  }

  /** Live view (status, progress, earned) of a stream at `now`. */
  view(s: { utxo: UTxO; datum: VestingDatum }, now = Date.now()): ScheduleView {
    return viewAt(s.datum, s.utxo.output.amount, now, { tusdUnit: this.tusdUnit });
  }

  // --- streams: claim --------------------------------------------------------

  /**
   * What `claim` would let the worker take, computed at the transaction's
   * lower bound exactly as the contract does. Show it before signing.
   */
  previewClaim(s: StreamUtxo, now = Date.now()): { lowerBound: number; final: boolean; assets: AssetAmounts[] } {
    const { time } = this.lowerBound(now);
    return { lowerBound: time, final: time >= s.datum.endTime, assets: amountsAt(s.datum, s.utxo.output.amount, time) };
  }

  /**
   * Claim (worker). Lower bound = start of the slot containing `now`.
   * Before `end_time`: one continuation per stream at the same address with
   * the same inline datum, the remainder `total - vested(lower)` and ITS
   * seal. From `end_time`: no continuation, the seal is burned (`BurnSeals`).
   * The claimed value goes to the wallet's change.
   */
  async claim(streams: readonly StreamUtxo[], opts?: ActionOptions): Promise<BuiltTx> {
    assertClaimBatch(streams);
    const now = opts?.now ?? Date.now();
    const { slot, time: lower } = this.lowerBound(now);
    const burns: Record<string, bigint> = {};
    const parts: PartEntry[] = [];
    for (const [i, s] of streams.entries()) {
      if (lower <= s.datum.startTime) throw new Error(`Stream ${s.sealName} has not started yet`);
      parts.push(
        spend.plutus({
          utxo: s.utxo,
          script: this.streamScript(),
          redeemer: this.redeemer(claimRedeemer(), opts),
          datum: "inline",
          label: `stream:${i}`,
        }),
      );
      if (lower >= s.datum.endTime) {
        burns[s.sealName] = -1n;
        continue;
      }
      const value: Record<string, bigint> = {};
      for (const a of amountsAt(s.datum, s.utxo.output.amount, lower)) {
        if (a.unvested > 0n) value[a.unit] = a.unvested;
      }
      value[this.sealPolicy + s.sealName] = 1n;
      const datum = { type: "inline" as const, data: { type: "CBOR" as const, content: s.utxo.output.plutusData! } };
      const min = await this.minLovelace({ address: s.utxo.output.address, value, datum });
      value.lovelace = (value.lovelace ?? 0n) > min ? value.lovelace! : min;
      parts.push(output({ address: s.utxo.output.address, value, datum, label: `continuation:${i}` }));
    }
    if (Object.keys(burns).length) {
      parts.push(
        mint.plutus({
          script: this.streamScript(),
          redeemer: this.redeemer(burnSealsRedeemer(), opts),
          assets: burns,
          policyId: this.sealPolicy,
          label: "burn",
        }),
      );
    }
    parts.push(this.authParts(streams.map((s) => s.datum.beneficiary), opts));
    parts.push(validity({ invalidBefore: slot }));
    return this.builderFor(opts).build(parts, { payer: this.wallet });
  }

  // --- streams: cancel early -------------------------------------------------

  /**
   * The upper bound a CancelEarly built at `now` will carry: the slot
   * containing `min(now + windowMs, earliest end_time - 1)`; `u` is its start.
   */
  upperBound(now: number, endTimes: number[], windowMs = DEFAULT_CANCEL_WINDOW_MS): { slot: number; time: number } {
    const until = Math.min(now + windowMs, Math.min(...endTimes) - 1);
    const slot = this.builder.slotAt(until, "down");
    const time = this.builder.timeAt(slot);
    if (time - now < MIN_CANCEL_WINDOW_MS) {
      throw new Error(
        `Too close to end_time to cancel early: the validity window would be ${Math.max(0, time - now)} ms ` +
          `(minimum ${MIN_CANCEL_WINDOW_MS} ms). The stream is (almost) over: the worker uses Claim after end_time.`,
      );
    }
    return { slot, time };
  }

  /** What the worker will receive on CancelEarly (contract's `owed`, at the upper bound). */
  previewCancelEarly(s: StreamUtxo, now = Date.now(), windowMs = DEFAULT_CANCEL_WINDOW_MS) {
    const { time: u } = this.upperBound(now, [s.datum.endTime], windowMs);
    return {
      upperBound: u,
      owed: s.datum.vesting.map((a) => ({
        unit: unitOf(a),
        owed: owedOnCancelEarly(s.datum, a.total, quantityOf(s.utxo.output.amount, unitOf(a)), u),
      })),
    };
  }

  /**
   * CancelEarly (company), 1..15 streams. Upper bound `u` strictly before
   * every `end_time`. Per stream, one payout to the worker's BASE address
   * (payment credential checked against the datum), inline datum = the
   * spent input's OutputReference, at least `owed` of each listed asset (+
   * min-ada paid by the company). Every seal is burned; the rest goes to the
   * wallet's change.
   *
   * `payoutAdjust` exists only for negative tests (underpaying on purpose).
   */
  async cancelEarly(
    items: readonly { stream: StreamUtxo; beneficiaryAddress: string; allowEnterpriseAddress?: boolean }[],
    opts?: ActionOptions & { windowMs?: number; payoutAdjust?: (unit: string, owed: bigint) => bigint },
  ): Promise<BuiltTx> {
    if (items.length === 0) throw new Error("Nothing to cancel");
    if (items.length > MAX_CANCEL_EARLY_PER_TX) {
      throw new Error(`At most ${MAX_CANCEL_EARLY_PER_TX} CancelEarly per transaction (got ${items.length})`);
    }
    const now = opts?.now ?? Date.now();
    const { slot, time: u } = this.upperBound(now, items.map((i) => i.stream.datum.endTime), opts?.windowMs);
    const parts: PartEntry[] = [];
    const burns: Record<string, bigint> = {};
    for (const [i, { stream: s, beneficiaryAddress, allowEnterpriseAddress }] of items.entries()) {
      if (!sameCred(paymentCredentialOf(beneficiaryAddress), s.datum.beneficiary)) {
        throw new Error(`Address ${beneficiaryAddress} is not the beneficiary of stream ${s.sealName}`);
      }
      if (!allowEnterpriseAddress && !hasStakePart(beneficiaryAddress)) {
        throw new Error("Pay the worker to their BASE address (with stake part); pass allowEnterpriseAddress to override");
      }
      parts.push(
        spend.plutus({
          utxo: s.utxo,
          script: this.streamScript(),
          redeemer: this.redeemer(cancelEarlyRedeemer(), opts),
          datum: "inline",
          label: `stream:${i}`,
        }),
      );
      burns[s.sealName] = -1n;
      const value: Record<string, bigint> = {};
      for (const a of s.datum.vesting) {
        const unit = unitOf(a);
        let owed = owedOnCancelEarly(s.datum, a.total, quantityOf(s.utxo.output.amount, unit), u);
        if (opts?.payoutAdjust) owed = opts.payoutAdjust(unit, owed);
        if (owed > 0n) value[unit] = owed;
      }
      if (Object.keys(value).length === 0) continue; // nothing owed (e.g. before start)
      const datum = { type: "inline" as const, data: outputReferenceToData(s.utxo.input) };
      const min = await this.minLovelace({ address: beneficiaryAddress, value, datum });
      value.lovelace = (value.lovelace ?? 0n) > min ? value.lovelace! : min;
      parts.push(output({ address: beneficiaryAddress, value, datum, label: `payout:${i}` }));
    }
    parts.push(
      mint.plutus({
        script: this.streamScript(),
        redeemer: this.redeemer(burnSealsRedeemer(), opts),
        assets: burns,
        policyId: this.sealPolicy,
        label: "burn",
      }),
    );
    parts.push(this.authParts(items.map((i) => i.stream.datum.locker), opts));
    parts.push(validity({ invalidHereafter: slot }));
    return this.builderFor(opts).build(parts, { payer: this.wallet });
  }

  // --- streams: recover (Cancel after recovery_time) -------------------------

  /**
   * Cancel (company) after `recovery_time`: lower bound strictly after it.
   * Sealed streams burn their seal; an unsealed UTxO (sent by mistake, inline
   * datum) is rescued without minting. Everything goes to the wallet's change.
   */
  async recover(items: readonly { utxo: UTxO; datum: VestingDatum }[], opts?: ActionOptions): Promise<BuiltTx> {
    if (items.length === 0) throw new Error("Nothing to recover");
    if (items.length > MAX_RECOVER_PER_TX) throw new Error(`At most ${MAX_RECOVER_PER_TX} recoveries per transaction`);
    const now = opts?.now ?? Date.now();
    const { slot, time: lower } = this.lowerBound(now);
    const parts: PartEntry[] = [];
    const burns: Record<string, bigint> = {};
    for (const [i, it] of items.entries()) {
      if (!(lower > it.datum.recoveryTime)) throw new Error("recovery_time has not passed yet");
      if (!it.utxo.output.plutusData) throw new Error("Only inline-datum UTxOs are supported");
      parts.push(
        spend.plutus({
          utxo: it.utxo,
          script: this.streamScript(),
          redeemer: this.redeemer(cancelRedeemer(), opts),
          datum: "inline",
          label: `stream:${i}`,
        }),
      );
      const own = it.utxo.output.amount.filter((a) => a.unit !== "lovelace" && a.unit.startsWith(this.sealPolicy));
      if (own.length > 1 || (own.length === 1 && own[0]!.quantity !== "1")) throw new Error("UTxO holds several seals");
      if (own.length === 1) burns[own[0]!.unit.slice(56)] = -1n;
    }
    if (Object.keys(burns).length) {
      parts.push(
        mint.plutus({
          script: this.streamScript(),
          redeemer: this.redeemer(burnSealsRedeemer(), opts),
          assets: burns,
          policyId: this.sealPolicy,
          label: "burn",
        }),
      );
    }
    parts.push(this.authParts(items.map((i) => i.datum.locker), opts));
    parts.push(validity({ invalidBefore: slot }));
    return this.builderFor(opts).build(parts, { payer: this.wallet });
  }

  // --- tranches (ContractsLibrary linear vesting, as-is) ---------------------

  /**
   * Create several vesting tranches in ONE transaction: one
   * `linear_vesting` UTxO per tranche, each built with the ContractsLibrary
   * `lockParts` (which also checks the value). The chain does not validate
   * these locks, so every datum is validated here first. Adds ONE platform
   * fee output over the summed totals of all tranches (`previewCreateFee`).
   */
  async createTranches(inputs: readonly ScheduleInput[]): Promise<CreateTranchesResult> {
    if (inputs.length === 0) throw new Error("No tranches to create");
    if (inputs.length > MAX_TRANCHES_PER_TX) throw new Error(`At most ${MAX_TRANCHES_PER_TX} tranches per transaction`);
    const datums: VestingDatum[] = [];
    const parts: PartEntry[] = [];
    const need = new Map<string, bigint>();
    const add = (unit: string, q: bigint) => need.set(unit, (need.get(unit) ?? 0n) + q);
    for (const input of inputs) {
      const datum = await this.toDatum(input, false);
      datums.push(datum);
      const value: Record<string, bigint> = {};
      for (const a of datum.vesting) value[unitOf(a)] = a.total;
      const min = await this.minLovelace({
        address: this.vestingAddress,
        value,
        datum: { type: "inline", data: vestingDatumToData(datum) },
      });
      parts.push(lockParts({ datum, networkId: this.networkId, minUtxoLovelace: min }));
      // Same funding rule as createStreams: the full totals, ada raised to min-ada.
      value.lovelace = (value.lovelace ?? 0n) > min ? value.lovelace! : min;
      for (const [unit, q] of Object.entries(value)) add(unit, q);
    }
    const platformFee = await this.previewCreateFee(datums);
    if (platformFee) for (const [unit, q] of Object.entries(platformFee.totalCharged)) add(unit, q);
    const payer = await this.builder.readPayer(this.wallet);
    this.assertFunds(payer.utxos, need);
    parts.push(platformFeeParts(platformFee));
    const built = await this.builder.build(parts, { payer: this.wallet });
    return { built, datums, platformFee };
  }

  /** A cliff tranche that unlocks entirely at `date` (spec: start = D - 1000, end = D). */
  static cliff(date: number): { startTime: number; endTime: number } {
    return { startTime: date - 1000, endTime: date };
  }

  /** Tranches at the vesting address that are well-formed and hold what the schedule needs at `now`. */
  async listTranches(filter?: { beneficiary?: Credential; locker?: Credential }, now = Date.now()): Promise<TrancheUtxo[]> {
    const utxos = await this.provider.fetchAddressUTxOs(this.vestingAddress);
    return utxos
      .map((u) => asTranche(u, now))
      .filter((t): t is TrancheUtxo => t !== undefined)
      .filter((t) => !filter?.beneficiary || sameCred(t.datum.beneficiary, filter.beneficiary))
      .filter((t) => !filter?.locker || sameCred(t.datum.locker, filter.locker));
  }

  /**
   * Claim tranches with the ContractsLibrary `claimParts` (continuation with
   * the remainder before the end, nothing after). Lower bound = start of the
   * slot containing `now`.
   */
  async claimTranches(tranches: readonly TrancheUtxo[], opts?: ActionOptions): Promise<BuiltTx> {
    if (tranches.length === 0) throw new Error("Nothing to claim");
    if (tranches.length > MAX_TRANCHE_CLAIMS_PER_TX) throw new Error(`At most ${MAX_TRANCHE_CLAIMS_PER_TX} tranche claims per transaction`);
    assertClaimBatch(tranches);
    const { time: lower } = this.lowerBound(opts?.now ?? Date.now());
    const parts: PartEntry[] = [];
    const seenGuards = new Set<string>();
    for (const t of tranches) {
      if (lower <= t.datum.startTime) throw new Error("A tranche has not started yet");
      const value: Record<string, bigint> = {};
      for (const a of t.datum.vesting) value[unitOf(a)] = a.total;
      const min = await this.minLovelace({
        address: t.utxo.output.address,
        value,
        datum: { type: "inline", data: { type: "CBOR", content: t.utxo.output.plutusData! } },
      });
      const p = claimParts({ vestingUtxo: t.utxo, datum: t.datum, validFrom: lower, minUtxoLovelace: min, authorizer: opts?.authorizer });
      // The library adds one guard and one validity per tranche: keep one of each.
      const flat = (p as PartEntry[]).flat(3) as Array<{ kind?: string; keyHash?: string } & object>;
      for (const part of flat) {
        if (!part) continue;
        if (part.kind === "validity") {
          if (seenGuards.has("validity")) continue;
          seenGuards.add("validity");
        }
        if (part.kind === "guard") {
          const key = JSON.stringify(part);
          if (seenGuards.has(key)) continue;
          seenGuards.add(key);
        }
        parts.push(part as PartEntry);
      }
    }
    return this.builder.build(parts, { payer: this.wallet });
  }

  // --- reference script ------------------------------------------------------

  /**
   * Publish the `stream` script as a reference script, parked at an address
   * nobody can spend from (native script "any of []"). Returns the built tx;
   * its output labelled "reference" is the UTxO to pass as `streamReference`.
   */
  async deployStreamReference(): Promise<BuiltTx> {
    return this.builder.build(
      [
        output({
          address: alwaysFailAddress(this.networkId),
          value: {},
          scriptRef: this.scripts.stream.script,
          label: "reference",
        }),
      ],
      { payer: this.wallet },
    );
  }
}

export { ALWAYS_FAIL_SCRIPT };
