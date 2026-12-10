//// Early cancellation of a salary stream. See `spec/stream.md` §CancelEarly.
////
//// Reuses the ContractsLibrary linear-vesting predicates (`vested_quantity`,
//// `bundle_well_formed`) and its pluggable authorization (`is_authorized`)
//// instead of re-implementing them.

use aiken/collection/list
use aiken/interval.{Finite, is_entirely_before}
use aiken/math
use cardano/assets
use cardano/transaction.{InlineDatum, Output, OutputReference, Transaction}
use contracts_library/authorization
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestedAsset, VestingDatum}

/// Amount of `asset` that the beneficiary is owed when the stream is cancelled
/// at time `at`: everything still held in the UTxO minus what has NOT vested
/// yet at `at`. This accounts for earlier partial claims automatically (the
/// datum keeps the ORIGINAL totals; the UTxO holds what is left). Never < 0.
pub fn owed_to_beneficiary(
  datum: VestingDatum,
  asset: VestedAsset,
  held: Int,
  at: Int,
) -> Int {
  let unvested = asset.total - linear.vested_quantity(
    asset.total,
    datum.start_time,
    datum.end_time,
    at,
  )
  math.max(held - unvested, 0)
}

/// Full validation of a `CancelEarly`.
///
/// - The `locker` credential must be satisfied (signature or withdraw-0).
/// - The spent stream UTxO must carry an inline datum.
/// - Schedule and bundle must be well-formed (`start_time < end_time`, assets
///   strictly ascending, totals >= 0).
/// - The validity range must have a FINITE upper bound and lie entirely before
///   `end_time`. That upper bound is used as "now": since the real inclusion
///   time is never later than it and vesting only grows with time, the worker
///   always gets at least what was really earned.
/// - If anything is owed, there must be an output whose payment credential is
///   the `beneficiary`, whose inline datum is THIS input's `OutputReference`
///   (a unique tag: one output can never pay for two inputs) and which holds,
///   for each vested asset, at least the owed amount.
///
/// Everything else (the unearned part, unlisted tokens, surplus ada) is not
/// constrained: the authorized locker decides where it goes.
pub fn validate_cancel_early(
  datum: VestingDatum,
  own_ref: OutputReference,
  own_input: Output,
  tx: Transaction,
) -> Bool {
  let  
      Transaction {
        outputs,
        validity_range,
        extra_signatories,
        withdrawals,
        ..
      }
    = tx

  // Only the locker (company) may cancel.
  expect
    authorization.is_authorized(datum.locker, extra_signatories, withdrawals)

  // Only inline datums are accepted on the stream input (same rule as the
  // library's Claim), so every stream is handled the same way.
  expect InlineDatum(_) = own_input.datum

  // The datum is untrusted: re-check schedule and bundle.
  expect datum.start_time < datum.end_time
  expect linear.bundle_well_formed(datum.vesting)

  // "now" = finite upper bound; cancelling is only possible before the end.
  // At or after `end_time` everything belongs to the worker (use `Claim`).
  expect Finite(upper) = validity_range.upper_bound.bound_type
  expect is_entirely_before(validity_range, datum.end_time)

  let owed = list.map(
    datum.vesting,
    fn(asset) {
      let held = assets.quantity_of(own_input.value, asset.policy, asset.name)
      (asset, owed_to_beneficiary(datum, asset, held, upper))
    },
  )

  let nothing_owed = list.all(
    owed,
    fn(entry) {
      let (_, amount) = entry
      amount == 0
    },
  )

  if nothing_owed {
    True
  } else {
    let tag = InlineDatum(own_ref)
    list.any(
      outputs,
      fn(output) {
        output.address.payment_credential == datum.beneficiary && output.datum == tag && list.all(
          owed,
          fn(entry) {
            let (asset, amount) = entry
            assets.quantity_of(output.value, asset.policy, asset.name) >= amount
          },
        )
      },
    )
  }
}
