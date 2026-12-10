//// Redeemer of the `stream` validator (salary streams).
//// See `spec/stream.md`.
////
//// The datum is NOT redefined here: `stream` uses the ContractsLibrary
//// `contracts_library/vesting/types.{VestingDatum}` as-is, so a stream UTxO
//// has exactly the same on-chain state as a linear-vesting UTxO.

/// Actions on a stream UTxO. Constructor indexes are part of the off-chain ABI:
/// `Claim` = 0 and `Cancel` = 1 match the library's `VestingRedeemer`, and
/// `CancelEarly` = 2 is the action this project adds.
pub type StreamRedeemer {
  /// Beneficiary (worker) withdraws what has vested so far. Library logic.
  Claim
  /// Locker (company) recovers whatever is left after `recovery_time`.
  /// Library logic, unchanged.
  Cancel
  /// Locker (company) stops the stream before `end_time`: the worker gets
  /// everything earned up to the validity range's UPPER bound, the locker may
  /// take back only the unearned part.
  CancelEarly
}
