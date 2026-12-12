# Stream protocol (salary streams and vesting tranches)

> Specification of the `stream` and `linear_vesting` validators. Both are built
> on the IOG **ContractsLibrary** (`input-output-hk/contracts-library-aiken`
> v0.2.0, module `contracts_library/vesting/linear`). The library's own spec is
> the reference for everything marked "library":
> <https://github.com/input-output-hk/contracts-library/blob/v0.2.0/docs/vesting/spec.md>

## Overview

A **company** (the *locker*) locks money or tokens at a script address for a
**worker** (the *beneficiary*). The money unlocks continuously, millisecond by
millisecond, between `start_time` and `end_time`. At any moment the worker can
withdraw what has been earned so far (`Claim`). Unlike plain linear vesting, the
company can **stop the stream early** (`CancelEarly`): the worker is paid
everything earned up to that moment and the company takes back only the part
that has not been earned yet.

Every genuine stream carries a **seal**: a token minted by the `stream`
script itself, only when the stream is created fully funded and with a valid
datum. `Claim` and `CancelEarly` refuse any UTxO without its seal, so a fake or
underfunded UTxO at the script address is never treated as a stream.

Vesting **tranches** for a project's team or investors use the same state, but
with the library's validator as-is (`linear_vesting`), which has no early
cancel: once locked, the tokens belong to the beneficiary on schedule.

## Actors

| Actor | Datum field | Role |
|-------|-------------|------|
| Company / project | `locker` | Funds the stream. Can stop it early (`stream` only). Can recover leftovers after `recovery_time`. |
| Worker / investor | `beneficiary` | Withdraws what has vested. Is always paid what was earned when the stream is stopped. |

Both are a `Credential`: a key (authorizes by **signing** the transaction) or a
script such as a multisig or DAO (authorizes by running as a **withdraw-0** in
the transaction). This is the library's `authorization.is_authorized`.

## Assets

Any mix of ada and native tokens (for example the test stablecoin `tUSD`). Each
listed asset unlocks on the same linear schedule.

The protocol mints one token per stream: the **seal** (policy id = hash of
the `stream` script, quantity 1, unique name). It is not money; it only proves
that the UTxO is a genuine stream. See [Seal](#seal).

Only the assets listed in the datum's `vesting` field are protected by the
schedule. Ada that is not listed (for example the ~2 ada min-UTxO deposit of a
`tUSD` stream) is not protected: on `Claim` the worker may take it, on
`CancelEarly` the company may take it.

## Datum (shared by both validators)

The library's `VestingDatum`, unchanged, as an **inline** datum. It never
changes during the life of the stream.

| Field | Type | Meaning |
|-------|------|---------|
| `beneficiary` | `Credential` | The worker. |
| `locker` | `Credential` | The company. |
| `vesting` | `List<VestedAsset { policy, name, total }>` | The ORIGINAL amounts. Sorted strictly ascending by `(policy, name)` (ada `("", "")` first), every `total >= 0`. |
| `start_time` | `Int` (POSIX ms) | Vesting starts. |
| `end_time` | `Int` (POSIX ms) | Everything is vested. |
| `recovery_time` | `Int` (POSIX ms) | After this the company may recover leftovers. Must be `> end_time`. |

Vested amount at time `t` (library `linear.vested_quantity`, rounded down):

```
vested(T, t) = 0                                     if t <= start_time
             = T                                     if t >= end_time
             = floor(T * (t - start_time) / (end_time - start_time))   otherwise
```

## Validators

### `stream` (mint + spend, no parameters)

One multi-purpose validator: its `mint` handler issues and burns seals (see
[Seal](#seal)), its `spend` handler guards the streams. Because it is the same
script, the seal policy id is exactly the script hash: no parameter and no
circular dependency.

Every spend first requires: a datum, the own input found, and the own address
being a script address (its hash = seal policy id). Then the spend redeemer
`StreamRedeemer` (constructor indexes are part of the off-chain ABI):

| Redeemer | Index | Who | Logic |
|----------|-------|-----|-------|
| `Claim` | 0 | worker | Library `linear.validate_claim` + seal rule. |
| `Cancel` | 1 | company | Library `linear.validate_cancel` (recovery after `recovery_time`) + burn the seal if there is one. |
| `CancelEarly` | 2 | company | New, `streamflow/cancel_early.validate_cancel_early` + seal required and burned. |

`Claim` and `Cancel` use the same indexes as the library's `VestingRedeemer`.

#### `Claim` (library)

- The worker's credential is satisfied.
- `start_time < end_time`; bundle sorted and with `total >= 0`.
- The validity range has a **finite lower bound**; it is used as "now".
- Before `end_time`: for each spent stream UTxO there is a **continuing
  output** at the same full script address with the **same inline datum**,
  holding at least `total - vested(now)` of each listed asset, and nothing
  else than ada and listed assets, and no reference script. If `k` inputs share
  the same address and datum, there must be at least `k` such outputs, each one
  holding the full remainder.
- At or after `end_time`: no continuing output, the worker can take everything.
- **Seal (ours).** The input holds exactly one seal (1 token of the script's
  policy). Before `end_time` exactly one output holds it, and that output is a
  continuation (same full address, same datum) whose only token of the policy
  is this seal. At or after `end_time` the seal is burned (`-1`) in the same
  transaction.

How the library is reused despite the seal: the library's clean-continuation
check rejects any unlisted token, and the seal is unlisted. We do **not** relax
that check. We call `linear.validate_claim` unchanged, on a copy of the
transaction whose outputs have the tokens of our own policy removed
(`seal.without_seals`). Every other unlisted token is still rejected by the
library. Our own tokens are checked separately and strictly: the seal of the
spent input must be alone (quantity 1, no other seal) in exactly one
continuation. A second seal cannot hide in that continuation (the "only token
of the policy" rule), and a fresh seal can only be minted into its own new
stream (see [Seal](#seal)).

#### `Cancel` (library, recovery)

- The company's credential is satisfied.
- `start_time < end_time < recovery_time`.
- The validity range is entirely after `recovery_time`.
- No output is constrained (the company takes whatever is left, including
  vested but never claimed funds).
- **Seal (ours).** If the input holds a seal, it must be burned in the same
  transaction. If it holds **no** seal (a UTxO sent to the script by mistake),
  `Cancel` is still allowed under the library rules: this is the rescue path,
  so the locker named in that datum can recover it after `recovery_time`. More
  than one token of the policy: rejected (cannot happen for real streams).

#### `CancelEarly` (new)

All of the following must hold:

1. **Company authorization.** The `locker` credential is satisfied.
2. **Inline datum.** The spent stream UTxO carries an inline datum (same rule
   as the library's `Claim`); a datum hash is rejected.
3. **Sane datum.** `start_time < end_time`, and the bundle is sorted strictly
   ascending with every `total >= 0` (library `linear.bundle_well_formed`).
4. **Finite upper bound.** The validity range has a finite upper bound `u`.
5. **Before the end.** The validity range lies entirely before `end_time`
   (`u < end_time` if the bound is inclusive, `u <= end_time` if exclusive).
6. **Worker paid.** For each listed asset, the worker is owed
   `owed = max(0, held - (total - vested(total, u)))`, where `held` is what the
   spent UTxO holds of that asset. If some `owed > 0`, the transaction must
   contain an output that:
   - has `beneficiary` as its **payment credential** (any stake part),
   - carries the **inline datum equal to the spent input's
     `OutputReference`** (the "tag"),
   - holds at least `owed` of every listed asset.

   If every `owed` is 0 (for example, cancelling before `start_time`), no
   payout output is required.

   The payout is a normal output, so it needs its own min-ada. For a `tUSD`
   stream the company adds that ada (from the stream's min-ada deposit or its
   wallet); it is not taken from the worker's `tUSD`.

7. **Seal (ours).** The input holds exactly one seal, and it is burned in the
   same transaction.

Nothing else is constrained: the unearned part, unlisted tokens and unlisted ada
go wherever the (authorized) company decides, normally back to itself.

`owed` uses what the UTxO **still holds**, not the original total, so earlier
partial claims are taken into account. Example: total 1,000,000, the worker
already claimed 200,000 (UTxO holds 800,000); at `u` half is vested, so the
unearned part is 500,000 and the worker must get 800,000 - 500,000 = 300,000.

## Seal

### Minting policy (`stream` mint handler)

Redeemer `SealRedeemer`:

| Redeemer | Index | Fields | Use |
|----------|-------|--------|-----|
| `CreateStreams` | 0 | `seed: OutputReference` | Create 1 or more streams. |
| `BurnSeals` | 1 | none | Burn seals (with `Claim` after the end, `CancelEarly`, `Cancel`). |

**Seal name.** `seal_name(seed, i) = blake2b_256(seed.transaction_id ++
int_to_bytes_be(seed.output_index, 2) ++ int_to_bytes_be(i, 2))` (32 bytes;
`transaction_id` raw 32 bytes, then 2-byte big-endian output index, then
2-byte big-endian stream index). The seed UTxO is spent in the creation
transaction, and a UTxO can be spent only once, so no name can ever be minted
twice.

`CreateStreams { seed }` accepts only if:

1. `seed` is one of the transaction inputs.
2. The transaction mints `n >= 1` distinct names of this policy, each with
   quantity **+1** and each equal to one of `seal_name(seed, 0) ..
   seal_name(seed, n-1)`. No burning in the same transaction.
3. For each minted seal, **exactly one output** contains it, and that output:
   - is at this script (payment credential = own hash; the stake part is free),
   - holds this seal and **no other** token of the policy (quantity 1),
   - has an **inline** `VestingDatum` (a datum hash or a non-`VestingDatum`
     fails),
   - has a well-formed datum: `start_time < end_time < recovery_time`, a
     **non-empty** bundle, strictly ascending (no duplicates), every
     `total > 0`, and **no asset of the seal policy itself** in the bundle,
   - is **fully funded**: for every listed asset, value `>= total`,
   - holds nothing else than ada, listed assets and the seal,
   - has no reference script.

Why the bundle may not list the seal policy: otherwise a stream could list its
own seal (`total: 1`) as its only asset and lock 1M ada unlisted. The UTxO
"holds" the seal, so it would pass the funding rule, but on `CancelEarly` the
worker would be owed 0 and the company would take everything; with
`[ada, own seal]` partial claims would be blocked until the end (tests
`create_vesting_lists_own_policy_fails`,
`create_vesting_lists_ada_and_own_policy_fails`). A seal is never money.

How it is checked (one pass, linear cost): the mint handler first checks the
quantities (+1 each) and that the n minted names are exactly
`seal_name(seed, 0..n-1)`; then it walks the outputs once. Every output holding
a freshly minted seal must hold it alone and be a genuine new stream, and there
must be exactly n such outputs. A fresh name has a total supply of 1 (it was
never minted before and no input holds it), so the ledger's value balance
makes those n outputs carry the n different seals. Outputs holding only OLD
seals (continuations of streams claimed in the same transaction) are skipped
by the mint handler and checked by the spend handler, so a partial `Claim` and
a creation can share a transaction (test `claim_partial_plus_create_same_tx_ok`).

Several streams can be created in one transaction (one seal and one output
each); each output is checked on its own, so this adds no new attack surface.

**Create and close never share a transaction.** The ledger gives one redeemer
per policy in a transaction: `CreateStreams` accepts only `+1` quantities and
`BurnSeals` only negative ones. So creating streams and closing sealed streams
(`CancelEarly`, `Claim` after the end, `Cancel` of a sealed stream, which all
burn) need two separate transactions (test
`create_while_burning_existing_seal_fails`).

`BurnSeals` accepts only if the transaction mints at least one token of the
policy and **all** quantities are negative. Only the holder of a seal can burn
it (ledger balance), and the holder is always the script, so a burn can only
happen while a stream is being spent under the spend rules above.

The datum's people are not checked at creation: anyone can create a stream
with their own money. The off-chain shows a stream to a worker only if the
worker is its `beneficiary`.

### Life cycle

```
create (CreateStreams, +1)  ->  stream UTxO with seal
partial Claim               ->  seal moves to the continuation (same datum)
Claim after end_time        ->  seal burned (-1)
CancelEarly                 ->  seal burned (-1)
Cancel after recovery_time  ->  seal burned (-1)
```

The seal **never leaves the script**. Without that, a seal taken from a real
stream could be put into a fake, unfunded UTxO and make it look genuine. Every
exit is closed: a partial `Claim` must keep it alone in a funded continuation
with the same datum, and every other path must burn it.

What a seal guarantees: the UTxO was created with a valid datum and at least
`total` of every listed asset, and since then only `Claim` (which leaves at
least `total - vested(now)`) has taken value from it. So at any time
`held >= total - vested(last claim time)`, and on `CancelEarly` the worker gets
at least `vested(u) - vested(last claim time)`, which is exactly what was
earned and not yet claimed.

### `linear_vesting` (spending, no parameters)

The library's reference validator, re-exported as a thin wrapper so it appears
in our blueprint. Redeemer is the library's `VestingRedeemer` (`Claim` = 0,
`Cancel` = 1). Rules: exactly the library's `Claim` and `Cancel` above. There
is **no** early cancel: tranches are irrevocable for the project.

## Tranches (design decision)

A vesting with several tranches (for example 25% every 6 months) is **not** a
new validator. It is built off-chain as **one `linear_vesting` UTxO per
tranche**, all created in a single transaction. Each tranche has its own datum
and its own dates.

- Linear tranche: `start_time` and `end_time` are the tranche's window.
- Cliff tranche (all at once on a date `D`): `start_time = D - 1000`,
  `end_time = D` (the tranche unlocks within one second).

Why: it reuses audited library code with no new on-chain logic, each tranche is
independent (a problem in one cannot affect another), and the library already
protects multiple instances in the same transaction (see double satisfaction
below). The cost is one UTxO (and its min-ada) per tranche.

If a project wants tranches that the company *can* stop (for example employee
vesting that ends when the employee leaves), it creates the tranches at the
`stream` address instead; each tranche can then be cancelled early on its own.

## Transactions

### Create streams (mint `CreateStreams`)

| | |
|---|---|
| Inputs | Company wallet UTxOs, one of them chosen as the `seed`. |
| Mint | `+1` of `seal_name(seed, i)` for `i = 0..n-1` under the `stream` policy, redeemer `CreateStreams { seed }`. The `stream` script (or a reference to it) is attached as the minting script. |
| Outputs | Stream `i`: at the `stream` address, inline `VestingDatum`, value = `total` of each listed asset + min-ada + seal `i`. Optionally ONE platform fee output (see "Platform fee"). |

The chain now checks the datum and the funding of `stream` UTxOs at creation
(see [Seal](#seal)). A UTxO sent to the address without minting a seal is not a
stream.

### Create tranches (no script runs)

| | |
|---|---|
| Inputs | Company wallet UTxOs. |
| Outputs | One UTxO per tranche at the `linear_vesting` address, inline `VestingDatum`, holding at least `total` of each listed asset plus min-ada. Plus ONE platform fee output over the summed totals of all tranches (see "Platform fee"). |

For tranches the builder MUST enforce `start_time < end_time < recovery_time`,
a sorted bundle with `total > 0`, an inline datum and no unlisted tokens. **The
chain does not check this** for `linear_vesting` (library design).

### Claim

| | |
|---|---|
| Inputs | The stream UTxO(s), redeemer `Claim`. |
| Validity | Lower bound = "now" (finite). |
| Signers | Worker. |
| Mint | After the end only: `-1` of the seal, redeemer `BurnSeals`. |
| Outputs | Before the end: per stream, one continuation with the same datum holding the remainder **and its seal**. The rest to the worker. |

### Cancel early

| | |
|---|---|
| Inputs | The stream UTxO(s), redeemer `CancelEarly`. |
| Validity | Finite upper bound `u`, strictly before `end_time`. The off-chain sets `u` a little after the current time (for example +5 min). |
| Signers | Company. |
| Mint | `-1` of each cancelled stream's seal, redeemer `BurnSeals`. |
| Outputs | Per input: one payout to the worker tagged with that input's `OutputReference` as inline datum, holding at least `owed`. The rest to the company. |

### Recover (after `recovery_time`)

| | |
|---|---|
| Inputs | The stream UTxO(s), redeemer `Cancel`. |
| Validity | Lower bound `> recovery_time`. |
| Signers | Company. |
| Mint | `-1` of the seal, redeemer `BurnSeals` (nothing for an unsealed UTxO). |
| Outputs | Free. |

## Security decisions, in plain words

1. **The worker is never underpaid on cancel (upper bound).** A script cannot
   read the clock; it only knows the transaction's validity window, and the
   transaction lands somewhere inside it. On `CancelEarly` we compute the
   worker's share at the **end** of the window. Earned money only grows with
   time, so the worker gets at least what was really earned when the
   transaction landed. If the company sets a later window end, it only pays the
   worker more. An open window (no end) is rejected.
2. **The worker never takes too much on claim (lower bound).** On `Claim` the
   library computes the share at the **start** of the window, so the worker can
   never withdraw money that is not earned yet. An open start is rejected.
3. **No cancelling after the end.** Once `end_time` is reached everything
   belongs to the worker. `CancelEarly` is rejected if any part of the window
   is at or after `end_time`. After the end the worker uses `Claim`; the
   company can only recover what the worker left, via `Cancel`, after
   `recovery_time` (a grace period the company chose when creating the stream).
4. **Only the right person acts.** `Claim` needs the worker; `CancelEarly` and
   `Cancel` need the company. A third party can do nothing.
5. **One payment cannot count twice (double satisfaction).** If a company
   cancels two identical streams in one transaction, a single output must not
   be accepted as the payment for both. Each payout carries, as its datum, the
   reference of the exact UTxO it pays for, and references are unique on the
   chain. So each cancelled stream needs its own payout. For `Claim`, the
   library counts identical inputs and requires as many separate continuations.
6. **The rules cannot be edited mid-way.** On `Claim`, the money that stays
   locked must go back to the same address with exactly the same datum. A
   changed date, amount or person is not accepted as a continuation.
7. **No junk on the contract.** A `Claim` continuation can only hold ada and the
   listed assets, and no reference script, so nobody can attach spam tokens
   that make later transactions expensive.
8. **The payment is in the right asset.** The worker's payout is checked per
   listed asset (policy and name). Paying `tUSD` streams in ada, or any other
   token, is rejected.
9. **Bad datums fail closed.** `start_time >= end_time`, negative totals or an
   asset listed twice are rejected by both `Claim` and `CancelEarly`. The real
   danger of a duplicated asset is in `Claim`: the continuation is checked once
   per entry, so it would protect only one copy and the worker could take the
   other copy early. In `CancelEarly` a duplicate would actually favour the
   worker (each entry demands its own `held - unvested`), but it is rejected
   too, for consistency.
10. **Earlier claims are respected.** The worker's share on cancel is computed
    from what the UTxO still holds, so a worker who already claimed part is
    still paid the rest of what was earned, not less and not twice.
11. **Inline datum only.** Both `Claim` (library) and `CancelEarly` reject a
    stream UTxO whose datum is only a hash, so every stream is read the same
    way.
12. **Only genuine streams count (seal).** A stream is created by minting a
    seal, and the chain mints it only if the datum is valid and all the money is
    deposited. `Claim` and `CancelEarly` reject a UTxO without the seal, or with
    a look-alike token from another policy. The seal can never leave the script
    (it follows the money or is burned), so it cannot be moved onto a fake
    UTxO. This closes the "underfunded or fake stream pays the worker nothing
    on cancel" problem.

## Invariants

1. **S1 Earned is paid.** For a correctly funded stream (I7 of the library),
   after any valid `CancelEarly` at window end `u`, the worker has received, in
   total (claims + payout), at least `vested(total, u)` of each listed asset,
   which is at least what was vested at inclusion time.
2. **S2 Unearned is protected from the worker.** After any valid `Claim` at
   window start `t`, at least `total - vested(total, t)` of each listed asset
   remains locked under the same datum (library I2).
3. **S3 Authorization.** `Claim` needs the beneficiary; `CancelEarly` and
   `Cancel` need the locker.
4. **S4 Timing.** `CancelEarly` only strictly before `end_time` (finite upper
   bound); `Cancel` only strictly after `recovery_time`.
5. **S5 One payout per stream.** Every `CancelEarly` input is paid by an output
   tagged with its own `OutputReference`; distinct inputs never share a payout.
6. **S6 Immutable schedule.** The datum never changes (library I3).
7. **S7 Seal integrity.** Every token of the `stream` policy is, at all times,
   either alone in a stream UTxO at the script (quantity 1, with the datum it
   was created with) or burned. A sealed UTxO was created fully funded with a
   well-formed datum and has since only lost what `Claim` allowed.

## Known limitations and open points

- **Fixed by the seal: underfunded, empty or fake streams.** Before the seal,
  anyone could create a UTxO at the `stream` address with any datum and too
  little money; on `CancelEarly`, `owed = max(0, held - unvested)` could be 0
  and the worker got nothing. Now such a UTxO has no seal, so `Claim` and
  `CancelEarly` reject it (tests `cancel_early_unsealed_underfunded_fails`,
  `cancel_early_unsealed_empty_bundle_fails`, `claim_unsealed_fails`), and the
  mint refuses to seal it (tests `create_*_fails`). The off-chain must still
  list only UTxOs holding exactly one token of the `stream` policy.
- **Unsealed UTxOs.** Value sent to the `stream` address without a seal can
  only leave through `Cancel` after `recovery_time`, by the locker named in its
  datum (rescue path). `Cancel` does not require an inline datum: a datum hash
  also works if the transaction provides the datum and it decodes as a
  `VestingDatum` with `start < end < recovery`. Only a UTxO with no datum, or a
  datum that does not decode as a valid `VestingDatum`, is stuck forever.
- **Tranches are not sealed.** `linear_vesting` keeps the library behaviour:
  the lock is not validated on-chain and the builder must reject bad datums.
  There is no early cancel there, so an underfunded tranche can not be used to
  underpay anyone; it would only show wrong numbers. The off-chain must check
  `held >= total` before showing a tranche.
- **Payout stake credential is free.** The payout must be at the worker's
  payment credential, but the company chooses the stake part (test
  `limitation_payout_with_company_stake_accepted`). The money is still only
  spendable by the worker; at worst the staking rewards of that ada go
  elsewhere until the worker moves it. The off-chain must pay to the worker's
  own base address (payment and stake credential of the worker).
- **`recovery_time <= end_time` blocks recovery forever.** With such a datum the
  library's `Cancel` is never accepted. For streams the mint now refuses such a
  datum (test `create_recovery_not_after_end_fails`); for tranches the builder
  must enforce `end_time < recovery_time`.
- **Payout min-ada.** Every payout output needs min-ada; the company provides
  it. A worker owed a tiny amount of a token still receives an output with
  ~1-2 ada attached.
- **Script beneficiaries.** If the worker is a script, the payout lands at that
  script's address with an `OutputReference` datum; that script must accept such
  a datum or the funds may be stuck. Key beneficiaries are recommended.
- **Unlisted value.** Surplus ada or tokens not in `vesting` are not protected
  (library behaviour). The builder should lock exactly the listed amounts plus
  min-ada.
- **Validity window length.** The ledger limits how far in the future the
  window can end; the off-chain keeps the window short (minutes).

## Implementation

- Redeemer: `on-chain/lib/streamflow/redeemer.ak`.
- `CancelEarly` logic: `on-chain/lib/streamflow/cancel_early.ak`.
- Seal (mint rules, name, claim/burn rules): `on-chain/lib/streamflow/seal.ak`.
- Validators: `on-chain/validators/stream.ak` (`stream`) and
  `on-chain/validators/vesting.ak` (`linear_vesting`), with unit tests.
- Library: `contracts_library/vesting/linear` (`validate_claim`,
  `validate_cancel`, `vested_quantity`, `bundle_well_formed`),
  `contracts_library/authorization` (`is_authorized`),
  `contracts_library/vesting/types` (`VestingDatum`, `VestedAsset`,
  `VestingRedeemer`).
- Compiled validators: `blueprint/plutus.json` (`stream.stream.mint`,
  `stream.stream.spend`, `vesting.linear_vesting.spend`). `mint` and `spend`
  of `stream` share the same compiled code and hash (= seal policy id).

## Batch limits (recommended for the off-chain)

Measured with `aiken check` (tests `batch_*` in `validators/stream.ak`). Each
figure is the total of all script runs of one transaction, plus the test's own
setup, so it over-estimates. Per-transaction limits: 14,000,000 mem and
10,000,000,000 cpu. Streams in a batch have different datums (the realistic
case; identical datums cost more because the library compares each input with
every other one).

| Transaction | Measured | Recommended max per tx |
|-------------|----------|------------------------|
| Create (`CreateStreams`) | 15 streams: 5.7M mem / 1.9G cpu; 20: 8.0M / 2.7G | **15** |
| Claim (partial, with continuations) | 8 claims: 6.8M mem / 3.0G cpu; 10: 9.5M / 4.4G | **8** |
| CancelEarly (+ `BurnSeals`) | 10 cancels: 4.1M mem / 1.5G cpu; 20: 9.9M / 4.1G | **15** |

These keep a margin of at least about 30% under the memory limit. The 16 KB
transaction size limit may bind first (each stream output carries an inline
datum); use a reference script for `stream` and check the size when building.

**Identical datums.** Claims of streams that share the exact same datum cost
much more (8 identical claims measured 16.6M mem, over the limit). Limit them
to **4 per transaction**, and always let the builder evaluate the script budget
before submitting; split the batch if it does not fit. No funds are at risk:
an over-budget transaction simply cannot be built.

## Off-chain checklist (Stage 3)

- **Create:** pick a wallet UTxO as `seed` and spend it in the same
  transaction; mint `+1` of `seal_name(seed, i)` per stream with redeemer
  `CreateStreams { seed }` (constructor 0); put seal `i` alone in stream
  output `i` with the inline datum and the full amounts plus min-ada.
- **Name:** compute `blake2b_256(tx_id ++ u16_be(output_index) ++ u16_be(i))`
  exactly as above.
- **Claim before the end:** each stream's continuation carries its own seal.
- **Claim after the end, CancelEarly, Cancel:** burn `-1` of each spent
  stream's seal with redeemer `BurnSeals` (constructor 1).
- **CancelEarly payout:** tagged with the input's `OutputReference`, sent to the
  worker's own base address, with min-ada provided by the company.
- **Listing:** only UTxOs at the `stream` address holding exactly one token of
  the `stream` policy are streams.
- **Datum:** never list the `stream` policy in `vesting`.
- **Separate transactions** for creating streams and for closing sealed
  streams (one redeemer per policy). Respect the batch limits above.

## Off-chain implementation (Stage 3)

The checklist above is implemented in `off-chain/src/` (`streamflow.ts`,
`seal.ts`, `datum.ts`, `math.ts`, `fee.ts`, `tusd.ts`). Details the code fixes
that the rules above leave open:

- **Time bounds.** "Now" becomes a slot: the `Claim` / `Cancel` lower bound
  is the start of the slot containing "now" (`invalidBefore`), and the
  amounts are computed at exactly that time, so the off-chain figures equal
  the on-chain ones. A `Claim` is *final* (burns the seal, no continuation)
  when that slot start is `>= end_time`. The `CancelEarly` upper bound is
  the start `u` of the slot containing `min(now + 5 min, end_time - 1)`
  (`invalidHereafter`, exclusive), and `owed` is computed at `u`; the
  builder refuses when `u <= now` (the stream is over: use `Claim`).
- **Amounts.** `vested` is the ContractsLibrary's own off-chain
  `vestedQuantity` (bigint floor division), so the rounding is identical to
  `linear.vested_quantity`.
- **Stream value.** Each new stream holds exactly the listed totals plus its
  seal; ada is raised to the output's min-ada when the listed ada total is
  smaller (that surplus is unlisted, see "Unlisted value"). Partial-claim
  continuations hold exactly `total - vested(lower)` (ada raised to min-ada).
- **CancelEarly payout.** Sent to a beneficiary address given by the caller;
  the builder checks that its payment credential is the datum's
  `beneficiary` and that it is a base address (with a stake part), unless the
  caller explicitly allows an enterprise address. Min-ada of the payout comes
  from the company (wallet change).
- **Recovery of unsealed UTxOs** is supported only for inline datums
  off-chain (the contract also allows a datum hash).
- **Reference script.** `stream` can be published once as a reference script
  in an output locked by the native script `any []` (nobody can ever spend
  it), and used by reference in every `stream` mint/spend.
- **Tranches** are built with the ContractsLibrary MeshJS builders
  (`lockParts`, `claimParts`) unchanged. This works because the blueprint's
  `linear_vesting` is byte-identical to the library's validator (same hash
  `22de5b9b…`); the off-chain checks that at runtime and refuses otherwise.
- **Listing.** Streams: UTxOs at the stream address (no stake part) with
  exactly one token of the seal policy, quantity 1, and an inline datum that
  passes the creation rules. Tranches: inline well-formed datum and, for every
  listed asset, `held >= total - vested(now)` (what the contract keeps locked
  at `now`), so a tranche stays listed after partial claims while an
  underfunded lock is hidden.
- **What a seal does NOT prove (UI warnings).** The seal proves the stream was
  funded as its datum says; it does not prove the assets are what they look
  like, nor that the terms are fair. Views (`viewAt`) expose the policy id of
  every asset, mark the configured tUSD (`TUSD_POLICY_ID`) and warn:
  `lookalike-tusd` for any other token named "tUSD" (anyone can mint one), and
  `short-recovery` when `recovery_time - end_time` is under 7 days (the company
  can take back unclaimed earnings soon after the end). The web must show both.
- **CancelEarly window.** The builder refuses when `u - now < 60 s`: such a
  transaction would likely expire before reaching a block.

## Platform fee (off-chain only)

Every creation transaction built by the SDK (streams and tranches) adds **one**
extra output to `PLATFORM_FEE_ADDRESS`, made of a percentage of what is
created plus a fixed part. **No validator checks it**: the contracts do not
know the platform, so anyone building their own transaction can skip the fee.
It is a business convention of this SDK and its web, not a protocol rule, and
it never touches the streamed funds (it is paid from the creator's wallet on
top of them).

Configuration (`off-chain/.env`; the web has its own equivalents):

| Variable | Meaning | Range | Blank |
|----------|---------|-------|-------|
| `PLATFORM_FEE_ADDRESS` | Receiving address (same network, with a payment credential) | | no fee at all |
| `PLATFORM_FEE_BPS` | Percentage in basis points (100 = 1 %) | integer 0..100 | 25 (0.25 %) |
| `PLATFORM_FEE_LOVELACE` | Fixed part, lovelace | integer 0..5 000 000 | 0 |

Values must be digits only; anything else, or out of range, is refused.

Computation (`computePlatformFee` in `off-chain/src/fee.ts`), for the
transaction's summed totals `T[a]` per asset `a` (the scheduled `total`s of
every stream / tranche of the transaction, not their min-ada deposits):

- `percent[a] = floor(T[a] * bps / 10 000)` in integer (BigInt) arithmetic,
  so it rounds down; assets whose percent is 0 are left out. Totals are summed
  **before** rounding.
- An ADA total pays its percent in lovelace (added to the fixed part); a tUSD
  (or any token) total pays its percent in that token.
- Output lovelace = `max(fixed + percent[lovelace], minUTxO)`, where `minUTxO`
  is the ledger minimum of that very output (address + tokens), from the
  chain's `coinsPerUtxoSize` (4310 lovelace/byte by default when no
  parameters are at hand). The difference is reported as `minAdaTopUp`.
- No output when there is nothing to charge (bps 0 or every percent rounds to
  0, and fixed 0).

The breakdown (`percent`, `fixedLovelace`, `minUtxo`, `minAdaTopUp`,
`outputValue`, `totalCharged`) is shown to the creator **before signing**
(`StreamflowContract.previewCreateFee`, and `platformFee` in the result of
`createStreams` / `createTranches`). The creator's wallet must hold the
fee on top of the amounts it locks, or the SDK refuses before building.

## Test token tUSD

`tUSD` is a test stablecoin for devnet and preprod only: a MeshJS native
script policy "signed by the issuer key" (no Plutus, nothing in `on-chain/`).
The issuer can mint any amount, so its policy id differs per issuer and per
environment. It is not a real stablecoin.
