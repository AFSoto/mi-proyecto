# Cauce

**Token streaming for Cardano: per-second payroll with early cancel, and vesting tranches, on one audited-library foundation.**

Cauce lets a company or a project lock ada or native tokens in a contract that releases them over time.
Workers are paid **by the second** in a stablecoin and can withdraw what they have earned at any moment; the company can **cancel early**, and the contract itself guarantees that everything earned goes to the worker and only the unearned part returns.
The same platform creates **vesting tranches** for a project's team and investors, built on the IOG **ContractsLibrary** linear vesting contract.

> Built for the Cardano DevX Hackathon (December 2026). Scaffolded with [`cardano-init`](https://github.com/input-output-hk/cardano-init) (first commit `c711359`), deployed on **Cardano preprod**.

**Pitch deck:** [`pitch/Cauce-pitch.pdf`](pitch/Cauce-pitch.pdf) (10 pages, including the business model and an illustrative revenue scenario; source in [`pitch/pitch.html`](pitch/pitch.html)).

## Team

| Member | Role |
|--------|------|
| Andres Felipe Soto Quintero ([AFSoto on GitHub](https://github.com/AFSoto)) | Solo developer: contracts, transactions, web, deployment |

## Contents

- [The problem](#the-problem)
- [Features](#features)
- [Platform fee (business model)](#platform-fee-business-model)
- [Architecture](#architecture)
- [What comes from ContractsLibrary and what is new](#what-comes-from-contractslibrary-and-what-is-new)
- [Security](#security)
- [Quickstart](#quickstart)
- [Using the web](#using-the-web)
- [Preprod deployment](#preprod-deployment)
- [Command reference](#command-reference)
- [Known limitations](#known-limitations)
- [Roadmap](#roadmap)
- [License](#license)

## The problem

Token streaming has two very different customers:

1. **Projects with their own token** need to distribute it to the team and investors on a schedule (cliffs, monthly tranches). This is classic **vesting**: once locked, the tokens belong to the beneficiary on schedule and nobody can take them back.
2. **Companies paying people** (employees, contractors, freelancers) want to pay continuously in a stablecoin instead of once a month. Here plain vesting is not enough: work relationships end. If the company cannot stop the payment, it will not lock a salary up front; if the company can stop it arbitrarily, the worker has no guarantee of being paid for work already done.

Linear vesting contracts, including the ContractsLibrary one, cover the first case. Their only exit for the locker is a `Cancel` that works **after** a recovery time later than the end of the schedule, so they cannot model a salary that is stopped halfway.

Cauce adds the missing piece: **`CancelEarly`**, an on-chain rule that settles a stream at any moment before its end, paying the worker exactly what was earned (never less) and returning only the unearned remainder to the company. Together with a **seal token** that proves a stream was created fully funded, this makes it safe for both sides to use streaming for payroll.

## Features

- **Per-second payment streams** in ada or any native token (on preprod, the test stablecoin `tUSD`). Earnings accrue continuously between start and end.
- **Withdraw at any time** (`Claim`): the worker takes what has vested; the rest stays locked under the same, unchangeable terms.
- **Early cancel** (`CancelEarly`): the company stops the stream; the worker receives everything earned up to that moment in the same transaction, the company gets back the rest.
- **Recovery** (`Cancel`): after a grace period chosen at creation (`recovery_time`), the company can recover whatever the worker left unclaimed.
- **Seal token**: every genuine stream carries a unique token minted by the contract only when the stream is created with a valid datum and the full deposit. Fake or underfunded UTxOs at the script address are ignored by the contract and by the app.
- **Vesting tranches**: several irrevocable tranches (cliffs or linear) created in one transaction, using the ContractsLibrary `linear_vesting` validator unchanged.
- **Batching**: several streams created in one transaction, several claims or cancels in one transaction, within measured limits (see [Security](#security)).
- **Platform fee**: each creation transaction built by the SDK or the web pays 0.25% of the locked amount (in the locked asset) to the platform address, itemised before signing; see [Platform fee](#platform-fee-business-model).
- **Web dApp** for preprod: CIP-30 wallets (Lace, Eternl), live counters, review screen with platform and network fees before every signature, Cardanoscan links. The web opens on a "Cauce" landing page.
- **CLI** for every operation (`just -f off-chain/Justfile --list`).

## Platform fee (business model)

Every creation transaction (streams and vesting tranches) built by the SDK or the web adds **one extra output** to the platform address, paid by the company that creates the contract. It is never taken from the streamed funds, and the worker pays nothing.

```
percent[asset] = floor(locked_total[asset] * bps / 10_000)        (integer arithmetic, per asset)
fee_ada        = fixed_lovelace + percent[ada]
output_ada     = max(fee_ada, min_ada(fee output))                (ledger rule)
min_ada_top_up = output_ada - fee_ada                             (also received by the platform)
fee output     = output_ada + percent[every token]
```

`locked_total` is the sum of the scheduled totals of all streams or tranches in the transaction (not their min-ada deposits). Assets whose percentage rounds down to 0 are left out of the output.

| Setting | Default | Allowed | Web variable | SDK / CLI variable |
|---------|---------|---------|--------------|--------------------|
| Percentage (basis points) | 25 (0.25%) | whole number 0..100 (max 1%) | `VITE_PLATFORM_FEE_BPS` | `PLATFORM_FEE_BPS` |
| Fixed part (lovelace) | 0 | whole number 0..5,000,000 (max 5 ada) | `VITE_PLATFORM_FEE_LOVELACE` | `PLATFORM_FEE_LOVELACE` |
| Address | web: the deployment's platform address; SDK / CLI: blank = no fee | a payment address of the network; `none` disables the fee in the web | `VITE_PLATFORM_FEE_ADDRESS` | `PLATFORM_FEE_ADDRESS` |

Malformed or out-of-range values are configuration errors, never silently replaced. See [`frontend/.env.example`](frontend/.env.example) and [`off-chain/.env.example`](off-chain/.env.example).

**The min-ADA floor.** The ledger requires every output to hold a minimum amount of ada, which depends on its size. For the fee output on preprod this is about **0.97 ada** (ada only) or **1.16 ada** (when it also carries tUSD). When the percentage is smaller, the output is topped up to that minimum and the platform receives the top-up. For small contracts this floor, not the percentage, is the real cost.

Examples with the defaults (0.25%, no fixed part; min-ADA computed with preprod's protocol parameters):

| Contract | Percentage | Fee output (what the platform receives) |
|----------|------------|-----------------------------------------|
| Stream of 1,000 tUSD | 2.5 tUSD | 2.5 tUSD + 1.15508 ada (min-ADA top-up, since the percentage charges no ada) |
| Stream of 10,000 tUSD | 25 tUSD | 25 tUSD + 1.15508 ada |
| Stream of 10 ada | 0.025 ada | 0.96975 ada (raised to the min-ADA; top-up 0.94475 ada) |
| Stream of 1,000 ada | 2.5 ada | 2.5 ada (above the min-ADA, no top-up) |

Before signing, the web shows the percentage and its amount, the fixed part, the min-ADA top-up, the fee total per asset, the network fee and the total that leaves the wallet. These numbers come from the same breakdown the SDK uses to build the fee output (`createStreams` / `createTranches` return it with the transaction), so the screen cannot show a different fee from the one being signed. The fee is an off-chain rule (see [Known limitations](#known-limitations)).

For reference, [Streamflow on Solana](https://docs.streamflow.finance/en/articles/9675153-individual-vs-business-costs-of-using-streamflow) lists a 0.19% token fee on vesting contracts and 0.5% on token locks, each plus a flat 0.21 SOL service fee.

## Architecture

The repository keeps the component layout generated by `cardano-init`. Components never import each other's source: the on-chain build writes the CIP-57 blueprint to `blueprint/plutus.json`, and every consumer reads it from there (and degrades gracefully when it is missing). Connection details come from `.env` files.

```mermaid
flowchart LR
    subgraph onchain["on-chain/ (Aiken)"]
        S["stream validator<br/>mint: seal policy<br/>spend: Claim / Cancel / CancelEarly"]
        V["linear_vesting validator<br/>(ContractsLibrary, unchanged)"]
    end
    BP[("blueprint/plutus.json<br/>CIP-57")]
    subgraph offchain["off-chain/ (TypeScript + MeshJS)"]
        SDK["StreamflowContract SDK + CLI<br/>uses @contracts-library/meshjs"]
    end
    FE["frontend/ (React + Vite)<br/>CIP-30 wallets"]
    DN["devnet/ (Yaci DevKit)<br/>local chain for e2e tests"]
    PP["Cardano preprod<br/>(Blockfrost)"]

    S --> BP
    V --> BP
    BP --> SDK
    BP --> FE
    SDK -->|built library| FE
    SDK -->|just test| DN
    SDK -->|deploy, demo| PP
    FE -->|wallet-signed txs| PP
```

| Directory | Tool | What it contains |
|-----------|------|------------------|
| `on-chain/` | Aiken v1.1.24, Plutus V3 | `validators/stream.ak` (multi-purpose mint + spend), `validators/vesting.ak` (thin wrapper over the library), logic in `lib/streamflow/` (`cancel_early.ak`, `seal.ak`, `redeemer.ak`), unit and attack tests. |
| `off-chain/` | TypeScript, MeshJS 2.0.1, `@contracts-library/meshjs` 0.2.0 | Transaction builders (`src/streamflow.ts`), datum and seal encoding, fee, tUSD, CLI, the preprod demo script, unit tests and devnet end-to-end tests. |
| `frontend/` | React 19, Vite 6, MeshJS | Browser dApp for preprod. Reuses the off-chain library through its public entry point (`file:../off-chain`, built to `off-chain/dist`). |
| `devnet/` | Yaci DevKit | Ephemeral local chain started and torn down by `just test`. |
| `blueprint/` | CIP-57 | `plutus.json`, a build artifact written by `just build`. |
| `spec/` | Markdown | [`spec/stream.md`](spec/stream.md): actors, datum, redeemers, rules, invariants, limits. The reference the code is reviewed against. |

### How a stream works

| Step | Who | Transaction |
|------|-----|-------------|
| Create | Company | Spends a wallet UTxO as a seed, mints one seal per stream (`CreateStreams`), locks the full amount at the `stream` address with an inline `VestingDatum`, pays the platform fee. |
| Claim | Worker | Takes the vested part (computed at the **start** of the validity window). If money remains, the continuation keeps the seal and the same datum; the final claim burns the seal. |
| CancelEarly | Company | Before `end_time`. Pays the worker what is vested at the **end** of the validity window, with the spent UTxO's reference as the payout datum; the company keeps the rest; the seal is burned. |
| Cancel (recovery) | Company | Only after `recovery_time`. Recovers what is left and burns the seal. |

## What comes from ContractsLibrary and what is new

The hackathon judges only functionality built during the event. This is the exact split.

### Pre-existing components (not our work)

| Component | Version | How it is used |
|-----------|---------|----------------|
| [`cardano-init`](https://github.com/input-output-hk/cardano-init) scaffold | first commit `c711359` | Repository layout, Justfiles, the blueprint and `.env` interface, the Yaci devnet lifecycle (`devnet/`). The scaffold's gift-card example was removed. |
| [IOG ContractsLibrary](https://github.com/input-output-hk/contracts-library), linear vesting, on-chain | `input-output-hk/contracts-library-aiken` **v0.2.0** (`on-chain/aiken.toml`) | `contracts_library/vesting/linear` (`validate_claim`, `validate_cancel`, `vested_quantity`, `bundle_well_formed`), `vesting/types` (`VestingDatum`, `VestedAsset`, `VestingRedeemer`) and `authorization`. |
| IOG ContractsLibrary, off-chain | `@contracts-library/meshjs` **0.2.0** (`off-chain/package.json`) | Building tranche locks and claims for `linear_vesting`. |
| Aiken stdlib, MeshJS, Yaci DevKit, React, Vite | see lockfiles | Standard tooling. |

The `linear_vesting` validator is the library's reference validator with no logic of our own: its script hash (`22de5b9b…`) is checked at runtime to be byte-identical to the one the library ships.

### New in this project

- **`CancelEarly` redeemer** (`on-chain/lib/streamflow/cancel_early.ak`): the settlement rule described above, including per-asset payout checks, upper-bound time, no cancel at or after `end_time`, and payout tagging against double satisfaction.
- **Seal token** (`on-chain/lib/streamflow/seal.ak`): the `stream` validator is also a minting policy. Seals are minted only at creation, only for valid and fully funded streams, with a unique name derived from a spent seed UTxO; they can only stay with the money or be burned.
- **`stream` validator** (`on-chain/validators/stream.ak`): reuses the library's `VestingDatum`, `Claim` and `Cancel` logic and adds the seal checks and `CancelEarly` on top. Redeemers: `Claim` = 0, `Cancel` = 1 (library), `CancelEarly` = 2 (new).
- **Tranches** as several `linear_vesting` instances (one UTxO per tranche, cliffs or linear) in one transaction.
- **Platform fee** in every creation transaction (off-chain business rule, see [Known limitations](#known-limitations)).
- **Off-chain SDK and CLI** (`off-chain/src/`): batch creation, claim, early cancel, recovery, listing that only trusts sealed UTxOs, look-alike token warnings, test token `tUSD`, reference script deployment, and a two-wallet preprod demo.
- **Web dApp** (`frontend/`) and the **specification** (`spec/stream.md`).

## Security

The full reasoning is in [`spec/stream.md`](spec/stream.md) (sections "Security decisions, in plain words", "Invariants" and "Known limitations"). Summary of the threat model:

| Threat | Mitigation |
|--------|------------|
| Company cancels and underpays the worker | `CancelEarly` computes the earned amount at the **upper** bound of the validity window. Earnings only grow with time, so the worker gets at least what was earned when the transaction landed. Open-ended windows are rejected. Payout is checked per asset (policy and name). |
| Worker withdraws money not yet earned | `Claim` uses the **lower** bound of the window (library rule); open-ended windows are rejected. |
| Company cancels after the stream has ended | Rejected: any part of the window at or after `end_time` fails. After the end the money belongs to the worker. |
| Third party acts on a stream | `Claim` needs the beneficiary; `CancelEarly` and `Cancel` need the locker (signature, or withdraw-0 for script credentials). |
| Double satisfaction (one payout counted for two streams) | Each `CancelEarly` payout carries, as its inline datum, the `OutputReference` of the stream it settles. References are unique, so every cancelled stream needs its own payout. For `Claim`, identical inputs require as many separate continuations (library). |
| Fake, empty or underfunded stream at the script address | Only UTxOs holding the seal are accepted by `Claim` and `CancelEarly`, and the seal is minted only with a valid datum and the full deposit. The SDK and the web list only UTxOs with exactly one seal. Unsealed value can only be rescued by its locker with `Cancel` after `recovery_time`. |
| Terms edited halfway, or junk tokens added | `Claim` continuations must keep the same address and datum, hold only ada and the listed assets, and carry no reference script. |
| Malformed datums | Inverted times, negative totals, duplicate assets or `recovery_time <= end_time` are rejected at creation (mint) and fail closed on spend. |
| Look-alike tokens in the app | The views show the policy id of every asset and flag any token named `tUSD` that is not the configured policy (`lookalike-tusd`), and short grace periods (`short-recovery`). |
| Transactions that exceed execution limits | Per-transaction limits measured with `aiken check` budget tests (`batch_*`) and enforced by the SDK: up to 15 creates, 8 claims (4 when the datums are identical) and 15 early cancels per transaction. |
| Leaking secrets from the web | The web never asks for a seed phrase (wallet signing only), validates the network (blocks mainnet), ships a Content Security Policy, and keeps only public addresses in `localStorage`. |

How it was checked:

- **On-chain tests**: Aiken tests for every redeemer and for the seal policy, including attack tests such as `cancel_early_underpays_worker_fails`, `cancel_early_rounding_underpay_by_one_fails`, `cancel_early_double_satisfaction_fails`, `claim_double_satisfaction_fails`, `cancel_early_after_end_fails`, `claim_tampered_continuation_datum_fails`, `claim_dust_token_in_continuation_fails` and `cancel_early_unsealed_underfunded_fails`. Several tests were validated by mutation (break the rule, confirm the test fails).
- **Off-chain tests**: unit tests for datum and seal encoding (the seal name is checked byte by byte against Aiken), maths and builders.
- **Devnet end-to-end tests**: real transactions on a local Yaci chain, including negative cases where the node itself must reject the transaction (create without the full deposit, claim without the worker's signature, a `CancelEarly` that underpays), each paired with an accepted control transaction with the same budget, so a rejection cannot pass for the wrong reason.
- **Latest local run** (`just test`, Ubuntu on WSL2): 117 Aiken checks (109 for `stream`, 8 for `linear_vesting`), all passing; off-chain, web and devnet suites passing, including 60 off-chain tests run against the live devnet.
- **Reviews**: every stage went through a dedicated security review of the validators and the transactions before being committed; findings and their fixes are recorded in the spec's "Known limitations and open points".

## Quickstart

### Requirements

- **Linux or macOS** (Yaci DevKit does not support Windows natively; on Windows use WSL2). Developed on Ubuntu under WSL2.
- [`just`](https://just.systems), [Aiken](https://aiken-lang.org) **v1.1.24**, Node.js and npm.
- [Yaci DevKit](https://devkit.yaci.xyz) npm CLI for the end-to-end tests: `npm install -g @bloxbean/yaci-devkit`. Its indexer needs **port 8080** free.
- For the web: a browser with a CIP-30 wallet (Lace or Eternl) and a free [Blockfrost](https://blockfrost.io) project id for **Cardano preprod**.

### Build and test

```bash
just build    # on-chain (writes blueprint/plutus.json), off-chain library, web
just test     # on-chain tests, off-chain unit tests, web tests, then the devnet e2e suite
just clean    # remove build artifacts and blueprint/plutus.json
```

`just test` starts a throwaway Yaci devnet, runs the off-chain end-to-end suite against it and always tears it down. If `yaci-devkit` is not installed the devnet step skips itself (set `CARDANO_INIT_REQUIRE_DEVNET=1` to make that a failure). The first run downloads the devnet components and can take several minutes. `just test-integration` runs only the devnet step.

### Run the web against preprod

```bash
cp frontend/.env.example frontend/.env   # set VITE_BLOCKFROST_PROJECT_ID (a preprod project id)
just frontend                            # http://127.0.0.1:5173 (Ctrl-C to stop)
```

`just frontend` builds the blueprint and the off-chain library first, installs the web's pinned dependencies (`npm ci`) and starts the Vite development server, so it works on a fresh clone.

- **Provider key.** `VITE_BLOCKFROST_PROJECT_ID` is the only required setting. The web validates that it is a preprod key. Koios is not supported. Because the web has no backend, **the key is visible in the browser**: use a free, preprod-only project of your own.
- **Deployment data.** The public values of the preprod deployment (stream script hash, reference script UTxO, tUSD policy id, platform fee address) and the fee defaults (0.25%, no fixed part) are defaults in the web's configuration; each can be overridden with a `VITE_*` variable documented in [`frontend/.env.example`](frontend/.env.example). The web reads the scripts from `blueprint/plutus.json` and refuses to send transactions if its `stream` hash differs from the deployed one, or if the blueprint is missing (run `just build`).

### Configuration files

| File | Committed | Purpose |
|------|-----------|---------|
| `.env` | yes, no secrets | The `cardano-init` connection seam. `INDEXER_URL` and related keys are written by the devnet while it runs and are blank otherwise. Its `CARDANO_NETWORK=preview` is the scaffold default; the off-chain and web settings below select preprod. |
| [`frontend/.env.example`](frontend/.env.example) | yes | Template for `frontend/.env` (gitignored): Blockfrost preprod key and optional overrides. |
| [`off-chain/.env.example`](off-chain/.env.example) | yes | Template for `off-chain/.env` (gitignored): network, Blockfrost or Demeter key, test wallet mnemonics for the CLI and demo, tUSD policy, platform fee, reference script UTxO. Only needed for the CLI and the preprod demo, not for `just build`, `just test` or the web. |

## Using the web

1. Install **Lace** or **Eternl**, create a wallet and switch it to **Preprod** (Lace: Settings, Network, Preprod). The web blocks every action when the wallet is not on a test network and warns when Blockfrost preprod cannot see the wallet's funds (for example a wallet on preview).
2. Get test ada from the [Cardano testnet faucet](https://docs.cardano.org/cardano-testnets/tools/faucet) (choose Preprod). Script transactions need a pure-ada UTxO as collateral (Lace: Settings, Collateral; Eternl: enable collateral).
3. **Paying in ADA or tUSD.** Every feature works with **ada**, so you can test the whole flow with faucet funds only. `tUSD` is this project's test stablecoin: a native-script policy that only the issuer wallet can mint, so it is not available from a faucet. To test with tUSD, ask the project owner for some (the issuer runs `just -f off-chain/Justfile mint-tusd <units> <addr_test1...>`, 6 decimals).

What the web does:

- **Create** a per-second payment (cancelable stream) or vesting tranches (irrevocable, ContractsLibrary `linear_vesting`): beneficiary, asset (ada or tUSD), amount, start, duration or interval, grace days before recovery. Before signing, a review shows the amount, the dates, the rate, the **platform fee** itemised (percentage, fixed part, min-ADA top-up, total per asset and its address), the contracts' min-ada deposit, the **network fee** and the **total that leaves the wallet**.
- **My contracts** lists, as worker and as company, only streams holding exactly one valid seal: earned amount rising every second, withdrawn and available amounts, dates, the policy id of every asset, a genuine-tUSD mark and the `lookalike-tusd` and `short-recovery` warnings.
- **Actions**: withdraw (partial or final), cancel early (showing first what the worker receives and what returns), recover after `recovery_time`, withdraw a tranche. After each submission the web shows the Cardanoscan link and keeps the buttons disabled until the transaction is confirmed and indexed.
- **Clock**: transactions use the time of the latest block rather than the computer's clock (which can run several seconds ahead): withdraw and recover use the earlier of the two, cancel early the later of the two, with a minimum 60 s validity window.

End-to-end check with two wallets (company and worker, both on preprod with tADA):

1. Company: connect, create a per-second payment to the worker's address (for example 10 ada over 30 minutes), review the fees (platform fee: 0.25% = 0.025 ada, topped up to the ~0.97 ada min-ADA of the fee output), sign, wait for "Confirmada".
2. Worker: connect, open "Mis contratos"; the stream appears with its counter rising. After a few minutes, withdraw what is available.
3. Company: cancel early, enter the worker's address, review the split, sign. The stream disappears; the worker has received everything earned.

The landing page is in English; the app's interface text is in Spanish.

## Preprod deployment

The validators are deployed and exercised on **Cardano preprod** (network id 0). All values below are public; they are reproduced by `just -f off-chain/Justfile info` and by the demo script.

| Item | Value |
|------|-------|
| Network | `preprod` |
| `stream` script hash (= seal minting policy id) | `f49032b01493a32fa318f22b7c4f917b56cb00adcdde576a62bea8e1` |
| `stream` script address | `addr_test1wr6fqv4szjf6xtarrrezklz0j9a4djcq4hxau4m2v2l23cgnlxyyg` |
| `linear_vesting` script hash (ContractsLibrary, unchanged) | `22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1` |
| `linear_vesting` script address | `addr_test1wq3dukum8kmu960hemu584wg5mnxwxf3zsege9nkya4ghvg0mmkaq` |
| `stream` reference script UTxO | `1a6211bc4b2be756e70596a3179cafae094779567d05682fe401b4e0cece380f#0` (parked at a native-script address nobody can spend from) |
| tUSD policy id (test token, native script signed by the issuer) | `f37c8f3c491617dd17a44e33298b469c9f12b8d26c90a1a7a60ed175` |
| tUSD asset name | `tUSD` (hex `74555344`), 6 decimals |
| Platform fee address (the demo run paid the earlier flat 2 ada fee; see [Platform fee](#platform-fee-business-model) for the current model) | `addr_test1qq634cmxzmfnd9q8zll727ewyf8xr6sw5fzk9eapynjsrhx66czn673hvelsjs2yle6vmkem3gusawvlvlwc7qzlcpps0j943q` |

The `stream` validator is one multi-purpose script (mint + spend), so the seal policy id and the spending script hash are the same. `linear_vesting` is the **IOG ContractsLibrary** linear vesting contract used as an existing component (`contracts-library-aiken` v0.2.0 on-chain, `@contracts-library/meshjs` off-chain): its hash is checked at runtime to be byte-identical to the library's. Tranches need no deployment: they are plain UTxOs at its address.

### Test transactions (preprod)

A real end-to-end run with two wallets (company and worker): 1,000 tUSD streamed over 60 minutes, a partial claim after ~5 minutes, then an early cancel.

| Step | What it did | Transaction |
|------|-------------|-------------|
| 1. Deploy reference script | Publishes the `stream` script as a reference script | [`1a6211bc…380f`](https://preprod.cardanoscan.io/transaction/1a6211bc4b2be756e70596a3179cafae094779567d05682fe401b4e0cece380f) |
| 2. Mint tUSD | 10,000 tUSD to the company | [`99da8934…4821`](https://preprod.cardanoscan.io/transaction/99da89345b2a508f8bba3a4adf226420f9108b4b87eed84ee98f54056bf44821) |
| 3. Fund worker | 20 ada for network fees | [`e0e31233…bf1e`](https://preprod.cardanoscan.io/transaction/e0e31233e2d0241a6119a1b43d0858b696143e9ae8a99f4d77c66c5bc406bf1e) |
| 4. Create stream | Locks 1,000 tUSD for the worker (60 min), mints the seal via the reference script, pays the 2 ada platform fee | [`7ef4fffb…bb7a`](https://preprod.cardanoscan.io/transaction/7ef4fffb068579eeb5010082b04fd7db0cf66d51e41c6a4bfa0b7536fd0bbb7a) |
| 5. Partial claim | Worker takes 88.888888 tUSD; the continuation keeps 911.111112 tUSD and the seal | [`3c3350f0…7fcb`](https://preprod.cardanoscan.io/transaction/3c3350f09001f650b8c7ee7981c21f7abf5970453bf9e36bc13340ae897a7fcb) |
| 6. CancelEarly | Worker receives 140.277778 tUSD earned so far, company recovers 770.833334 tUSD, seal burned | [`737f53ca…ef3a`](https://preprod.cardanoscan.io/transaction/737f53ca08201630f97fe59e7e5206c401ca2d3be68966c80b346fd64eeaef3a) |

Verified on-chain after the run: the platform address received exactly 2 ada; the seal's total supply is 0 and nothing is left at the stream address; the worker holds 229.166666 tUSD and the company got back 770.833334 tUSD (together the full 1,000).

Reproduce it with your own throwaway test wallets (settings in `off-chain/.env`, see [`off-chain/.env.example`](off-chain/.env.example); it spends test ada and refuses to run against a local devnet or mainnet):

```bash
just -f off-chain/Justfile preprod-demo           # resumable; --fresh starts a new stream
```

## Command reference

Top level (`Justfile`):

| Command | What it does |
|---------|--------------|
| `just build` | Builds on-chain (blueprint), off-chain and frontend. |
| `just test` | Builds the blueprint, then runs on-chain, off-chain, frontend and devnet tests. |
| `just clean` | Removes build artifacts and `blueprint/plutus.json`, and clears devnet connection details from `.env`. |
| `just frontend` | Builds what the web needs and starts it on `http://127.0.0.1:5173` (long-running). |
| `just test-integration` | Only the devnet end-to-end step. |
| `just build-on-chain`, `just test-on-chain`, `just build-off-chain`, `just test-off-chain`, `just build-frontend`, `just test-frontend` | One component at a time. |

Off-chain CLI (`just -f off-chain/Justfile <recipe>`, needs `off-chain/.env`):

| Recipe | What it does |
|--------|--------------|
| `info` | Script hashes, addresses and policy ids. |
| `deploy-reference` | Publishes the `stream` reference script. |
| `mint-tusd <units> [addresses...]` | Mints test tUSD (issuer wallet only). |
| `create-stream <beneficiary> <unit> <amount> <minutes>` | Creates one stream (`unit` is `lovelace` or policy id + asset name). |
| `list` | Lists genuine (sealed) streams with live amounts. |
| `claim <seal>`, `cancel-early <seal> <beneficiary>`, `recover <seal>` | Stream actions. |
| `preprod-demo [--fresh]` | The two-wallet preprod demo above. |

A persistent local devnet for manual work: `just -f devnet/Justfile dev` (writes its connection details into `.env`; the off-chain component then uses it automatically).

## Known limitations

- **The platform fee is not enforced on-chain.** It is added by the SDK and the web; anyone building their own transactions can skip it. It never touches the streamed funds.
- **Tranches are not sealed.** `linear_vesting` keeps the library's behaviour: the lock is not validated on-chain, so the SDK and the web check that each tranche holds its full amount before showing it. Tranches have no early cancel, so an underfunded tranche cannot underpay anyone; it would only show wrong numbers.
- **Payout stake credential.** On `CancelEarly` the payout must go to the worker's payment credential, but the contract does not fix the stake part. The money is still only spendable by the worker; the SDK and the web always pay to the worker's own base address.
- **Script beneficiaries.** A worker that is a script receives the payout with an `OutputReference` datum; that script must accept it. Key-based beneficiaries are recommended.
- **Unlisted value is not protected.** Ada or tokens not listed in the datum (for example the min-ada deposit of a tUSD stream) can be taken by the worker on `Claim` or by the company on `CancelEarly`.
- **tUSD is a test token.** Its issuer can mint any amount; it exists only to demonstrate stablecoin payroll on preprod.
- **Web**: the Blockfrost key is visible in the browser (no backend); recovering tranches, rescuing unsealed UTxOs and creating several streams in one transaction are available in the SDK and CLI but not yet in the web; the JavaScript bundle is large (MeshJS and its serialization libraries).
- **Batch sizes** are bounded by execution and size limits (see [Security](#security)).

## Roadmap

- Enforce the platform fee on-chain (for example as a seal minting condition).
- Seal for tranches, and cancelable tranches using the `stream` validator for projects that want them.
- Real stablecoins (USDM, iUSD, DJED) on mainnet after an external audit.
- Web: tranche recovery, unsealed rescue, batch creation, a smaller bundle, a hosted deployment with a backend proxy for the provider key.

## License

Apache License 2.0 (see [`LICENSE`](LICENSE)), as declared in `on-chain/aiken.toml`. The ContractsLibrary and Aiken stdlib dependencies are also Apache-2.0.
