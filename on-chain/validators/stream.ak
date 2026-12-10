//// Salary stream validator ("pagos por segundo"). See `spec/stream.md`.
////
//// Composes the ContractsLibrary linear vesting (`Claim`, `Cancel`) and adds
//// `CancelEarly` for the company. The datum is the library's `VestingDatum`.

use aiken/interval
use cardano/address.{Address, Credential, Script, VerificationKey}
use cardano/assets.{Assets}
use cardano/transaction.{
  DatumHash, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  find_input, placeholder,
}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use streamflow/cancel_early
use streamflow/redeemer.{Cancel, CancelEarly, Claim, StreamRedeemer}

validator stream {
  spend(
    datum: Option<VestingDatum>,
    redeemer: StreamRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(stream_datum) = datum
    expect Some(own_input) = find_input(self.inputs, own_ref)
    when redeemer is {
      // Library: beneficiary withdraws up to vested(lower bound).
      Claim -> linear.validate_claim(stream_datum, own_input.output, self)
      // Library: locker recovers leftovers strictly after recovery_time.
      Cancel -> linear.validate_cancel(stream_datum, self)
      // Ours: locker stops the stream before end_time, worker paid at
      // vested(upper bound).
      CancelEarly ->
        cancel_early.validate_cancel_early(
          stream_datum,
          own_ref,
          own_input.output,
          self,
        )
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

const worker_pkh = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const company_pkh = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const script_hash = #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

const tusd_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

const tusd_name = "tUSD"

const dust_policy = #"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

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

fn script_input(i: Int, d: VestingDatum, value: Assets) -> Input {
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

fn continuation(d: VestingDatum, value: Assets) -> Output {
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

fn spend(d: VestingDatum, r: StreamRedeemer, i: Int, t: Transaction) -> Bool {
  stream.spend(Some(d), r, ref(i), t)
}

// ---------------------------- Claim (library) ---------------------------------

test claim_partial_ok() {
  // now = 6_000 -> 50% vested, 500_000 must stay locked.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(d, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_more_than_vested_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(d, ada(499_999))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_without_worker_signature_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(d, ada(500_000))],
    interval.between(6_000, 6_100),
    [company_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_full_after_end_ok() {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [],
    interval.between(11_000, 12_000),
    [worker_pkh],
  )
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
  spend(d, Claim, 0, t)
}

test claim_double_satisfaction_fails() fail {
  // Two identical instances, a single continuation: k = 2 requires two.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [continuation(d, ada(1_000_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_two_inputs_two_continuations_ok() {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [continuation(d, ada(500_000)), continuation(d, ada(500_000))],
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
    [continuation(tampered, ada(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_dust_token_in_continuation_fails() fail {
  // Pushing an unlisted token onto the contract UTxO is rejected.
  let d = ada_datum()
  let dirty = ada(500_000)
    |> assets.add(dust_policy, "spam", 1)
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(d, dirty)],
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
    [continuation(d, ada(0))],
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
    [continuation(d, tusd(500_000))],
    interval.between(6_000, 6_100),
    [worker_pkh],
  )
  spend(d, Claim, 0, t)
}

test claim_tusd_more_than_vested_fails() fail {
  let d = tusd_datum()
  let t = tx(
    [script_input(0, d, tusd(total))],
    [continuation(d, tusd(499_999))],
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
    ),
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
  spend(d, Cancel, 0, t)
}

test missing_datum_fails() fail {
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [continuation(d, ada(500_000))],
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
  spend(d, CancelEarly, 0, t)
}

test mixed_claim_and_cancel_early_one_continuation_fails() fail {
  // Two identical streams, one Claim and one CancelEarly: the Claim counts
  // k = 2 identical inputs and needs two continuations.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total)), script_input(1, d, ada(total))],
    [
      continuation(d, ada(500_000)),
      payout(1, ada(500_000)),
      to_company(ada(500_000)),
    ],
    interval.between(6_000, 6_000),
    [company_pkh, worker_pkh],
  )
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
  spend(d, CancelEarly, 0, t)
}

test claim_continuation_other_stake_fails() fail {
  // Moving the locked funds to the same script with another stake key.
  let d = ada_datum()
  let c = Output {
    ..continuation(d, ada(500_000)),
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
    ..continuation(d, ada(500_000)),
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
    [continuation(d, ada(250_000))],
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
  spend(d, CancelEarly, 0, t)
}

test claim_exactly_at_end_ok() {
  // Lower bound == end_time: everything vested, no continuation needed.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(total))],
    [],
    interval.between(11_000, 11_000),
    [worker_pkh],
  )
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
  spend(d, CancelEarly, 0, t)
}

// ---- Documented accepted behaviour (known limitations, see spec/stream.md) ---

test limitation_underfunded_stream_cancel_pays_zero() {
  // LIMITATION: the datum says 1_000_000 but the UTxO only holds 100_000.
  // owed = max(0, held - unvested) = max(0, 100_000 - 500_000) = 0, so the
  // company cancels without paying the worker. The chain does not check the
  // lock; the off-chain must verify held >= total before showing a stream.
  let d = ada_datum()
  let t = tx(
    [script_input(0, d, ada(100_000))],
    [to_company(ada(100_000))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
  spend(d, CancelEarly, 0, t)
}

test limitation_empty_bundle_cancel_early() {
  // LIMITATION: with an empty `vesting` list nothing is protected and the
  // company can cancel without paying. The off-chain must reject empty
  // bundles.
  let d = VestingDatum { ..ada_datum(), vesting: [] }
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.between(5_000, 6_000),
    [company_pkh],
  )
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
  spend(d, CancelEarly, 0, t)
}

test limitation_bad_recovery_time_cancel_never() fail {
  // LIMITATION: with recovery_time <= end_time, Cancel (recovery) is
  // impossible forever; unclaimed funds can never be recovered by the
  // company. The off-chain must enforce end_time < recovery_time.
  let d = VestingDatum { ..ada_datum(), recovery_time: 11_000 }
  let t = tx(
    [script_input(0, d, ada(total))],
    [to_company(ada(total))],
    interval.after(999_999_999),
    [company_pkh],
  )
  spend(d, Cancel, 0, t)
}
