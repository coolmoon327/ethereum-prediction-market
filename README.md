# Ethereum-Based Prediction Market & Role-Specific DApp

Reference Solidity smart-contract implementation, automated test suite, lifecycle evaluation harness, and React web DApp for a transparent Ethereum-based binary prediction market with:

- **Public On-Chain Auction (`FPMM.sol`)**: Fixed-product market maker ($b_Y \cdot b_N = k$) with exact integer arithmetic, slippage bounds (`minShares` / `maxShares`), LP fee accounting, and an on-chain trading close guard (`block.timestamp < T_c`).
- **Conditional-Share Custody (`ConditionalTokens.sol`)**: Binary ERC-1155-style share issuance, split/merge collateral conversion (`1 collateral <-> 1 YES + 1 NO`), and resolution-gated share redemption (`YES`, `NO`, `INVALID`).
- **Bonded Reporting & Committee Dispute Resolution (`Market.sol`, `Voting.sol`)**: Separated collateral and resolution-credit vaults, bonded outcome reporting, equal-bond challenging, registered $m$-of-$n$ strict-majority committee voting, and deterministic timeout exits (`INVALID` on missing reports or unfinished votes).
- **Test Collateral & Market Setup (`CollateralToken.sol`, `MarketFactory.sol`)**: ERC-20 test collateral (`PRED`) and atomic market wiring.
- **Role-Specific Web DApp (`dapp/`)**: Dedicated views for Creator, Liquidity Provider, Trader, Reporter, Challenger, Voters 1–3, and Observer, plus a live pre-trade quote calculator, symbol guide, and local receipt-based Chain Explorer.

> **Research Prototype Notice**: This repository is an academic research prototype designed for local Hardhat / Remix evaluation. It uses an unrestricted test ERC-20 faucet (`PRED`), a simplified binary conditional-token implementation, and local test accounts. Do **not** deploy directly with real funds on Ethereum mainnet.

---

## DApp Highlights & Visual Walkthrough

For the complete 10-stage illustrated lifecycle (setup, funding, trading, live quote preview, reporting, dispute, committee voting, settlement, chain explorer, and symbol guide), see **[docs/WALKTHROUGH.md](docs/WALKTHROUGH.md)**.

| Liquidity Provision (`FPMM.addFunding`) | Public FPMM Trading (`FPMM.buy`) |
| :---: | :---: |
| ![Liquidity Provider Workspace](docs/screenshots/02-lp-funding.png) | ![Trader Workspace](docs/screenshots/03-trader-buy-yes.png) |
| **2-of-3 Committee Resolution (`Voting.castVote`)** | **Receipt-Based Chain Explorer** |
| ![Committee Voting Resolution](docs/screenshots/07-voter-committee-decision.png) | ![Local Chain Explorer](docs/screenshots/09-chain-explorer.png) |

---

## Repository Structure

```text
contracts/
  CollateralToken.sol     # ERC-20 test collateral (PRED, 18 decimals)
  ConditionalTokens.sol   # Binary conditional share custody & redemption
  FPMM.sol                # Fixed-product market maker with closing-time guard
  Market.sol              # Market terms, bonded reporting, credits, CTF payout oracle
  Voting.sol              # Registered m-of-n committee dispute voting
  MarketFactory.sol       # Atomic deployment and linking helper
test/
  market.test.js          # Functional lifecycle & edge-case tests
  security.test.js        # Access control, reentrancy/state-order, and deadline guards
scripts/
  deploy.js               # Deploy contracts + Dubai rainfall demo market & export DApp config
  evaluate.js             # Run all 7 complete lifecycle paths (144 transactions) with assertions
  deploy-demo.js          # Deploy two demo markets (trading & dispute) for Remix inspection
  keeper.js               # Unprivileged deadline finalizer example
dapp/
  src/                    # React + Vite + ethers v6 role-based web DApp & Chain Explorer
  test/                   # 15 DApp unit tests (quoting math, receipt decoding, cost aggregation)
docs/
  WALKTHROUGH.md          # Complete 10-stage illustrated experimental walkthrough
  screenshots/            # Uniform 1440x900 (@2x Retina) DApp workflow screenshots
```

---

## Prerequisites

- **Node.js** 20+ (verified on Node.js 20 LTS and 24.22.x)
- **npm** 10+
- Solidity compiler `0.8.28` (automatically managed by Hardhat; settings: `viaIR: true`, optimizer `200` runs, EVM target `paris`)

---

## Quick Start

### 1. Install Dependencies

```bash
npm ci
npm --prefix dapp ci
```

### 2. Run Automated Tests

```bash
# 48 Solidity contract functional & security tests
npm test

# 15 DApp calculation & chain-explorer unit tests
npm --prefix dapp test

# Build production DApp bundle
npm run build:dapp
```

### 3. Run the 7-Path Lifecycle Evaluation

Executes all seven outcome branches (`unchallenged-yes`, `unchallenged-no`, `upheld`, `overturned`, `committee-invalid`, `voting-timeout`, and `no-report`) with full balance and zero-residual assertions, writing receipts to `evidence/`:

```bash
npm run evaluate
```

### 4. Launch the Local Web DApp

Open three terminals from the repository root:

```bash
# Terminal 1: Start local Hardhat blockchain (chain ID 31337)
npm run node

# Terminal 2: Deploy contracts and generate dapp/src/deployment.json
npm run deploy:local

# Terminal 3: Launch Vite development server
npm run dev
```

Then open **http://127.0.0.1:5173** in your browser. Use the top-right account switcher to move between Creator, Liquidity Provider, Trader, Reporter, Challenger, Voters 1–3, and Observer, and switch to the **Chain Explorer** tab to inspect mined transactions, decoded events, actual receipt gas, and ETH fees.

---

## Remix IDE Verification

1. Open [Remix IDE](https://remix.ethereum.org/) and upload the six Solidity files from `contracts/`.
2. Select Solidity `0.8.28`, EVM version `paris`, enable **Optimizer (`200` runs)** and **viaIR**, and compile `MarketFactory.sol`.
3. Deploy `CollateralToken`, `ConditionalTokens(collateral)`, and `MarketFactory(collateral, ctf)` on Remix VM or a local Hardhat provider (`chainId = 31337`).
4. Mint test `PRED` tokens, approve `MarketFactory` for `reportReward + votingBudget`, and invoke `createMarket(...)`.
5. Load the emitted `Market`, `Voting`, and `FPMM` addresses using Remix **At Address** to step through funding, trading, reporting, challenging, voting, finalization, and redemption.

---

## License

Released under the [MIT License](LICENSE).
