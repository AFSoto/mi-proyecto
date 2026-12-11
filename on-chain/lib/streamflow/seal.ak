//// The stream "seal": a validation token minted by the `stream` validator's own
//// `mint` handler (policy id = the `stream` script hash). See `spec/stream.md`
//// §Seal.
////
//// A seal is minted ONLY into a stream UTxO that is fully funded and has a
//// well-formed inline `VestingDatum`. It never leaves the script: a partial
//// `Claim` moves it to the continuation, and every other exit (`Claim` after
//// the end, `CancelEarly`, `Cancel`) burns it. So "this UTxO holds a seal" means
//// "this UTxO is a genuine, correctly funded stream".

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto
use aiken/interval.{Finite}
use aiken/primitive/bytearray
use cardano/address.{Script}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Output, OutputReference, Transaction, find_input,
}
use contracts_library/vesting/linear
use contracts_library/vesting/types.{VestingDatum}

/// Redeemer of the `stream` mint handler.
pub type SealRedeemer {
  /// Mint one seal per new stream. `seed` is a UTxO spent by this same
  /// transaction; the seals are named `seal_name(seed, 0..n-1)`.
  CreateStreams { seed: OutputReference }
  /// Burn seals (only negative quantities). Used together with a `Claim`
  /// after the end, a `CancelEarly` or a `Cancel`.
  BurnSeals
}

/// Asset name of the `index`-th seal created with `seed`:
/// `blake2b_256(tx_id (32 bytes) ++ output_index (2 bytes, big-endian)
/// ++ index (2 bytes, big-endian))`. A seed UTxO can be spent only once, so
/// every name is unique forever.
pub fn seal_name(seed: OutputReference, index: Int) -> AssetName {
  seed.transaction_id
    |> bytearray.concat(bytearray.from_int_big_endian(seed.output_index, 2))
    |> bytearray.concat(bytearray.from_int_big_endian(index, 2))
    |> crypto.blake2b_256()
}

/// Tokens of `policy` held in `value`, as `(name, quantity)` pairs.
pub fn seals_in(value: Assets, policy: PolicyId) -> Pairs<AssetName, Int> {
  value |> assets.tokens(policy) |> dict.to_pairs()
}

/// A stream datum acceptable at creation: `start < end < recovery`, a
/// non-empty bundle, strictly ascending (no duplicates), every `total > 0`,
/// and no asset of our own `policy` listed: a seal is never "money" (otherwise
/// a stream could list its own seal as its only asset and leave the real value
/// unprotected).
pub fn well_formed_stream(datum: VestingDatum, policy: PolicyId) -> Bool {
  and {
    datum.start_time < datum.end_time,
    datum.end_time < datum.recovery_time,
    datum.vesting != [],
    linear.bundle_well_formed(datum.vesting),
    list.all(datum.vesting, fn(asset) { asset.total > 0 }),
    list.all(datum.vesting, fn(asset) { asset.policy != policy }),
  }
}

/// `output` (which holds one freshly minted seal, alone) is a genuine new
/// stream: at this script (payment credential `Script(policy)`), inline
/// well-formed `VestingDatum`, holding at least `total` of every listed asset,
/// nothing but ada / listed assets / the seal, no reference script.
fn is_new_stream(output: Output, policy: PolicyId) -> Bool {
  expect InlineDatum(raw) = output.datum
  expect datum: VestingDatum = raw
  and {
    output.address.payment_credential == Script(policy),
    output.reference_script == None,
    well_formed_stream(datum, policy),
    // Fully funded.
    list.all(
      datum.vesting,
      fn(asset) {
        assets.quantity_of(output.value, asset.policy, asset.name) >= asset.total
      },
    ),
    // Clean: only ada, listed assets and our own (single) seal.
    list.all(
      assets.flatten(output.value),
      fn(entry) {
        let (p, n, _) = entry
        p == assets.ada_policy_id || p == policy || list.any(
          datum.vesting,
          fn(asset) { asset.policy == p && asset.name == n },
        )
      },
    ),
  }
}

/// `CreateStreams { seed }`:
/// 1. the seed is spent by this transaction;
/// 2. every minted token of this policy has quantity +1 (no burning here);
/// 3. the n distinct minted names are exactly `seal_name(seed, 0..n-1)`;
/// 4. one pass over the outputs: every output holding a freshly minted seal
///    holds that seal alone (quantity 1, no other token of the policy) and is
///    a genuine new stream; there are exactly n such outputs.
///
/// Since a fresh name has a total supply of exactly 1 (minted once, held by no
/// input), n outputs with one fresh seal each carry the n different seals.
/// Outputs holding only OLD seals (continuations of streams spent in the same
/// transaction) are skipped here; the spend handler checks them.
pub fn validate_create(
  seed: OutputReference,
  policy: PolicyId,
  tx: Transaction,
) -> Bool {
  expect Some(_) = find_input(tx.inputs, seed)
  let minted = assets.tokens(tx.mint, policy)
  let n = dict.size(minted)
  expect n > 0
  expect
    list.all(
      dict.to_pairs(minted),
      fn(entry) {
        let Pair(_, quantity) = entry
        quantity == 1
      },
    )
  expect
    list.all(
      list.range(0, n - 1),
      fn(i) { dict.has_key(minted, seal_name(seed, i)) },
    )
  let new_streams = list.foldr(
    tx.outputs,
    0,
    fn(output, count) {
      let own = seals_in(output.value, policy)
      let fresh = list.count(
        own,
        fn(entry) {
          let Pair(name, _) = entry
          dict.has_key(minted, name)
        },
      )
      if fresh == 0 {
        count
      } else {
        expect [Pair(_, 1)] = own
        expect is_new_stream(output, policy)
        count + 1
      }
    },
  )
  new_streams == n
}

/// `BurnSeals`: only burning (all quantities of this policy negative).
pub fn validate_burn(policy: PolicyId, tx: Transaction) -> Bool {
  let minted = seals_in(tx.mint, policy)
  minted != [] && list.all(
    minted,
    fn(entry) {
      let Pair(_, quantity) = entry
      quantity < 0
    },
  )
}

/// Is seal `name` burned (exactly -1) in this transaction?
pub fn is_burned(tx: Transaction, policy: PolicyId, name: AssetName) -> Bool {
  assets.quantity_of(tx.mint, policy, name) == -1
}

/// Copy of `tx` whose continuations of `own_input` (same full address and
/// same datum) no longer show tokens of `policy`. Used to call the library's
/// `validate_claim` unchanged: it only inspects those outputs, and
/// its "clean continuation" check still rejects every other unlisted token.
/// The seal itself is checked separately and strictly by `claim_keeps_seal`.
/// Other outputs are left untouched (cheaper).
pub fn without_seals(
  tx: Transaction,
  policy: PolicyId,
  own_input: Output,
) -> Transaction {
  Transaction {
    ..tx,
    outputs: list.map(
      tx.outputs,
      fn(o) {
        if o.address == own_input.address && o.datum == own_input.datum {
          let own = assets.restricted_to(o.value, [policy])
          Output { ..o, value: assets.merge(o.value, assets.negate(own)) }
        } else {
          o
        }
      },
    ),
  }
}

/// Seal rule for `Claim`, reading "now" like the library (finite lower bound):
/// - before `end_time` (partial claim): exactly one output holds the seal,
///   and it is a continuation (same full address, same datum) whose only token
///   of this policy is this seal (quantity 1);
/// - at or after `end_time` (final claim): the seal is burned.
pub fn claim_keeps_seal(
  datum: VestingDatum,
  own_input: Output,
  policy: PolicyId,
  name: AssetName,
  tx: Transaction,
) -> Bool {
  expect Finite(now) = tx.validity_range.lower_bound.bound_type
  if now >= datum.end_time {
    is_burned(tx, policy, name)
  } else {
    expect [output] = list.filter(
      tx.outputs,
      fn(o) { assets.quantity_of(o.value, policy, name) != 0 },
    )
    and {
      output.address == own_input.address,
      output.datum == own_input.datum,
      seals_in(output.value, policy) == [Pair(name, 1)],
    }
  }
}
