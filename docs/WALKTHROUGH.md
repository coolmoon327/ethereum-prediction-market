# End-to-End Experimental Walkthrough

This document illustrates a complete experimental lifecycle of the Ethereum-based prediction market on a local Hardhat chain (`chainId = 31337`), from initial contract deployment and liquidity funding through FPMM trading, bonded outcome reporting, equal-bond challenging, $2$-of-$3$ committee dispute voting, settlement, and receipt-based auditing in the web DApp.

All screenshots are captured from the live React DApp at a uniform `1440 × 900` (`@2x` Retina) viewport with no mock data.

---

## Experiment Configuration

| Parameter | Value |
|---|---|
| Event question | *Will Dubai record at least 1 mm of rain tomorrow?* |
| Registered evidence source | Dubai International Airport station; 00:00–23:59 GST; rainfall $\ge$ 1 mm |
| Initial account endowment | `1,000.0000 PRED` per role (9 roles, `9,000.0000 PRED` total supply) |
| Trading fee ($f$) | `30 bps` (`0.3%`, accrued to LPs; separate from ETH gas) |
| Reporting bond ($B$) | `10.0000 PRED` per side |
| Reporting reward ($R$) / Voting budget ($F$) | `2.0000 PRED` / `3.0000 PRED` (prefunded by Creator: `5.0000 PRED`) |
| Registered committee ($n, m$) | `3` voters (`Voter 1`–`Voter 3`), strict-majority threshold $m = \lfloor 3/2 \rfloor + 1 = 2$ |
| Challenge window ($W$) / Voting window ($V$) | `3600 s` / `3600 s` |

---

## Stage 1 — Market Creation & Global Stage Control (Creator)

Running `npm run deploy:local` deploys `CollateralToken` (`PRED`), `ConditionalTokens` (`CTF`), and `MarketFactory`, mints `1,000 PRED` to each participant account, and atomically creates and links `Market`, `Voting`, and `FPMM` via `MarketFactory.createMarket(...)`. The Creator prefunds `R + F = 5.0000 PRED` (leaving `995.0000 PRED`), and `MarketRegistered` is emitted.

The Creator workspace exposes the registered schedule ($T_c, T_r, T_p, d, a$), live chain timestamp $t$, stage transition controls, and the demo reset button.

![Stage 1 — Creator workspace and global stage control](screenshots/01-creator-setup.png)

---

## Stage 2 — Initial Pool Funding (Liquidity Provider)

Before trading begins ($t < T_c$), the Liquidity Provider approves `FPMM` and calls `addFunding(100 PRED)`. `FPMM` calls `CTF.splitPosition` to lock `100 PRED` collateral into `100.00 YES` and `100.00 NO` pool reserves ($k = b_Y \cdot b_N = 10{,}000$) and records `100.0000` internal LP shares, emitting `FundingAdded`.

![Stage 2 — Liquidity provider workspace after 100 PRED funding](screenshots/02-lp-funding.png)

---

## Stage 3 — Public FPMM Share Purchase (Trader)

With the pool funded, the Trader approves `FPMM` and calls `buy(YES, 10 PRED, minShares)`. `FPMM` deducts the `0.3%` LP fee (`0.03 PRED`), splits the net `9.97 PRED` into complementary shares, updates pool reserves to `b_Y = 90.93` and `b_N = 109.97`, shifts the implied YES probability from `50.00%` to **`54.74%`**, and transfers `19.04 YES` shares to the Trader while emitting `Trade`.

![Stage 3 — Trader workspace after buying YES shares](screenshots/03-trader-buy-yes.png)

---

## Stage 4 — Live Off-Chain Quote & Slippage Preview (Trader)

Before signing any buy or sell transaction, the Trader workspace evaluates the exact integer FPMM equations off-chain (zero gas, no transaction submitted), displaying the fee, net amount, pool invariant $k = \text{YES} \times \text{NO}$ before and after execution, updated probability, and slippage protection bound (`minShares` / `maxShares` at the user's tolerance $\delta = 1\%$), alongside the Trader's cumulative receipt-based ETH gas cost.

![Stage 4 — Live pre-trade FPMM calculation preview and pool invariant check](screenshots/04-trader-quote-preview.png)

---

## Stage 5 — Bonded Outcome Report (Reporter)

After executing an additional `5 PRED` YES sale and advancing the local chain clock past trading close $T_c$ into the reporting window ($T_r \le t < T_p$), trading is blocked on-chain. The Reporter approves `Market` for bond $B = 10\text{ PRED}$ and calls `propose(YES, "ipfs://station-observation")`. The market transitions to **`Proposed`**, opens the challenge deadline $d = t_{\text{rep}} + W$, and emits `ReportProposed`.

![Stage 5 — Reporter workspace after submitting bonded YES report](screenshots/05-reporter-propose.png)

---

## Stage 6 — Equal-Bond Challenge (Challenger)

Inspecting the reported evidence before deadline $d$, the Challenger disagrees and submits the opposite outcome `NO` by approving and escrowing an equal counter-bond $B = 10\text{ PRED}$ via `challenge(NO, "ipfs://station-counter-evidence")`. The market transitions to **`Disputed`**, sets voting deadline $a = t_{\text{ch}} + V$, opens committee voting on `Voting SC`, and emits `VoteOpened` and `ReportChallenged`.

![Stage 6 — Challenger workspace after opening a dispute](screenshots/06-challenger-dispute.png)

---

## Stage 7 — Immediate 2-of-3 Committee Resolution (Voter 1 & Voter 2)

Registered committee members cast one immutable ballot each (`YES`, `NO`, or `INVALID`) via `Voting.castVote(...)`. After **Voter 1** and **Voter 2** both vote `NO`, the strict-majority threshold $m = 2$ is reached immediately inside Voter 2's transaction: `Voting SC` invokes `Market.onDecision(NO, deciders)`, `Market SC` publishes the `(0, 1)` payout vector to `CTF` once, records credits (`22.0000 PRED` for the winning Challenger; `1.5000 PRED` each for Voter 1 and Voter 2), and emits `DecisionReached` and `MarketResolved`.

![Stage 7 — Voter 2 workspace immediately after reaching 2-of-3 committee decision](screenshots/07-voter-committee-decision.png)

---

## Stage 8 — Pull-Based Settlement, LP Exit & Share Redemption

Resolution credits, liquidity withdrawal, fee claims, and share redemptions remain strictly decoupled:
1. **Challenger**, **Voter 1**, and **Voter 2** each call `Market.claimCredit()` (`CreditClaimed`).
2. **Liquidity Provider** calls `FPMM.removeFunding(...)` (`FundingRemoved`), `FPMM.claimFees()` (`FeesClaimed`), and `CTF.redeemPositions(...)` (`PayoutRedemption`).
3. **Trader** calls `CTF.redeemPositions(...)` (`PayoutRedemption`).

The Creator workspace confirms `Resolved` (`Outcome = NO`), `Lifecycle complete`, and the full ordered sequence of settlement events.

![Stage 8 — Creator workspace confirming completed lifecycle and settlement events](screenshots/08-settlement-complete.png)

### Final Collateral Conservation Check

| Role | Initial PRED | Final PRED | Net Change | Explanation |
|---|---:|---:|---:|---|
| Creator | 1,000.0000 | 995.0000 | `-5.0000` | Prefunded reporting reward $R = 2$ and voting budget $F = 3$ |
| Liquidity Provider | 1,000.0000 | 1,005.0000 | `+5.0000` | Redeemed winning NO inventory + accrued LP trading fees |
| Trader | 1,000.0000 | 995.0000 | `-5.0000` | Net spent `5.0000 PRED` on YES shares; YES resolved to `0` |
| Reporter | 1,000.0000 | 990.0000 | `-10.0000` | Bond $B = 10$ forfeited after report overturned |
| Challenger | 1,000.0000 | 1,012.0000 | `+12.0000` | Received $2B + R = 22.0000$ credit (`+12.0000` net over bond) |
| Voter 1 | 1,000.0000 | 1,001.5000 | `+1.5000` | Deciding voter share $F / m = 3 / 2$ |
| Voter 2 | 1,000.0000 | 1,001.5000 | `+1.5000` | Deciding voter share $F / m = 3 / 2$ |
| Voter 3 | 1,000.0000 | 1,000.0000 | `0.0000` | Did not vote (decision already reached at $m = 2$) |
| Observer | 1,000.0000 | 1,000.0000 | `0.0000` | Read-only participant |
| **Total** | **9,000.0000** | **9,000.0000** | **`0.0000`** | **Exact collateral conservation (0 residual in vaults)** |

---

## Stage 9 — Receipt-Based Chain Explorer

The integrated **Chain Explorer** reads every mined block, transaction, receipt, and decoded contract event directly from the local Ethereum node without double-counting nested internal calls. Each row displays the transaction hash, block height, acting entity, lifecycle step, contract function, execution status, actual gas consumed, and ETH network fee.

![Stage 9 — Integrated local Chain Explorer showing mined transactions, gas, and ETH fees](screenshots/09-chain-explorer.png)

---

## Stage 10 — Paper-to-Prototype Symbol Guide

The **Symbol Guide** maps every mathematical symbol defined in the paper ($t, T_c, T_r, T_p, W, V, d, a, b_Y, b_N, k, p_Y, f, B, R, F, m, n, \dots$) directly to its live on-chain state or active preview value.

![Stage 10 — Symbol guide linking paper notation to live contract state](screenshots/10-symbol-guide.png)
