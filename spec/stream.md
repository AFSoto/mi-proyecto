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
listed asset unlocks on the same linear schedule. No token is minted by this
protocol.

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

### `stream` (spending, no parameters)

Redeemer `StreamRedeemer` (constructor indexes are part of the off-chain ABI):

| Redeemer | Index | Who | Logic |
|----------|-------|-----|-------|
| `Claim` | 0 | worker | Library `linear.validate_claim`, unchanged. |
| `Cancel` | 1 | company | Library `linear.validate_cancel`, unchanged (recovery after `recovery_time`). |
| `CancelEarly` | 2 | company | New, `streamflow/cancel_early.validate_cancel_early`. |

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

#### `Cancel` (library, recovery)

- The company's credential is satisfied.
- `start_time < end_time < recovery_time`.
- The validity range is entirely after `recovery_time`.
- No output is constrained (the company takes whatever is left, including
  vested but never claimed funds).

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

Nothing else is constrained: the unearned part, unlisted tokens and unlisted ada
go wherever the (authorized) company decides, normally back to itself.

`owed` uses what the UTxO **still holds**, not the original total, so earlier
partial claims are taken into account. Example: total 1,000,000, the worker
already claimed 200,000 (UTxO holds 800,000); at `u` half is vested, so the
unearned part is 500,000 and the worker must get 800,000 - 500,000 = 300,000.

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

### Create stream / tranches (no script runs)

| | |
|---|---|
| Inputs | Company wallet UTxOs. |
| Outputs | One UTxO per stream or tranche at the `stream` (or `linear_vesting`) address, inline `VestingDatum`, holding at least `total` of each listed asset plus min-ada. Optionally the protocol fee output. |

The builder MUST enforce `start_time < end_time < recovery_time`, a sorted
bundle with `total > 0`, an inline datum, and no unlisted tokens. **The chain
does not check this** (library design). A wrong datum can lock funds forever
(for example `start_time >= end_time`).

### Claim

| | |
|---|---|
| Inputs | The stream UTxO(s), redeemer `Claim`. |
| Validity | Lower bound = "now" (finite). |
| Signers | Worker. |
| Outputs | Before the end: continuation(s) with the same datum holding the remainder. The rest to the worker. |

### Cancel early

| | |
|---|---|
| Inputs | The stream UTxO(s), redeemer `CancelEarly`. |
| Validity | Finite upper bound `u`, strictly before `end_time`. The off-chain sets `u` a little after the current time (for example +5 min). |
| Signers | Company. |
| Outputs | Per input: one payout to the worker tagged with that input's `OutputReference` as inline datum, holding at least `owed`. The rest to the company. |

### Recover (after `recovery_time`)

| | |
|---|---|
| Inputs | The stream UTxO(s), redeemer `Cancel`. |
| Validity | Lower bound `> recovery_time`. |
| Signers | Company. |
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

## Known limitations and open points

- **Lock is not validated on-chain** (library design). The off-chain builder
  must reject bad datums; otherwise funds can be locked forever.
- **Underfunded, empty or fake streams pay nothing on cancel.** There is no
  authenticity token: anyone can create a UTxO at the `stream` address with any
  datum. `owed = max(0, held - unvested)`, so if the UTxO holds less than the
  datum's `total` (underfunded), or the `vesting` list is empty, the company can
  `CancelEarly` and the worker receives nothing (tests
  `limitation_underfunded_stream_cancel_pays_zero` and
  `limitation_empty_bundle_cancel_early`). Off-chain mitigation: before showing
  or accepting a stream, check that it holds `held >= total` of every listed
  asset, that the bundle is not empty, that the datum is inline, and that
  `start_time < end_time < recovery_time`.
- **Payout stake credential is free.** The payout must be at the worker's
  payment credential, but the company chooses the stake part (test
  `limitation_payout_with_company_stake_accepted`). The money is still only
  spendable by the worker; at worst the staking rewards of that ada go
  elsewhere until the worker moves it. The off-chain must pay to the worker's
  own base address (payment and stake credential of the worker).
- **`recovery_time <= end_time` blocks recovery forever.** With such a datum the
  library's `Cancel` is never accepted, so funds the worker never claims stay
  locked for good (test `limitation_bad_recovery_time_cancel_never`). The
  builder must enforce `end_time < recovery_time`.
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
- Validators: `on-chain/validators/stream.ak` (`stream`) and
  `on-chain/validators/vesting.ak` (`linear_vesting`), with unit tests.
- Library: `contracts_library/vesting/linear` (`validate_claim`,
  `validate_cancel`, `vested_quantity`, `bundle_well_formed`),
  `contracts_library/authorization` (`is_authorized`),
  `contracts_library/vesting/types` (`VestingDatum`, `VestedAsset`,
  `VestingRedeemer`).
- Compiled validators: `blueprint/plutus.json` (`stream.stream.spend`,
  `vesting.linear_vesting.spend`).
