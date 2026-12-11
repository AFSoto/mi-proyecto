//// Salary stream validator ("pagos por segundo"). See `spec/stream.md`.
////
//// Composes the ContractsLibrary linear vesting (`Claim`, `Cancel`) and adds
//// `CancelEarly` for the company. The datum is the library's `VestingDatum`.
////
//// Multi-purpose: the `mint` handler issues the stream "seal" (policy id =
//// this script's hash), proof that a stream was created fully funded and with
//// a well-formed datum. `Claim` and `CancelEarly` require it.

use aiken/collection/list
use aiken/interval
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  find_input, placeholder,
}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use streamflow/cancel_early
use streamflow/redeemer.{Cancel, CancelEarly, Claim, StreamRedeemer}
use streamflow/seal.{BurnSeals, CreateStreams, SealRedeemer}

validator stream {
  mint(redeemer: SealRedeemer, policy_id: PolicyId, self: Transaction) {
    when redeemer is {
      // One seal per new, fully funded, well-formed stream output.
      CreateStreams { seed } -> seal.validate_create(seed, policy_id, self)
      // Only burning.
      BurnSeals -> seal.validate_burn(policy_id, self)
    }
  }

  spend(
    datum: Option<VestingDatum>,
    redeemer: StreamRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(stream_datum) = datum
    expect Some(own_input) = find_input(self.inputs, own_ref)
    // Our policy id is our own script hash.
    expect Script(own_hash) = own_input.output.address.payment_credential
    let seals = seal.seals_in(own_input.output.value, own_hash)
    when redeemer is {
      // Library: beneficiary withdraws up to vested(lower bound). The seal is
      // hidden from the library's clean-continuation check and verified
      // separately: it goes to the continuation, or is burned after the end.
      Claim -> {
        expect [Pair(name, 1)] = seals
        and {
          linear.validate_claim(
            stream_datum,
            own_input.output,
            seal.without_seals(self, own_hash, own_input.output),
          ),
          seal.claim_keeps_seal(
            stream_datum,
            own_input.output,
            own_hash,
            name,
            self,
          ),
        }
      }
      // Library: locker recovers leftovers strictly after recovery_time. A
      // sealed stream must burn its seal; an unsealed UTxO (sent here by
      // mistake) can still be recovered by the locker named in its datum.
      Cancel ->
        when seals is {
          [] -> linear.validate_cancel(stream_datum, self)
          [Pair(name, 1)] ->
            linear.validate_cancel(stream_datum, self) && seal.is_burned(
              self,
              own_hash,
              name,
            )
          _ -> False
        }
      // Ours: locker stops the stream before end_time, worker paid at
      // vested(upper bound). Requires and burns the seal.
      CancelEarly -> {
        expect [Pair(name, 1)] = seals
        and {
          cancel_early.validate_cancel_early(
            stream_datum,
            own_ref,
            own_input.output,
            self,
          ),
          seal.is_burned(self, own_hash, name),
        }
      }
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// ------------------------------------------------------------------------------
// Schedule used by most tests: 1_000_000 units released linearly between
// t = 1_000 ms and t = 11_000 ms (100 units per ms). Recovery at 20_000 ms.
// `script_hash` is both the script address and the seal policy id.

const worker_pkh = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const company_pkh = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const script_hash = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const tusd_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const tusd_name = "tUSD"

const dust_policy = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

const fake_policy = #"ffffffffffffffffffffffffffffffffffffffffffffffffffffffff"

const total = 1_000_000

fn worker() -> Credential {
  VerificationKey(worker_pkh)
}

fn company() -> Credential {
  VerificationKey(company_pkh)
}

fn script_address() -> Address {
  address.from_script(script_hash)
}

fn worker_address() -> Address {
  address.from_verification_key(worker_pkh)
}

fn company_address() -> Address {
  address.from_verification_key(company_pkh)
}

fn ref(i: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"1111111111111111111111111111111111111111111111111111111111111111",
    output_index: i,
  }
}

/// Seed UTxO (company wallet) used to name the seals.
fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"3333333333333333333333333333333333333333333333333333333333333333",
    output_index: 7,
  }
}

/// Seal name of stream number `i`.
fn seal_of(i: Int) -> ByteArray {
  seal.seal_name(seed(), i)
}

fn with_seal(value: Assets, i: Int) -> Assets {
  assets.add(value, script_hash, seal_of(i), 1)
}

/// ADA stream (amounts in lovelace).
fn ada_datum() -> VestingDatum {
  VestingDatum {
    beneficiary: worker(),
    locker: company(),
    vesting: [VestedAsset { policy: "", name: "", total }],
    start_time: 1_000,
    end_time: 11_000,
    recovery_time: 20_000,
  }
}

/// tUSD stream: ada is not listed (it is only the min-UTxO deposit).
fn tusd_datum() -> VestingDatum {
  VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: tusd_policy, name: tusd_name, total }],
  }
}

fn ada(n: Int) -> Assets {
  assets.from_lovelace(n)
}

fn tusd(n: Int) -> Assets {
  assets.from_lovelace(2_000_000)
    |> assets.add(tusd_policy, tusd_name, n)
}

/// Stream input `i`, carrying its seal.
fn script_input(i: Int, d: VestingDatum, value: Assets) -> Input {
  unsealed_input(i, d, with_seal(value, i))
}

/// UTxO at the script WITHOUT a seal (fake or sent by mistake).
fn unsealed_input(i: Int, d: VestingDatum, value: Assets) -> Input {
  Input {
    output_reference: ref(i),
    output: Output {
      address: script_address(),
      value,
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

/// Continuation of stream `i`, carrying its seal.
fn continuation(i: Int, d: VestingDatum, value: Assets) -> Output {
  bare_continuation(d, with_seal(value, i))
}

/// Output at the script with the stream datum but no seal.
fn bare_continuation(d: VestingDatum, value: Assets) -> Output {
  Output {
    address: script_address(),
    value,
    datum: InlineDatum(d),
    reference_script: None,
  }
}

/// Payout to the worker on CancelEarly, tagged with the spent input's ref.
fn payout(i: Int, value: Assets) -> Output {
  Output {
    address: worker_address(),
    value,
    datum: InlineDatum(ref(i)),
    reference_script: None,
  }
}

fn to_company(value: Assets) -> Output {
  Output {
    address: company_address(),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

fn to_worker(value: Assets) -> Output {
  Output { ..to_company(value), address: worker_address() }
}

fn tx(
  inputs: List<Input>,
  outputs: List<Output>,
  range: interval.Interval,
  signers: List<ByteArray>,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    validity_range: range,
    extra_signatories: signers,
  }
}

/// Same transaction, burning the seals of streams `ids`.
fn burning(t: Transaction, ids: List<Int>) -> Transaction {
  when ids is {
    [] -> t
    [i, ..rest] ->
      burning(
        Transaction {
          ..t,
          mint: assets.add(t.mint, script_hash, seal_of(i), -1),
        },
        rest,
      )
  }
}

fn spend(d: VestingDatum, r: StreamRedeemer, i: Int, t: Transaction) -> Bool {
  stream.spend(Some(d), r, ref(i), t)
}

// ---------------------------- Claim (library) ---------------------------------

test claim_partial_ok() {
  // now = 6_000 -> 50% vested, 500_000 must stay locked (with the seal).
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, d, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_more_than_vested_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, d, ada(499_999))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_without_worker_signature_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, d, ada(500_000))],
    interval.between(6_000, 6_100),
    [company_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_full_after_end_ok() {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_worker(ada(total))],
    interval.between(11_000, 12_000),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, Claim, 0, t)
}

test claim_infinite_lower_bound_fails() fail {
  // Lower bound -inf: the library refuses to read "now".
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [],
    interval.before(12_000),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, Claim, 0, t)
}

test claim_double_satisfaction_fails() fail {
  // Two identical instances, a single continuation: k = 2 requires two.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [continuation(0, d, ada(1_000_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_two_inputs_two_continuations_ok() {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [continuation(0, d, ada(500_000)), continuation(1, d, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t) && spend(d, Claim, 1, t)
}

test claim_tampered_continuation_datum_fails() fail {
  // Continuation with end_time moved earlier is not a continuation.
  let d = ada_datum()
  let tampered = VestingDatum { ..d, end_time: 6_000 }
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, tampered, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_dust_token_in_continuation_fails() fail {
  // Pushing an unlisted token onto the contract UTxO is rejected, even though
  // the seal itself is hidden from the library's check.
  let d = ada_datum()
  let dirty = ada(500_000)
    |> assets.add(dust_policy, "spam", 1)
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, d, dirty)],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_invalid_dates_fails() fail {
  // start_time >= end_time.
  let d = VestingDatum { ..ada_datum(), start_time: 11_000, end_time: 11_000 }
  let t = tx(
    [script_input(0, d, ada(total))],
    [],
    interval.between(12_000, 12_100),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, Claim, 0, t)
}

test claim_negative_total_fails() fail {
  let d = VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: "", name: "", total: -1 }],
  }
  // A continuation is present, so only the bundle check can reject this.
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, d, ada(0))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_tusd_partial_ok() {
  // Native-token stream: 2 ada min-UTxO stays, 500_000 tUSD stays.
  let d = tusd_datum()
  let t = tx(
    [script_input(0, d, tusd(total))],
    [continuation(0, d, tusd(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_tusd_more_than_vested_fails() fail {
  let d = tusd_datum()
  let t = tx(
    [script_input(0, d, tusd(total))],
    [continuation(0, d, tusd(499_999))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

// ------------------------------ CancelEarly -----------------------------------

test cancel_early_ok() {
  // Upper bound 6_000 -> worker earned 500_000; company takes the rest.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(500_000)), to_company(ada(500_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_without_company_signature_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(500_000)), to_company(ada(500_000))],
    interval.between(5_000, 6_000),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_underpays_worker_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(499_999)), to_company(ada(500_001))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_uses_upper_bound() fail {
  // Paying what was vested at the LOWER bound (2_000 -> 100_000) is not
  // enough: the upper bound (6_000 -> 500_000) is what counts.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(100_000)), to_company(ada(900_000))],
    interval.between(2_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_infinite_upper_bound_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(500_000)), to_company(ada(500_000))],
    interval.after(5_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_after_end_fails() fail {
  // After end_time everything is the worker's: CancelEarly is refused even
  // if the company pays the worker in full.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(total))],
    interval.between(11_000, 12_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_range_touching_end_fails() fail {
  // Inclusive upper bound exactly at end_time is not "before the end".
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(total))],
    interval.between(6_000, 11_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_double_satisfaction_fails() fail {
  // Two identical instances; one payout tagged for input 0 holds enough for
  // both, but input 1 has no payout tagged with its own ref.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [payout(0, ada(1_000_000)), to_company(ada(1_000_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0, 1])
  spend(d, CancelEarly, 0, t) && spend(d, CancelEarly, 1, t)
}

test cancel_early_two_inputs_two_payouts_ok() {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [
      payout(0, ada(500_000)),
      payout(1, ada(500_000)),
      to_company(ada(1_000_000)),
    ],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0, 1])
  spend(d, CancelEarly, 0, t) && spend(d, CancelEarly, 1, t)
}

test cancel_early_untagged_payout_fails() fail {
  let d = ada_datum()
  let untagged = Output { ..payout(0, ada(500_000)), datum: NoDatum }
  let t = tx(
    [script_input(0, d, ada(total))],
    [untagged, to_company(ada(500_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_payout_to_wrong_address_fails() fail {
  // Tagged output, right amount, but sent to the company.
  let d = ada_datum()
  let wrong = Output { ..payout(0, ada(500_000)), address: company_address() }
  let t = tx(
    [script_input(0, d, ada(total))],
    [wrong, to_company(ada(500_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_after_partial_claim_ok() {
  // Worker already claimed 200_000 (UTxO holds 800_000). At 6_000 the
  // unvested part is 500_000, so the worker is owed 300_000 more.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(800_000))],
    [payout(0, ada(300_000)), to_company(ada(500_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_after_partial_claim_underpays_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(800_000))],
    [payout(0, ada(299_999)), to_company(ada(500_001))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_before_start_ok() {
  // Nothing earned yet: no payout output is required.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.between(0, 1_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_invalid_dates_fails() fail {
  let d = VestingDatum { ..ada_datum(), start_time: 11_000, end_time: 1_000 }
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.between(0, 500),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_duplicate_asset_bundle_fails() fail {
  // Same asset listed twice. The worker is paid everything, so only the
  // bundle check (sorted, no duplicates) can reject this.
  let a = VestedAsset { policy: "", name: "", total: 500_000 }
  let d = VestingDatum { ..ada_datum(), vesting: [a, a] }
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(total))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_tusd_ok() {
  // tUSD stream: worker gets 500_000 tUSD (+ some ada for min-UTxO),
  // company gets back the rest of the tUSD and the unlisted ada and dust.
  let d = tusd_datum()
  let input_value = tusd(total)
    |> assets.add(dust_policy, "spam", 1)
  let t = tx(
    [script_input(0, d, input_value)],
    [
      payout(0, tusd(500_000)),
      to_company(
        assets.from_asset(tusd_policy, tusd_name, 500_000)
          |> assets.add(dust_policy, "spam", 1),
      ),
    ],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_tusd_paid_in_ada_fails() fail {
  // Paying the worker in ada instead of the streamed token is rejected.
  let d = tusd_datum()
  let t = tx(
    [script_input(0, d, tusd(total))],
    [payout(0, ada(10_000_000)), to_company(tusd(total))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_script_locker_withdraw_zero_ok() {
  // Locker is a script (multisig / DAO): authorized via withdraw-0.
  let locker_script = Script(
    #"99999999999999999999999999999999999999999999999999999999",
  )
  let d = VestingDatum { ..ada_datum(), locker: locker_script }
  let t = Transaction {
    ..tx(
      [script_input(0, d, ada(total))],
      [payout(0, ada(500_000)), to_company(ada(500_000))],
      interval.between(5_000, 6_000),
      [],
    )
      |> burning([0]),
    withdrawals: [Pair(locker_script, 0)],
  }
  spend(d, CancelEarly, 0, t)
}

// ------------------------- Cancel / recovery (library) ------------------------

test recover_after_recovery_time_ok() {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.after(20_001),
    [company_pkh],
  )
    |> burning([0])
  spend(d, Cancel, 0, t)
}

test recover_before_recovery_time_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.after(20_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, Cancel, 0, t)
}

test recover_without_company_signature_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.after(20_001),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, Cancel, 0, t)
}

test missing_datum_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, d, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  stream.spend(None, Claim, ref(0), t)
}

// ------------------------- Attack tests (security review) ---------------------

test cancel_early_tag_of_other_input_fails() fail {
  // Input 0 "paid" with an output tagged for input 1.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [payout(1, ada(1_000_000)), to_company(ada(1_000_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0, 1])
  spend(d, CancelEarly, 0, t)
}

test mixed_claim_and_cancel_early_one_continuation_fails() fail {
  // Two identical streams, one Claim and one CancelEarly: the Claim counts
  // k = 2 identical inputs and needs two continuations.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [
      continuation(0, d, ada(500_000)),
      payout(1, ada(500_000)),
      to_company(ada(500_000)),
    ],
    interval.between(6_000, 6_000),
    [company_pkh, worker_pkh],
  )
    |> burning([1])
  spend(d, Claim, 0, t) && spend(d, CancelEarly, 1, t)
}

test cancel_early_two_streams_single_big_payout_fails() fail {
  // Different streams, same worker: one big payout tagged for the first one
  // does not pay the second one.
  let d1 = ada_datum()
  let d2 = VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: "", name: "", total: 2_000_000 }],
  }
  let t = tx(
    [script_input(0, d1, ada(total)), script_input(1, d2, ada(2_000_000))],
    [payout(0, ada(1_500_000)), to_company(ada(1_500_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0, 1])
  spend(d1, CancelEarly, 0, t) && spend(d2, CancelEarly, 1, t)
}

test cancel_early_exclusive_upper_at_end_requires_full_fails() fail {
  // Exclusive upper bound == end_time is allowed, but then everything is
  // vested and the worker must get it all; 999_999 is not enough.
  let d = ada_datum()
  let r = interval.Interval {
    lower_bound: interval.IntervalBound(interval.Finite(5_000), True),
    upper_bound: interval.IntervalBound(interval.Finite(11_000), False),
  }
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(999_999)), to_company(ada(1))],
    r,
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_datum_hash_input_fails() fail {
  // Stream UTxO with a datum hash instead of an inline datum.
  let d = ada_datum()
  let base = script_input(0, d, ada(total))
  let i = Input {
    ..base,
    output: Output { ..base.output, datum: DatumHash(#"00") },
  }
  let t = tx(
    [i],
    [payout(0, ada(500_000)), to_company(ada(500_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test claim_continuation_other_stake_fails() fail {
  // Moving the locked funds to the same script with another stake key.
  let d = ada_datum()
  let c = Output {
    ..continuation(0, d, ada(500_000)),
    address: script_address() |> address.with_delegation_key(company_pkh),
  }
  let t = tx(
    [script_input(0, d, ada(total))],
    [c],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_continuation_ref_script_fails() fail {
  let d = ada_datum()
  let c = Output {
    ..continuation(0, d, ada(500_000)),
    reference_script: Some(#"00"),
  }
  let t = tx(
    [script_input(0, d, ada(total))],
    [c],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_duplicate_asset_bundle_fails() fail {
  // On Claim a duplicated asset is the real danger: one continuation of
  // 250_000 would satisfy both entries (250_000 each) and the worker would
  // take 750_000 at 50%. The bundle check rejects it.
  let a = VestedAsset { policy: "", name: "", total: 500_000 }
  let d = VestingDatum { ..ada_datum(), vesting: [a, a] }
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(0, d, ada(250_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test worker_cannot_cancel_early() fail {
  // The worker signs (and even pays itself everything): not the locker.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [payout(0, ada(total))],
    interval.between(5_000, 6_000),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test claim_exactly_at_end_ok() {
  // Lower bound == end_time: everything vested, no continuation, seal burned.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_worker(ada(total))],
    interval.between(11_000, 11_000),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, Claim, 0, t)
}

test cancel_early_rounding_owed_floor_ok() {
  // total 10 over 3 ms; at u = 1 vested = floor(10 / 3) = 3, so the worker
  // is owed exactly 3 and the company may take 7.
  let d = VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: "", name: "", total: 10 }],
    start_time: 0,
    end_time: 3,
  }
  let t = tx(
    [script_input(0, d, ada(10))],
    [payout(0, ada(3)), to_company(ada(7))],
    interval.between(0, 1),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test cancel_early_rounding_underpay_by_one_fails() fail {
  let d = VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: "", name: "", total: 10 }],
    start_time: 0,
    end_time: 3,
  }
  let t = tx(
    [script_input(0, d, ada(10))],
    [payout(0, ada(2)), to_company(ada(8))],
    interval.between(0, 1),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

test limitation_payout_with_company_stake_accepted() {
  // LIMITATION: the payout must use the worker's payment credential, but the
  // stake part is free. Only the worker can spend it; the company could at
  // most collect the staking rewards of that ada. The off-chain pays to the
  // worker's own base address.
  let d = ada_datum()
  let p = Output {
    ..payout(0, ada(500_000)),
    address: address.from_verification_key(worker_pkh)
      |> address.with_delegation_key(company_pkh),
  }
  let t = tx(
    [script_input(0, d, ada(total))],
    [p, to_company(ada(500_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning([0])
  spend(d, CancelEarly, 0, t)
}

// ------------------------------ Seal: spending --------------------------------

test claim_unsealed_fails() fail {
  // A correct-looking stream without a seal cannot be claimed.
  let d = ada_datum()
  let t = tx(
    [unsealed_input(0, d, ada(total))],
    [bare_continuation(d, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test cancel_early_unsealed_underfunded_fails() fail {
  // Former MEDIUM 2: datum says 1_000_000 but the UTxO holds 100_000, so
  // owed would be 0. Without a seal it is not a stream: rejected.
  let d = ada_datum()
  let t = tx(
    [unsealed_input(0, d, ada(100_000))],
    [to_company(ada(100_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
  spend(d, CancelEarly, 0, t)
}

test cancel_early_unsealed_empty_bundle_fails() fail {
  // Empty bundle protects nothing; it can never be sealed, so it is rejected.
  let d = VestingDatum { ..ada_datum(), vesting: [] }
  let t = tx(
    [unsealed_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
  spend(d, CancelEarly, 0, t)
}

test claim_fake_seal_other_policy_fails() fail {
  // Token with the same name as a real seal but another policy.
  let d = ada_datum()
  let fake = fn(v) { assets.add(v, fake_policy, seal_of(0), 1) }
  let t = tx(
    [unsealed_input(0, d, fake(ada(total)))],
    [bare_continuation(d, fake(ada(500_000)))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test cancel_early_fake_seal_other_policy_fails() fail {
  let d = ada_datum()
  let t = Transaction {
    ..tx(
      [
        unsealed_input(
          0,
          d,
          ada(100_000) |> assets.add(fake_policy, seal_of(0), 1),
        ),
      ],
      [to_company(ada(100_000))],
      interval.between(5_000, 6_000),
      [company_pkh],
    ),
    mint: assets.from_asset(fake_policy, seal_of(0), -1),
  }
  spend(d, CancelEarly, 0, t)
}

test claim_partial_seal_not_in_continuation_fails() fail {
  // The remainder stays, but the seal is sent to the worker's wallet.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [bare_continuation(d, ada(500_000)), to_worker(with_seal(ada(500_000), 0))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_partial_burns_seal_fails() fail {
  // Burning the seal on a partial claim would freeze the remainder (and the
  // company's unvested money) forever: rejected.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [bare_continuation(d, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
    |> burning([0])
  spend(d, Claim, 0, t)
}

test claim_seal_in_unfunded_continuation_fails() fail {
  // The seal goes to a second, almost empty "continuation": every
  // continuation must hold the remainder (library), so it is rejected.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [bare_continuation(d, ada(500_000)), continuation(0, d, ada(1))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_seal_to_fake_utxo_fails() fail {
  // Stolen seal: put into a script UTxO with a fake datum (tiny total).
  let d = ada_datum()
  let fake_d = VestingDatum {
    ..d,
    vesting: [VestedAsset { policy: "", name: "", total: 1 }],
  }
  let t = tx(
    [script_input(0, d, ada(total))],
    [
      bare_continuation(d, ada(500_000)),
      bare_continuation(fake_d, with_seal(ada(1), 0)),
    ],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_two_seals_in_one_continuation_fails() fail {
  // Two identical streams: both seals in one continuation, the other one
  // unsealed. The library alone would accept (k = 2 continuations).
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [
      continuation(0, d, with_seal(ada(500_000), 1)),
      bare_continuation(d, ada(500_000)),
    ],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t) && spend(d, Claim, 1, t)
}

test claim_full_without_burn_fails() fail {
  // Final claim: the seal must be burned, not taken.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_worker(with_seal(ada(total), 0))],
    interval.between(11_000, 12_000),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test cancel_early_without_burn_fails() fail {
  // The company keeps the seal and moves it into a fake, unfunded stream.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [
      payout(0, ada(500_000)),
      to_company(ada(499_999)),
      bare_continuation(d, with_seal(ada(1), 0)),
    ],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
  spend(d, CancelEarly, 0, t)
}

test recover_without_burn_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(with_seal(ada(total), 0))],
    interval.after(20_001),
    [company_pkh],
  )
  spend(d, Cancel, 0, t)
}

test recover_unsealed_rescue_ok() {
  // Funds sent to the script by mistake (no seal): the locker in the datum
  // can still recover them after recovery_time.
  let d = ada_datum()
  let t = tx(
    [unsealed_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.after(20_001),
    [company_pkh],
  )
  spend(d, Cancel, 0, t)
}

test recover_unsealed_before_recovery_fails() fail {
  let d = ada_datum()
  let t = tx(
    [unsealed_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.after(15_000),
    [company_pkh],
  )
  spend(d, Cancel, 0, t)
}

// ------------------------------ Seal: minting ---------------------------------

fn seed_input() -> Input {
  Input {
    output_reference: seed(),
    output: Output {
      address: company_address(),
      value: ada(50_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// New stream output for seal `i`.
fn new_stream(i: Int, d: VestingDatum, value: Assets) -> Output {
  bare_continuation(d, with_seal(value, i))
}

/// Creation tx minting the seals `ids` (quantity 1 each).
fn create_tx(outputs: List<Output>, ids: List<Int>) -> Transaction {
  let t = tx([seed_input()], outputs, interval.everything, [company_pkh])
  Transaction { ..t, mint: assets.negate(burning(placeholder, ids).mint) }
}

fn create(t: Transaction) -> Bool {
  stream.mint(CreateStreams { seed: seed() }, script_hash, t)
}

test create_stream_ok() {
  create(create_tx([new_stream(0, ada_datum(), ada(total))], [0]))
}

test create_tusd_stream_ok() {
  create(create_tx([new_stream(0, tusd_datum(), tusd(total))], [0]))
}

test create_two_streams_ok() {
  create(
    create_tx(
      [
        new_stream(0, ada_datum(), ada(total)),
        new_stream(1, tusd_datum(), tusd(total)),
      ],
      [0, 1],
    ),
  )
}

test create_with_stake_credential_ok() {
  let o = Output {
    ..new_stream(0, ada_datum(), ada(total)),
    address: script_address() |> address.with_delegation_key(company_pkh),
  }
  create(create_tx([o], [0]))
}

test create_underfunded_fails() fail {
  create(create_tx([new_stream(0, ada_datum(), ada(total - 1))], [0]))
}

test create_tusd_underfunded_fails() fail {
  // Plenty of ada, but 1 tUSD short.
  create(
    create_tx(
      [
        new_stream(
          0,
          tusd_datum(),
          tusd(total - 1) |> assets.merge(ada(10_000_000)),
        ),
      ],
      [0],
    ),
  )
}

test create_two_streams_one_underfunded_fails() fail {
  create(
    create_tx(
      [
        new_stream(0, ada_datum(), ada(total)),
        new_stream(1, tusd_datum(), tusd(10)),
      ],
      [0, 1],
    ),
  )
}

test create_start_not_before_end_fails() fail {
  let d = VestingDatum { ..ada_datum(), start_time: 11_000 }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_recovery_not_after_end_fails() fail {
  // recovery_time <= end_time would make Cancel impossible forever.
  let d = VestingDatum { ..ada_datum(), recovery_time: 11_000 }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_empty_bundle_fails() fail {
  let d = VestingDatum { ..ada_datum(), vesting: [] }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_duplicate_asset_fails() fail {
  let a = VestedAsset { policy: "", name: "", total: 500_000 }
  let d = VestingDatum { ..ada_datum(), vesting: [a, a] }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_zero_total_fails() fail {
  let d = VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: "", name: "", total: 0 }],
  }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_negative_total_fails() fail {
  let d = VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: "", name: "", total: -5 }],
  }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_output_to_wallet_fails() fail {
  // Seal minted into the company's wallet instead of the script.
  let o = Output {
    ..new_stream(0, ada_datum(), ada(total)),
    address: company_address(),
  }
  create(create_tx([o], [0]))
}

test create_output_other_script_fails() fail {
  let o = Output {
    ..new_stream(0, ada_datum(), ada(total)),
    address: address.from_script(fake_policy),
  }
  create(create_tx([o], [0]))
}

test create_datum_hash_fails() fail {
  let o = Output {
    ..new_stream(0, ada_datum(), ada(total)),
    datum: DatumHash(#"00"),
  }
  create(create_tx([o], [0]))
}

test create_two_seals_one_output_fails() fail {
  let o = new_stream(0, ada_datum(), with_seal(ada(total), 1))
  create(create_tx([o], [0, 1]))
}

test create_seal_without_stream_output_fails() fail {
  // Seal minted but sent nowhere useful (only a wallet output).
  create(create_tx([to_company(with_seal(ada(total), 0))], [0]))
}

test create_without_seed_input_fails() fail {
  // Seed already spent (not in the inputs): the name cannot be reused.
  let t = create_tx([new_stream(0, ada_datum(), ada(total))], [0])
  create(Transaction { ..t, inputs: [] })
}

test create_name_from_other_seed_fails() fail {
  // Name derived from another (e.g. old) seed: reuse of a past name.
  let old = OutputReference { ..seed(), output_index: 8 }
  let name = seal.seal_name(old, 0)
  let o = bare_continuation(
    ada_datum(),
    ada(total) |> assets.add(script_hash, name, 1),
  )
  let t = tx([seed_input()], [o], interval.everything, [company_pkh])
  create(Transaction { ..t, mint: assets.from_asset(script_hash, name, 1) })
}

test create_index_out_of_range_fails() fail {
  // Only one seal minted, but it uses index 1 (must be 0..n-1).
  create(create_tx([new_stream(1, ada_datum(), ada(total))], [1]))
}

test create_quantity_two_fails() fail {
  let o = bare_continuation(
    ada_datum(),
    ada(total) |> assets.add(script_hash, seal_of(0), 2),
  )
  let t = tx([seed_input()], [o], interval.everything, [company_pkh])
  create(
    Transaction { ..t, mint: assets.from_asset(script_hash, seal_of(0), 2) },
  )
}

test create_dust_token_fails() fail {
  let v = ada(total)
    |> assets.add(dust_policy, "spam", 1)
  create(create_tx([new_stream(0, ada_datum(), v)], [0]))
}

test create_ref_script_fails() fail {
  let o = Output {
    ..new_stream(0, ada_datum(), ada(total)),
    reference_script: Some(#"00"),
  }
  create(create_tx([o], [0]))
}

test create_mixed_with_burn_fails() fail {
  // CreateStreams cannot also burn (burning has its own redeemer).
  let t = create_tx([new_stream(0, ada_datum(), ada(total))], [0])
  create(Transaction { ..t, mint: assets.add(t.mint, script_hash, "old", -1) })
}

test burn_ok() {
  let t = burning(placeholder, [0, 1])
  stream.mint(BurnSeals, script_hash, t)
}

test burn_with_mint_fails() fail {
  let t = burning(placeholder, [0])
  stream.mint(
    BurnSeals,
    script_hash,
    Transaction { ..t, mint: assets.add(t.mint, script_hash, seal_of(1), 1) },
  )
}

test create_vesting_lists_own_policy_fails() fail {
  // The bundle lists only the stream's own seal (1 unit) while 1M ada sits
  // unlisted: CancelEarly would owe 0 and the company would take everything.
  let d = VestingDatum {
    ..ada_datum(),
    vesting: [VestedAsset { policy: script_hash, name: seal_of(0), total: 1 }],
  }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_vesting_lists_ada_and_own_policy_fails() fail {
  // ADA + own seal: partial Claims would be blocked until end_time.
  let d = VestingDatum {
    ..ada_datum(),
    vesting: [
      VestedAsset { policy: "", name: "", total },
      VestedAsset { policy: script_hash, name: seal_of(0), total: 1 },
    ],
  }
  create(create_tx([new_stream(0, d, ada(total))], [0]))
}

test create_while_burning_existing_seal_fails() fail {
  // Mint seal 0 with CreateStreams while burning seal 1 (a real, existing
  // seal): rejected because CreateStreams only accepts +1 quantities. Create
  // and close (CancelEarly / final Claim / sealed Cancel) never share a tx.
  let t = create_tx([new_stream(0, ada_datum(), ada(total))], [0])
  create(
    Transaction { ..t, mint: assets.add(t.mint, script_hash, seal_of(1), -1) },
  )
}

test claim_partial_plus_create_same_tx_ok() {
  // A partial Claim of an existing stream and the creation of a new one can
  // share a transaction; the old seal stays in its continuation.
  let d = ada_datum()
  let t0 = tx(
    [script_input(5, d, ada(total)), seed_input()],
    [continuation(5, d, ada(500_000)), new_stream(0, d, ada(total))],
    interval.between(6_000, 6_100),
    [worker_pkh, company_pkh],
  )
  let t = Transaction {
    ..t0,
    mint: assets.from_asset(script_hash, seal_of(0), 1),
  }
  spend(d, Claim, 5, t) && create(t)
}

// ------------------------------ Batch costs -----------------------------------
// Each test measures the TOTAL budget of all script runs of one transaction
// (plus the test's own setup, so it over-estimates). Limits per tx:
// 14_000_000 mem / 10_000_000_000 cpu. See spec/stream.md "Batch limits".

fn many(n: Int) -> List<Int> {
  list.range(0, n - 1)
}

fn create_batch(n: Int) -> Bool {
  create(
    create_tx(
      list.map(many(n), fn(i) { new_stream(i, ada_datum(), ada(total)) }),
      many(n),
    ),
  )
}

/// n different streams of the same worker (different recovery_time).
fn batch_datum(i: Int) -> VestingDatum {
  VestingDatum { ..ada_datum(), recovery_time: 20_000 + i }
}

fn claim_batch(n: Int) -> Bool {
  let t = tx(
    list.map(many(n), fn(i) { script_input(i, batch_datum(i), ada(total)) }),
    list.map(many(n), fn(i) { continuation(i, batch_datum(i), ada(500_000)) }),
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  list.all(many(n), fn(i) { spend(batch_datum(i), Claim, i, t) })
}

fn cancel_batch(n: Int) -> Bool {
  let t = tx(
    list.map(many(n), fn(i) { script_input(i, batch_datum(i), ada(total)) }),
    list.concat(
      list.map(many(n), fn(i) { payout(i, ada(500_000)) }),
      [to_company(ada(n * 500_000))],
    ),
    interval.between(5_000, 6_000),
    [company_pkh],
  )
    |> burning(many(n))
  list.all(many(n), fn(i) { spend(batch_datum(i), CancelEarly, i, t) }) && stream.mint(
    BurnSeals,
    script_hash,
    t,
  )
}

test batch_create_5() {
  create_batch(5)
}

test batch_create_10() {
  create_batch(10)
}

test batch_create_20() {
  create_batch(20)
}

test batch_claim_5() {
  claim_batch(5)
}

test batch_claim_10() {
  claim_batch(10)
}

test batch_cancel_early_5() {
  cancel_batch(5)
}

test batch_cancel_early_10() {
  cancel_batch(10)
}

test batch_claim_8() {
  claim_batch(8)
}

test batch_cancel_early_20() {
  cancel_batch(20)
}

test batch_create_15() {
  create_batch(15)
}

test create_seal_in_no_output_fails() fail {
  // Seal minted but held by no output at all (the ledger would also reject
  // the imbalance; the mint handler counts the new stream outputs anyway).
  create(create_tx([], [0]))
}

test create_two_names_one_stream_fails() fail {
  // Two seals minted, only one stream output: the other seal has no stream.
  create(create_tx([new_stream(0, ada_datum(), ada(total))], [0, 1]))
}

test recover_unsealed_datum_hash_rescue_ok() {
  // Rescue path: Cancel does not require an inline datum; the datum is
  // supplied by the transaction and decodes as a valid VestingDatum.
  let d = ada_datum()
  let base = unsealed_input(0, d, ada(total))
  let i = Input {
    ..base,
    output: Output { ..base.output, datum: DatumHash(#"00") },
  }
  let t = tx(
    [i],
    [to_company(ada(total))],
    interval.after(20_001),
    [company_pkh],
  )
  spend(d, Cancel, 0, t)
}

test create_new_seal_next_to_old_seal_fails() fail {
  // A fresh seal must be alone: an output with the new seal 0 plus an old
  // seal of the same policy is rejected by the mint handler itself (the old
  // stream's spend would also reject it).
  let o = new_stream(
    0,
    ada_datum(),
    ada(total) |> assets.add(script_hash, seal_of(9), 1),
  )
  create(create_tx([o], [0]))
}
