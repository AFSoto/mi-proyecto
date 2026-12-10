//// Irrevocable vesting tranches (team / investors). See `spec/stream.md`
//// §Tramos.
////
//// Thin wrapper over the ContractsLibrary reference validator: no logic of our
//// own. A vesting schedule with several tranches is built OFF-CHAIN as several
//// `linear_vesting` instances (one UTxO per tranche) in a single transaction.
//// Unlike `stream`, the locker can NOT cancel early here: only `Claim` by the
//// beneficiary and `Cancel` by the locker after `recovery_time`.

use aiken/interval
use cardano/address
use cardano/assets
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{
  Cancel, Claim, VestedAsset, VestingDatum, VestingRedeemer,
}

validator linear_vesting {
  spend(
    datum: Option<VestingDatum>,
    redeemer: VestingRedeemer,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(vesting_datum) = datum
    when redeemer is {
      Claim -> {
        expect Some(own_input) = find_input(self.inputs, own_ref)
        linear.validate_claim(vesting_datum, own_input.output, self)
      }
      Cancel -> linear.validate_cancel(vesting_datum, self)
    }
  }

  else(_) {
    fail
  }
}

// --------------------------------- TESTS --------------------------------------
// One tranche: 1_000 tokens of a project token, cliff-like window
// [9_000, 10_000] (the whole tranche unlocks within one second).

const investor_pkh = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const project_pkh = #"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const token_policy = #"dddddddddddddddddddddddddddddddddddddddddddddddddddddddd"

fn tranche() -> VestingDatum {
  VestingDatum {
    beneficiary: address.VerificationKey(investor_pkh),
    locker: address.VerificationKey(project_pkh),
    vesting: [VestedAsset { policy: token_policy, name: "PRJ", total: 1_000 }],
    start_time: 9_000,
    end_time: 10_000,
    recovery_time: 100_000,
  }
}

fn tranche_address() -> address.Address {
  address.from_script(
    #"cccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  )
}

fn prj(n: Int) -> assets.Assets {
  assets.from_lovelace(2_000_000)
    |> assets.add(token_policy, "PRJ", n)
}

fn tranche_ref(i: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"2222222222222222222222222222222222222222222222222222222222222222",
    output_index: i,
  }
}

fn tranche_input(i: Int, d: VestingDatum) -> Input {
  Input {
    output_reference: tranche_ref(i),
    output: Output {
      address: tranche_address(),
      value: prj(1_000),
      datum: InlineDatum(d),
      reference_script: None,
    },
  }
}

fn tranche_continuation(d: VestingDatum, n: Int) -> Output {
  Output {
    address: tranche_address(),
    value: prj(n),
    datum: InlineDatum(d),
    reference_script: None,
  }
}

fn vesting_tx(
  inputs: List<Input>,
  outputs: List<Output>,
  range: interval.Interval,
  signer: ByteArray,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs,
    outputs,
    validity_range: range,
    extra_signatories: [signer],
  }
}

fn tranche_tx(range: interval.Interval, signer: ByteArray) -> Transaction {
  vesting_tx([tranche_input(0, tranche())], [], range, signer)
}

fn vspend(d: VestingDatum, r: VestingRedeemer, i: Int, t: Transaction) -> Bool {
  linear_vesting.spend(Some(d), r, tranche_ref(i), t)
}

/// Linear (non-cliff) tranche: 1_000 PRJ between 0 and 10_000 ms.
fn linear_tranche() -> VestingDatum {
  VestingDatum { ..tranche(), start_time: 0, end_time: 10_000 }
}

test tranche_claim_after_cliff_ok() {
  let t = tranche_tx(interval.between(10_000, 10_100), investor_pkh)
  vspend(tranche(), Claim, 0, t)
}

test tranche_claim_before_cliff_fails() fail {
  // Nothing may leave before the window: no continuation -> rejected.
  let t = tranche_tx(interval.between(8_000, 8_100), investor_pkh)
  vspend(tranche(), Claim, 0, t)
}

test tranche_project_cannot_cancel_before_recovery() fail {
  // Irrevocable: the project can only recover after recovery_time.
  let t = tranche_tx(interval.after(9_500), project_pkh)
  vspend(tranche(), Cancel, 0, t)
}

test tranche_project_recovers_after_recovery_ok() {
  let t = tranche_tx(interval.after(100_001), project_pkh)
  vspend(tranche(), Cancel, 0, t)
}

test tranche_partial_claim_with_continuation_ok() {
  // At 4_000 ms, 400 PRJ vested: 600 must stay under the same datum.
  let d = linear_tranche()
  let t = vesting_tx(
    [tranche_input(0, d)],
    [tranche_continuation(d, 600)],
    interval.between(4_000, 4_100),
    investor_pkh,
  )
  vspend(d, Claim, 0, t)
}

test tranche_partial_claim_too_much_fails() fail {
  let d = linear_tranche()
  let t = vesting_tx(
    [tranche_input(0, d)],
    [tranche_continuation(d, 599)],
    interval.between(4_000, 4_100),
    investor_pkh,
  )
  vspend(d, Claim, 0, t)
}

test two_identical_tranches_two_continuations_ok() {
  // k = 2 identical tranches claimed together: two separate continuations.
  let d = linear_tranche()
  let t = vesting_tx(
    [tranche_input(0, d), tranche_input(1, d)],
    [tranche_continuation(d, 600), tranche_continuation(d, 600)],
    interval.between(4_000, 4_100),
    investor_pkh,
  )
  vspend(d, Claim, 0, t) && vspend(d, Claim, 1, t)
}

test two_identical_tranches_one_continuation_fails() fail {
  // A single continuation (even holding both remainders) cannot serve both.
  let d = linear_tranche()
  let t = vesting_tx(
    [tranche_input(0, d), tranche_input(1, d)],
    [tranche_continuation(d, 1_200)],
    interval.between(4_000, 4_100),
    investor_pkh,
  )
  vspend(d, Claim, 0, t)
}
