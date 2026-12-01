import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserProvider, Contract, ContractFactory, MaxUint256, formatEther, parseEther } from "ethers";
import initialDeployment from "./deployment.json";
import { FEE_DENOMINATOR, getAddFundingQuote, getBuyQuote, getRedemptionPayout, getRemoveFundingQuote, getSellQuote } from "./calculations.js";
import { loadChainHistory } from "./chain.js";
import { fmt, fmtGwei, fmtProduct, pricePct, short, timeText } from "./display.js";
import { ChainExplorer, EntityCostCard } from "./Explorer.jsx";
import { SYMBOL_GROUPS, SYMBOL_INDEX } from "./symbols.js";

const OUTCOMES = ["YES", "NO", "INVALID"];
const STATES = ["Open", "Proposed", "Disputed", "Resolved"];
const ROLES = [
  ["Creator", "Inspect every account and control the local demo clock."],
  ["Liquidity provider", "Fund the pool, remove liquidity, and collect trading fees."],
  ["Trader", "Buy and sell outcome shares with a slippage limit."],
  ["Reporter", "Submit the first outcome report and its evidence reference."],
  ["Challenger", "Dispute the report with the opposite outcome."],
  ["Voter 1", "Cast one committee ballot after a challenge."],
  ["Voter 2", "Cast one committee ballot after a challenge."],
  ["Voter 3", "Cast one committee ballot after a challenge."],
  ["Observer", "Inspect the market and help finalize it after a deadline."]
];
const SCALE = 10n ** 36n;

function phaseInfo(data) {
  if (data.state === undefined || data.now === undefined) return { name: "Loading", rule: "—", action: "Waiting for chain data" };
  const { state, now, tradingClose: Tc, reportingStart: Tr, reportingClose: Tp, reportDeadline: d, votingDeadline: a } = data;
  if (state === 3) return { name: "Resolved", rule: `Outcome = ${OUTCOMES[data.finalOutcome]}`, action: "Lifecycle complete" };
  if (state === 1) return now < d
    ? { name: "Challenge window", rule: "Proposed; t < d", target: d, action: "End challenge window at d" }
    : { name: "Report ready to finalize", rule: "Proposed; t ≥ d", canFinalize: true, action: "Finalize the reported outcome" };
  if (state === 2) return now < a
    ? { name: "Committee voting", rule: "Disputed; t < a", target: a, action: "End voting at a" }
    : { name: "Voting timeout ready", rule: "Disputed; t ≥ a", canFinalize: true, action: "Finalize as INVALID" };
  if (now < Tc) return { name: "Trading", rule: "Open; t < Tc", target: Tc, action: "Close trading at Tc" };
  if (now < Tr) return { name: "Waiting for reporting", rule: "Open; Tc ≤ t < Tr", target: Tr, action: "Open reporting at Tr" };
  if (now < Tp) return { name: "Reporting", rule: "Open; Tr ≤ t < Tp", target: Tp, action: "Close reporting at Tp" };
  return { name: "No-report finalization", rule: "Open; t ≥ Tp", canFinalize: true, action: "Finalize as INVALID" };
}

function Symbol({ id }) {
  const item = SYMBOL_INDEX[id];
  return item ? <dfn className="symbol" tabIndex={0} title={`${item.symbol}: ${item.meaning}`}>{item.symbol}</dfn> : null;
}

function SymbolLegend({ ids }) {
  return <details className="symbol-legend"><summary>Symbols used here</summary><div>{ids.map(id => <p key={id}><Symbol id={id}/><span>{SYMBOL_INDEX[id]?.meaning}</span></p>)}</div></details>;
}

function CalculationPreview({ title, formulas, symbols = [], children }) {
  return <div className="calculation-preview">
    <div className="preview-heading"><strong>{title}</strong><span><i/>Live · no transaction</span></div>
    <div className="formula-list">{formulas.map((formula, index) => <code key={index}>{formula}</code>)}</div>
    <SymbolLegend ids={symbols}/>
    {children}
    <p className="rounding-note">Rounded for display; calculations use the contract's integer arithmetic.</p>
  </div>;
}

function PoolChangeTable({ data, quote }) {
  if (!quote) return null;
  const kBefore = data.yes * data.no;
  return <div className="inventory-preview"><table><thead><tr><th>Pool</th><th>Before</th><th>After</th></tr></thead><tbody>
    <tr><td>YES</td><td>{fmt(data.yes, 6)}</td><td>{fmt(quote.yesAfter, 6)}</td></tr>
    <tr><td>NO</td><td>{fmt(data.no, 6)}</td><td>{fmt(quote.noAfter, 6)}</td></tr>
    <tr><td>k = YES × NO</td><td>{fmtProduct(kBefore, 4)}</td><td>{fmtProduct(quote.kAfter, 4)}</td></tr>
  </tbody></table></div>;
}

function Icon({ name, size = 18 }) {
  const paths = {
    arrow: <path d="M5 12h14M13 6l6 6-6 6"/>,
    check: <path d="m5 12 4 4L19 6"/>,
    wallet: <><path d="M3 6a2 2 0 0 1 2-2h13v4H5a2 2 0 0 1 0-4"/><path d="M3 6v12a2 2 0 0 0 2 2h15V8H5"/></>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    file: <><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h5"/></>,
    plus: <path d="M12 5v14M5 12h14"/>,
    reset: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></>,
    info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></>
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export default function App() {
  const provider = useMemo(() => new BrowserProvider({
    request: ({ method, params }) => fetch("http://127.0.0.1:8545", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params: params ?? [] })
    }).then(r => r.json()).then(j => { if (j.error) throw j.error; return j.result; })
  }), []);
  const [activeDeployment, setActiveDeployment] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("prediction-market-deployment-v2"));
      return saved?.bytecodes ? saved : initialDeployment;
    } catch { return initialDeployment; }
  });
  const [accountIndex, setAccountIndex] = useState(2);
  const [data, setData] = useState({ accounts: [] });
  const [events, setEvents] = useState([]);
  const [outcome, setOutcome] = useState(0);
  const [tradeMode, setTradeMode] = useState("buy");
  const [amount, setAmount] = useState("10");
  const [slippage, setSlippage] = useState("1");
  const [fund, setFund] = useState("100");
  const [removeAmount, setRemoveAmount] = useState("10");
  const [evidence, setEvidence] = useState("ipfs://station-observation");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState(null);
  const [view, setView] = useState("role");
  const [explorerFocus, setExplorerFocus] = useState({ tab: "transactions" });
  const [history, setHistory] = useState({ blocks: [], transactions: [], latestBlock: null });
  const historyRef = useRef(null);
  const historyLoading = useRef(false);

  const signer = useCallback(async index => provider.getSigner(activeDeployment.accounts[index ?? accountIndex]), [provider, accountIndex, activeDeployment]);
  const contract = useCallback(async (name, address, index) => {
    const targets = {
      CollateralToken: activeDeployment.collateral,
      ConditionalTokens: activeDeployment.ctf,
      MarketFactory: activeDeployment.factory,
      Market: activeDeployment.market,
      Voting: activeDeployment.voting,
      FPMM: activeDeployment.fpmm
    };
    return new Contract(address || targets[name], activeDeployment.abis[name], await signer(index));
  }, [activeDeployment, signer]);

  const refreshHistory = useCallback(async deployment => {
    if (historyLoading.current) return;
    historyLoading.current = true;
    try {
      const next = await loadChainHistory(provider, deployment, historyRef.current);
      historyRef.current = next;
      setHistory(next);
    } catch {
      setNotice({ error: true, text: "Cannot read complete block and receipt history from the local node." });
    } finally {
      historyLoading.current = false;
    }
  }, [provider]);

  const refresh = useCallback(async (deployment = activeDeployment) => {
    try {
      const market = new Contract(deployment.market, deployment.abis.Market, provider);
      const fpmm = new Contract(deployment.fpmm, deployment.abis.FPMM, provider);
      const voting = new Contract(deployment.voting, deployment.abis.Voting, provider);
      const ctf = new Contract(deployment.ctf, deployment.abis.ConditionalTokens, provider);
      const collateral = new Contract(deployment.collateral, deployment.abis.CollateralToken, provider);
      const current = deployment.accounts[accountIndex];
      const latest = await provider.getBlock("latest");
      const [question, evidenceSource, state, finalOutcome, tradingClose, reportingStart, reportingClose, conditionId, report, challenger, votingDeadline, bond, reportReward, votingBudget, challengeWindow, votingWindow, threshold, voters] = await Promise.all([
        market.question(), market.evidenceSource(), market.state(), market.finalOutcome(), market.tradingClose(), market.reportingStart(), market.reportingClose(), market.conditionId(), market.report(), market.challenger(), market.votingDeadline(),
        market.bond(), market.reportReward(), market.votingBudget(), market.challengeWindow(), market.votingWindow(), voting.threshold(), voting.voters()
      ]);
      const [yesId, noId] = await Promise.all([ctf.positionId(conditionId, 0), ctf.positionId(conditionId, 1)]);
      const [yes, no, price, feeBps, totalLpSupply, lpBalance, feeCredit, feeCheckpoint, feePerShare, credit, balance, yesShares, noShares, hasVoted, voteOf, yesVotes, noVotes, invalidVotes] = await Promise.all([
        fpmm.reserve(0), fpmm.reserve(1), fpmm.yesPrice().catch(() => 0n), fpmm.feeBps(), fpmm.totalLpSupply(), fpmm.lpBalance(current), fpmm.feeCredit(current), fpmm.feeCheckpoint(current), fpmm.feePerShare(),
        market.credit(current), collateral.balanceOf(current), ctf.balanceOf(yesId, current), ctf.balanceOf(noId, current), voting.hasVoted(current), voting.voteOf(current), voting.tally(0), voting.tally(1), voting.tally(2)
      ]);
      const accounts = await Promise.all(deployment.accounts.slice(0, 9).map(async (address, index) => {
        const [accountBalance, accountCredit, accountLp, accountYes, accountNo, eth] = await Promise.all([
          collateral.balanceOf(address), market.credit(address), fpmm.lpBalance(address), ctf.balanceOf(yesId, address), ctf.balanceOf(noId, address), provider.getBalance(address)
        ]);
        return { index, address, balance: accountBalance, credit: accountCredit, lpBalance: accountLp, yesShares: accountYes, noShares: accountNo, eth };
      }));
      setData({
        now: latest.timestamp, question, evidenceSource, state: Number(state), finalOutcome: Number(finalOutcome), tradingClose: Number(tradingClose), reportingStart: Number(reportingStart), reportingClose: Number(reportingClose), conditionId,
        report, reportDeadline: Number(report.deadline), challenger, votingDeadline: Number(votingDeadline), bond, reportReward, votingBudget, challengeWindow: Number(challengeWindow), votingWindow: Number(votingWindow), threshold: Number(threshold), voters,
        yes, no, price, feeBps: Number(feeBps), totalLpSupply, lpBalance, feeCredit, feeCheckpoint, feePerShare,
        credit, balance, yesShares, noShares, hasVoted, voteOf: Number(voteOf), tallies: [yesVotes, noVotes, invalidVotes], accounts
      });
      const specs = [
        [market, "MarketRegistered"], [market, "ReportProposed"], [market, "ReportChallenged"], [market, "MarketResolved"], [market, "CreditClaimed"],
        [fpmm, "FundingAdded"], [fpmm, "FundingRemoved"], [fpmm, "Trade"], [fpmm, "FeesClaimed"],
        [voting, "VoteOpened"], [voting, "VoteCast"], [voting, "DecisionReached"], [ctf, "PayoutRedemption"]
      ];
      const logs = (await Promise.all(specs.map(async ([c, name]) => (await c.queryFilter(c.filters[name](), 0, "latest")).map(e => ({ ...e, eventName: name }))))).flat();
      logs.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
      setEvents(logs.slice(-20).reverse());
      await refreshHistory(deployment);
    } catch (e) { setNotice({ error: true, text: "Cannot read the local chain. Use Creator → Reset demo to deploy a fresh local market." }); }
  }, [provider, accountIndex, activeDeployment, refreshHistory]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { const timer = setInterval(refresh, 5000); return () => clearInterval(timer); }, [refresh]);

  async function run(label, fn) {
    setBusy(label); setNotice(null);
    try {
      const tx = await fn();
      if (tx && typeof tx.wait === "function") { setNotice({ text: `${label} submitted…` }); await tx.wait(); }
      setNotice({ text: `${label} confirmed on chain.` });
      await refresh();
    } catch (e) { setNotice({ error: true, text: e.reason || e.shortMessage || e.message }); }
    finally { setBusy(""); }
  }

  const approve = async (tokenName, spender) => (await contract(tokenName)).approve(spender, MaxUint256);
  const buy = () => run("Purchase", async () => {
    if (quotedShares === null || !validTolerance) throw new Error("Enter a valid amount, slippage tolerance, and pool liquidity.");
    await (await approve("CollateralToken", activeDeployment.fpmm)).wait();
    return (await contract("FPMM")).buy(outcome, parseEther(amount), minShares);
  });
  const sell = () => run("Sale", async () => {
    if (sellQuote === null || !validTolerance) throw new Error("Enter a valid amount, slippage tolerance, and pool liquidity.");
    await (await (await contract("ConditionalTokens")).setApprovalForAll(activeDeployment.fpmm, true)).wait();
    return (await contract("FPMM")).sell(outcome, parseEther(amount), maxShares);
  });
  const addFunding = () => run("Liquidity deposit", async () => {
    await (await approve("CollateralToken", activeDeployment.fpmm)).wait();
    return (await contract("FPMM")).addFunding(parseEther(fund));
  });
  const removeFunding = () => run("Liquidity removal", async () => (await contract("FPMM")).removeFunding(parseEther(removeAmount)));
  const claimFees = () => run("Fee claim", async () => (await contract("FPMM")).claimFees());
  const propose = choice => run("Report", async () => {
    await (await approve("CollateralToken", activeDeployment.market)).wait();
    return (await contract("Market")).propose(choice, evidence);
  });
  const challenge = () => run("Challenge", async () => {
    await (await approve("CollateralToken", activeDeployment.market)).wait();
    return (await contract("Market")).challenge(Number(data.report.outcome) === 0 ? 1 : 0, evidence);
  });
  const vote = choice => run("Vote", async () => (await contract("Voting")).castVote(choice));
  const finalize = () => run("Finalization", async () => (await contract("Market")).finalize());
  const claim = () => run("Credit claim", async () => (await contract("Market")).claimCredit());
  const redeem = () => run("Redemption", async () => (await contract("ConditionalTokens")).redeemPositions(activeDeployment.conditionId, [data.yesShares, data.noShares]));

  const nextStage = () => run("Stage transition", async () => {
    const phase = phaseInfo(data);
    if (phase.target !== undefined && data.now < phase.target) {
      await provider.send("evm_setNextBlockTimestamp", [phase.target]);
      await provider.send("evm_mine", []);
      return null;
    }
    if (phase.canFinalize) return (await contract("Market")).finalize();
    throw new Error("The market lifecycle is already complete.");
  });

  async function resetDemo() {
    if (!window.confirm("Reset the entire local chain? All contracts, transactions, balances, and positions will be replaced by a fresh demo.")) return;
    setBusy("Reset"); setNotice(null);
    try {
      await provider.send("hardhat_reset", []);
      const creator = await provider.getSigner(initialDeployment.accounts[0]);
      const deploy = async (name, args = []) => {
        const factory = new ContractFactory(initialDeployment.abis[name], initialDeployment.bytecodes[name], creator);
        const instance = await factory.deploy(...args);
        await instance.waitForDeployment();
        return instance;
      };
      const token = await deploy("CollateralToken");
      const ctf = await deploy("ConditionalTokens", [await token.getAddress()]);
      const factory = await deploy("MarketFactory", [await token.getAddress(), await ctf.getAddress()]);
      for (const address of initialDeployment.accounts.slice(0, 9)) await (await token.mint(address, parseEther("1000"))).wait();
      await (await token.approve(await factory.getAddress(), MaxUint256)).wait();
      const now = (await provider.getBlock("latest")).timestamp;
      const tx = await factory.createMarket(
        "Will Dubai record at least 1 mm of rain tomorrow?",
        "Dubai International Airport station; 00:00–23:59 GST; rainfall >= 1 mm",
        [now + 3600, now + 7200, now + 86400], [3600, 3600],
        [parseEther("10"), parseEther("2"), parseEther("3")], initialDeployment.accounts.slice(5, 8), 2, 30
      );
      const receipt = await tx.wait();
      const event = receipt.logs.map(log => { try { return factory.interface.parseLog(log); } catch { return null; } }).find(x => x?.name === "MarketCreated");
      const nextDeployment = {
        ...initialDeployment,
        collateral: await token.getAddress(), ctf: await ctf.getAddress(), factory: await factory.getAddress(),
        market: event.args.market, voting: event.args.voting, fpmm: event.args.fpmm, conditionId: event.args.conditionId
      };
      localStorage.setItem("prediction-market-deployment-v2", JSON.stringify(nextDeployment));
      setActiveDeployment(nextDeployment);
      setEvents([]);
      historyRef.current = null;
      setHistory({ blocks: [], transactions: [], latestBlock: null });
      setExplorerFocus({ tab: "transactions" });
      setNotice({ text: "Reset confirmed. The chain, contracts, balances, and positions are fresh." });
      await refresh(nextDeployment);
    } catch (e) { setNotice({ error: true, text: e.reason || e.shortMessage || e.message }); }
    finally { setBusy(""); }
  }

  const buyQuote = getBuyQuote(amount, outcome, data);
  const sellPreview = getSellQuote(amount, outcome, data);
  const addQuote = getAddFundingQuote(fund, data);
  const removeQuote = getRemoveFundingQuote(removeAmount, data);
  const quotedShares = buyQuote?.shares ?? null;
  const sellQuote = sellPreview?.shares ?? null;
  const toleranceBps = Math.round(Number(slippage) * 100);
  const validTolerance = Number.isFinite(toleranceBps) && toleranceBps >= 0 && toleranceBps <= 10000;
  const minShares = quotedShares === null || !validTolerance ? 0n : quotedShares * BigInt(10000 - toleranceBps) / 10000n;
  const maxShares = sellQuote === null || !validTolerance ? 0n : sellQuote * BigInt(10000 + toleranceBps) / 10000n;
  const phase = phaseInfo(data);
  const pendingFees = data.feeCredit === undefined ? 0n : data.feeCredit + data.lpBalance * (data.feePerShare - data.feeCheckpoint) / SCALE;
  const redemptionPayout = data.state === 3 ? getRedemptionPayout(data.yesShares, data.noShares, data.finalOutcome) : null;
  const yesPct = data.price ? Number(formatEther(data.price)) * 100 : 0;
  const currentAddress = activeDeployment.accounts[accountIndex];
  const creatorBudget = data.reportReward === undefined ? null : data.reportReward + data.votingBudget;
  const successfulBondCredit = data.bond === undefined ? null : 2n * data.bond + data.reportReward;
  const unchallengedCredit = data.bond === undefined ? null : data.bond + data.reportReward;
  const minimumVoterShare = data.votingBudget === undefined || !data.threshold ? null : data.votingBudget / BigInt(data.threshold);

  function openTransaction(txHash) {
    setExplorerFocus({ tab: "transactions", txHash });
    setView("explorer");
  }
  function openEntity(address = currentAddress) {
    setExplorerFocus({ tab: "entities", entityAddress: address });
    setView("explorer");
  }
  function openCostGroup(group, address = currentAddress) {
    setExplorerFocus({ tab: "transactions", filters: { address, step: group.step, contractName: group.contractName, functionName: group.functionName } });
    setView("explorer");
  }
  function openRole(index = accountIndex) {
    setAccountIndex(index);
    setView("role");
  }

  function settlementActions() {
    if (data.state !== 3 && (data.credit ?? 0n) === 0n) return null;
    const hasPositions = (data.yesShares ?? 0n) + (data.noShares ?? 0n) > 0n;
    return <section className="card role-card">
      <div className="card-title">Your settlement</div>
      <div className="metric-grid three">
        <div><span>YES shares</span><strong>{fmt(data.yesShares)}</strong></div>
        <div><span>NO shares</span><strong>{fmt(data.noShares)}</strong></div>
        <div><span>Market credit</span><strong>{fmt(data.credit)} PRED</strong></div>
      </div>
      {data.state === 3 && hasPositions && <div className="redemption-preview">
        <div><span>Redemption preview</span><strong>{fmt(redemptionPayout, 6)} PRED</strong></div>
        <code>{data.finalOutcome === 0 ? `payout = ${fmt(data.yesShares, 6)} YES × 1 = ${fmt(redemptionPayout, 6)} PRED` : data.finalOutcome === 1 ? `payout = ${fmt(data.noShares, 6)} NO × 1 = ${fmt(redemptionPayout, 6)} PRED` : `payout = floor(YES / 2) + floor(NO / 2) = ${fmt(redemptionPayout, 6)} PRED`}</code>
      </div>}
      <div className="action-row">
        <button className="primary-btn" disabled={!!busy || !hasPositions || data.state !== 3} onClick={redeem}>Redeem all shares</button>
        <button className="secondary-btn" disabled={!!busy || (data.credit ?? 0n) === 0n} onClick={claim}>Claim {fmt(data.credit)} PRED</button>
      </div>
    </section>;
  }

  function incentivePanel(kind) {
    if (kind === "reporter") return <section className="card role-card incentive-card">
      <div className="card-title">Your bond and possible rewards</div>
      <div className="preview-metrics three">
        <div><span>Bond at risk · <Symbol id="B"/></span><strong>{fmt(data.bond, 4)} PRED</strong></div>
        <div><span>Unchallenged credit · B + R</span><strong>{fmt(unchallengedCredit, 4)} PRED</strong></div>
        <div className="highlight"><span>Current claimable credit</span><strong>{fmt(data.credit, 4)} PRED</strong></div>
      </div>
      <p className="section-copy">An unchallenged report credits B + R. If a dispute upholds your report, the credit is 2B + R = {fmt(successfulBondCredit)} PRED. An overturned report loses B; committee INVALID returns B. B is your returned principal, not profit.</p>
    </section>;
    if (kind === "challenger") return <section className="card role-card incentive-card">
      <div className="card-title">Challenge economics</div>
      <div className="preview-metrics three">
        <div><span>Required bond · <Symbol id="B"/></span><strong>{fmt(data.bond, 4)} PRED</strong></div>
        <div><span>Winning credit · 2B + R</span><strong>{fmt(successfulBondCredit, 4)} PRED</strong></div>
        <div className="highlight"><span>Current claimable credit</span><strong>{fmt(data.credit, 4)} PRED</strong></div>
      </div>
      <p className="section-copy">A successful challenge receives both bonds and R. A failed challenge loses your B; committee INVALID returns B. The 2B + R credit includes your own bond.</p>
    </section>;
    return <section className="card role-card incentive-card">
      <div className="card-title">Voting reward</div>
      <div className="preview-metrics three">
        <div><span>Total voting budget · <Symbol id="F"/></span><strong>{fmt(data.votingBudget, 4)} PRED</strong></div>
        <div><span>Share with exactly m deciders</span><strong>{fmt(minimumVoterShare, 4)} PRED</strong></div>
        <div className="highlight"><span>Current claimable credit</span><strong>{fmt(data.credit, 4)} PRED</strong></div>
      </div>
      <p className="section-copy">Only accounts whose already-cast ballot matches the committee decision share F. Each receives F / number of deciders; other voters receive zero. Any integer remainder returns to Creator.</p>
    </section>;
  }

  function creatorPage() {
    return <>
      <section className="card role-card control-card">
        <div className="card-title">Global stage control <span className="status">{phase.name}</span></div>
        <div className="current-time"><span>Current chain time <Symbol id="t"/></span><strong>{timeText(data.now)}</strong><code title="t is the current block timestamp; other symbols are defined in the Symbol guide.">{phase.rule}</code></div>
        <div className="time-grid">
          <div><span><Symbol id="Tc"/> · trading closes</span><strong>{timeText(data.tradingClose)}</strong></div>
          <div><span><Symbol id="Tr"/> · reporting opens</span><strong>{timeText(data.reportingStart)}</strong></div>
          <div><span><Symbol id="Tp"/> · reporting closes</span><strong>{timeText(data.reportingClose)}</strong></div>
          <div><span><Symbol id="d"/> · challenge deadline</span><strong>{timeText(data.reportDeadline)}</strong></div>
          <div><span><Symbol id="a"/> · voting deadline</span><strong>{timeText(data.votingDeadline)}</strong></div>
        </div>
        <p className="section-copy">Next stage advances the local clock or finalizes a market whose deadline has passed. It never clears balances, positions, or previous events.</p>
        <button className="primary-btn full" disabled={!!busy || data.state === 3 || data.state === undefined} onClick={nextStage}>{phase.action}<Icon name="arrow"/></button>
        <div className="reset-row">
          <div><strong>Reset the entire demo</strong><span>Clears the local chain and deploys new contracts. Each role receives 1000 PRED, then Creator funds the 5 PRED market budget.</span></div>
          <button className="danger-btn" disabled={!!busy} onClick={resetDemo}><Icon name="reset"/>Reset all</button>
        </div>
      </section>
      <section className="card role-card incentive-card">
        <div className="card-title">Market economics and committee</div>
        <div className="preview-metrics four">
          <div><span>Bond per side · <Symbol id="B"/></span><strong>{fmt(data.bond, 4)} PRED</strong></div>
          <div><span>Report reward · <Symbol id="R"/></span><strong>{fmt(data.reportReward, 4)} PRED</strong></div>
          <div><span>Voting budget · <Symbol id="F"/></span><strong>{fmt(data.votingBudget, 4)} PRED</strong></div>
          <div className="highlight"><span>Creator prefunding · R + F</span><strong>{fmt(creatorBudget, 4)} PRED</strong></div>
        </div>
        <div className="parameter-lines">
          <p><Symbol id="W"/> = {data.challengeWindow ?? "—"} seconds; <Symbol id="V"/> = {data.votingWindow ?? "—"} seconds.</p>
          <p><Symbol id="nCommittee"/> = {data.voters?.length ?? "—"} registered voters; <Symbol id="m"/> = {data.threshold ?? "—"} matching votes.</p>
          <p>Creator's R + F is escrow, not platform revenue. Finalization returns unused budgets as Market credit; winning reporters/challengers receive 2B + R, and deciding voters share F.</p>
        </div>
      </section>
      <section className="card role-card">
        <div className="card-title">Committee and report</div>
        <div className="metric-grid three">
          <div><span>YES votes</span><strong>{data.tallies ? Number(data.tallies[0]) : "—"}</strong></div>
          <div><span>NO votes</span><strong>{data.tallies ? Number(data.tallies[1]) : "—"}</strong></div>
          <div><span>INVALID votes</span><strong>{data.tallies ? Number(data.tallies[2]) : "—"}</strong></div>
        </div>
        <dl><div><dt>Reported outcome</dt><dd>{data.state > 0 ? OUTCOMES[Number(data.report.outcome)] : "No report"}</dd></div><div><dt>Final outcome</dt><dd>{data.state === 3 ? OUTCOMES[data.finalOutcome] : "Not resolved"}</dd></div></dl>
      </section>
      <section className="card role-card">
        <div className="card-title">All role balances</div>
        <div className="table-wrap"><table><thead><tr><th>Role</th><th>PRED</th><th>YES</th><th>NO</th><th>LP</th><th>Credit</th></tr></thead><tbody>
          {data.accounts.map(row => <tr key={row.address}><td><strong>{ROLES[row.index][0]}</strong><small>{short(row.address)}</small></td><td>{fmt(row.balance, 2)}</td><td>{fmt(row.yesShares, 2)}</td><td>{fmt(row.noShares, 2)}</td><td>{fmt(row.lpBalance, 2)}</td><td>{fmt(row.credit, 2)}</td></tr>)}
        </tbody></table></div>
      </section>
      {settlementActions()}
    </>;
  }

  function poolMetrics() {
    return <div className="metric-grid three">
      <div><span>YES pool · <Symbol id="bY"/></span><strong>{fmt(data.yes, 2)}</strong></div>
      <div><span>NO pool · <Symbol id="bN"/></span><strong>{fmt(data.no, 2)}</strong></div>
      <div><span>Trading fee · <Symbol id="f"/></span><strong>{data.feeBps === undefined ? "—" : `${data.feeBps / 100}%`}</strong></div>
    </div>;
  }

  function lpPage() {
    return <>
      <section className="card role-card">
        <div className="card-title">Your liquidity</div>
        {poolMetrics()}
        <div className="metric-grid three second-row">
          <div><span>Your LP shares</span><strong>{fmt(data.lpBalance)}</strong></div>
          <div><span>Total LP shares</span><strong>{fmt(data.totalLpSupply)}</strong></div>
          <div><span>Fees available</span><strong>{fmt(pendingFees)} PRED</strong></div>
        </div>
      </section>
      <section className="card role-card">
        <div className="card-title">Add liquidity <span className="status">No funding fee</span></div>
        <p className="section-copy">Available only while t &lt; Tc. The deposit is split into YES/NO; the pool keeps the current inventory ratio and returns any excess to you.</p>
        <label className="field"><span>Funding amount</span><div><input type="number" min="0" value={fund} onChange={e => setFund(e.target.value)}/><b>PRED</b></div></label>
        {addQuote ? <CalculationPreview title="What this deposit changes" symbols={["L", "M", "y", "nLp"]} formulas={addQuote.initial ? [
          `LP minted = amount = ${fmt(addQuote.lpMinted, 6)} LP`,
          `Pool receives ${fmt(addQuote.yesKept, 6)} YES + ${fmt(addQuote.noKept, 6)} NO`
        ] : [
          `M = max(${fmt(data.yes, 6)}, ${fmt(data.no, 6)}) = ${fmt(addQuote.largest, 6)}`,
          `LP minted = amount × L / M = ${fmt(addQuote.amount, 6)} × ${fmt(data.totalLpSupply, 6)} / ${fmt(addQuote.largest, 6)} = ${fmt(addQuote.lpMinted, 6)} LP`,
          `YES kept = floor(amount × y / M) = ${fmt(addQuote.yesKept, 6)}; YES returned = ${fmt(addQuote.yesReturned, 6)}`,
          `NO kept = floor(amount × n / M) = ${fmt(addQuote.noKept, 6)}; NO returned = ${fmt(addQuote.noReturned, 6)}`
        ]}>
          <div className="preview-metrics three">
            <div><span>New LP shares</span><strong>+{fmt(addQuote.lpMinted, 6)}</strong></div>
            <div><span>Your LP total after</span><strong>{fmt(addQuote.accountLpAfter, 6)}</strong></div>
            <div><span>Your pool share after</span><strong>{(Number(addQuote.accountShareBps) / 100).toFixed(2)}%</strong></div>
          </div>
          <PoolChangeTable data={data} quote={addQuote}/>
          <div className="estimate"><span>YES price after deposit</span><strong>{pricePct(addQuote.yesPriceAfter)}%</strong></div>
        </CalculationPreview> : <p className="preview-empty">Enter a positive funding amount to preview LP shares, returned positions, and the new k.</p>}
        <button className="primary-btn full" disabled={!!busy || !addQuote || data.state !== 0 || data.now >= data.tradingClose} onClick={addFunding}><Icon name="plus"/>Add liquidity</button>
      </section>
      <section className="card role-card">
        <div className="card-title">Remove liquidity and collect fees</div>
        <p className="section-copy">Removal returns your share of the YES/NO inventory. It does not directly return collateral and remains available after resolution.</p>
        <label className="field"><span>lpShares to remove</span><div><input type="number" min="0" value={removeAmount} onChange={e => setRemoveAmount(e.target.value)}/><b>LP</b></div></label>
        {removeQuote ? <CalculationPreview title="What you would receive" symbols={["L", "lpShares", "y", "nLp"]} formulas={[
          `YES out = floor(y × lpShares / L) = floor(${fmt(data.yes, 6)} × ${fmt(removeQuote.lpShares, 6)} / ${fmt(data.totalLpSupply, 6)}) = ${fmt(removeQuote.yesOut, 6)}`,
          `NO out = floor(n × lpShares / L) = floor(${fmt(data.no, 6)} × ${fmt(removeQuote.lpShares, 6)} / ${fmt(data.totalLpSupply, 6)}) = ${fmt(removeQuote.noOut, 6)}`,
          `Complete pairs available to merge = min(YES out, NO out) = ${fmt(removeQuote.mergeable, 6)} PRED`
        ]}>
          <div className="preview-metrics three">
            <div><span>YES returned</span><strong>{fmt(removeQuote.yesOut, 6)}</strong></div>
            <div><span>NO returned</span><strong>{fmt(removeQuote.noOut, 6)}</strong></div>
            <div><span>Fees stay available</span><strong>{fmt(pendingFees, 6)} PRED</strong></div>
          </div>
          <PoolChangeTable data={data} quote={removeQuote}/>
          <div className="scenario-title">Value of the returned inventory after resolution</div>
          <div className="preview-metrics three scenario-grid">
            <div><span>If YES wins</span><strong>{fmt(removeQuote.payoutYes, 6)} PRED</strong></div>
            <div><span>If NO wins</span><strong>{fmt(removeQuote.payoutNo, 6)} PRED</strong></div>
            <div><span>If INVALID</span><strong>{fmt(removeQuote.payoutInvalid, 6)} PRED</strong></div>
          </div>
          <p className="preview-note">Scenario payouts exclude your separately claimable fees. INVALID applies integer division to each side.</p>
          {removeQuote.exceedsBalance && <p className="preview-warning">This exceeds your current LP balance of {fmt(data.lpBalance, 6)}.</p>}
        </CalculationPreview> : <p className="preview-empty">Enter a positive LP amount up to the total LP supply to preview the returned inventory.</p>}
        <div className="action-row"><button className="secondary-btn" disabled={!!busy || !removeQuote || removeQuote.exceedsBalance || (data.lpBalance ?? 0n) === 0n} onClick={removeFunding}>Remove liquidity</button><button className="primary-btn" disabled={!!busy || pendingFees === 0n} onClick={claimFees}>Claim {fmt(pendingFees)} PRED fees</button></div>
      </section>
      {settlementActions()}
    </>;
  }

  function traderPage() {
    return <>
      <section className="card role-card market-card">
        <div className="probability"><div><span>MARKET IMPLIED PROBABILITY · <Symbol id="pY"/></span><strong>{yesPct.toFixed(2)}<small>% YES</small></strong></div><div className="price-no"><span>NO · <Symbol id="pN"/></span><strong>{data.price ? (100 - yesPct).toFixed(2) : "—"}%</strong></div></div>
        <div className="prob-bar"><span style={{ width: `${yesPct}%` }}/></div>
        {poolMetrics()}
      </section>
      <section className="card role-card">
        <div className="card-title">Trade outcome shares <span className="status">t &lt; Tc</span></div>
        <div className="outcome-buttons"><button className={outcome === 0 ? "yes active" : "yes"} onClick={() => setOutcome(0)}><span>YES</span><strong>{yesPct.toFixed(2)}%</strong></button><button className={outcome === 1 ? "no active" : "no"} onClick={() => setOutcome(1)}><span>NO</span><strong>{data.price ? (100 - yesPct).toFixed(2) : "—"}%</strong></button></div>
        <div className="trade-mode" role="tablist" aria-label="Trade preview mode">
          <button role="tab" aria-selected={tradeMode === "buy"} className={tradeMode === "buy" ? "active" : ""} onClick={() => setTradeMode("buy")}>Buy</button>
          <button role="tab" aria-selected={tradeMode === "sell"} className={tradeMode === "sell" ? "active" : ""} onClick={() => setTradeMode("sell")}>Sell</button>
        </div>
        <label className="field"><span>{tradeMode === "buy" ? `PRED to spend on ${OUTCOMES[outcome]} · amount` : `Net PRED to receive from ${OUTCOMES[outcome]} sale · returnAmount`}</span><div><input type="number" min="0" value={amount} onChange={e => setAmount(e.target.value)}/><b>PRED</b></div></label>
        <p className="input-help">{tradeMode === "buy" ? "The fee is deducted from this amount; only the remainder buys shares." : "You receive exactly this net amount if the transaction succeeds; the contract calculates the shares and fee."}</p>
        <label className="field"><span>Slippage tolerance</span><div><input type="number" min="0" max="100" step="0.1" value={slippage} onChange={e => setSlippage(e.target.value)}/><b>%</b></div></label>
        {tradeMode === "buy" ? buyQuote ? <CalculationPreview title={`Buy ${OUTCOMES[outcome]} · live calculation`} symbols={["f", "S", "O", "k", "amount", "netAmount", "shares", "minShares"]} formulas={[
          `fee = floor(amount × f / 10000) = floor(${fmt(buyQuote.amount, 6)} × ${data.feeBps} / 10000) = ${fmt(buyQuote.fee, 6)} PRED`,
          `netAmount = amount − fee = ${fmt(buyQuote.net, 6)} PRED; k = S × O = ${fmtProduct(buyQuote.k, 4)}`,
          `S′ = ceil(k / (O + netAmount)) = ${fmt(buyQuote.targetAfter, 6)} ${OUTCOMES[outcome]}`,
          `shares = netAmount + S − S′ = ${fmt(buyQuote.net, 6)} + ${fmt(buyQuote.target, 6)} − ${fmt(buyQuote.targetAfter, 6)} = ${fmt(buyQuote.shares, 6)} ${OUTCOMES[outcome]}`
        ]}>
          <div className="preview-metrics three">
            <div className="highlight"><span>You receive</span><strong>{fmt(buyQuote.shares, 6)} {OUTCOMES[outcome]}</strong></div>
            <div><span>Trading fee</span><strong>{fmt(buyQuote.fee, 6)} PRED</strong></div>
            <div><span>Average price paid</span><strong>{fmt(buyQuote.averagePrice, 6)} PRED</strong></div>
          </div>
          <PoolChangeTable data={data} quote={buyQuote}/>
          <div className="estimate"><span>YES price after trade</span><strong>{pricePct(buyQuote.yesPriceAfter)}%</strong></div>
          <div className="estimate"><span>Minimum received at {slippage}% slippage</span><strong>{validTolerance ? `${fmt(minShares, 6)} ${OUTCOMES[outcome]}` : "Invalid tolerance"}</strong></div>
          <div className="estimate"><span>Your selected position after</span><strong>{fmt(buyQuote.positionAfter, 6)} {OUTCOMES[outcome]}</strong></div>
          {buyQuote.sufficientCollateral === false && <p className="preview-warning">Your PRED balance is below this purchase amount.</p>}
        </CalculationPreview> : <p className="preview-empty">Enter a valid amount with an initialized pool to preview the purchase.</p>
        : sellPreview ? <CalculationPreview title={`Sell ${OUTCOMES[outcome]} · live calculation`} symbols={["f", "S", "O", "returnAmount", "gross", "shares", "maxShares"]} formulas={[
          `gross = ceil(returnAmount × 10000 / (10000 − f)) = ceil(${fmt(sellPreview.returnAmount, 6)} × 10000 / ${FEE_DENOMINATOR - BigInt(data.feeBps)}) = ${fmt(sellPreview.gross, 6)} PRED`,
          `S′ = ceil(k / (O − gross)) = ${fmt(sellPreview.targetAfter, 6)} ${OUTCOMES[outcome]}`,
          `required shares = gross + S′ − S = ${fmt(sellPreview.gross, 6)} + ${fmt(sellPreview.targetAfter, 6)} − ${fmt(sellPreview.target, 6)} = ${fmt(sellPreview.shares, 6)} ${OUTCOMES[outcome]}`,
          `burn ${fmt(sellPreview.burned, 6)} YES + ${fmt(sellPreview.burned, 6)} NO; retain ${fmt(sellPreview.retained, 6)} ${OUTCOMES[outcome]} in the pool`,
          `LP fee = gross − returnAmount = ${fmt(sellPreview.fee, 6)} PRED; seller receives ${fmt(sellPreview.returnAmount, 6)} PRED`
        ]}>
          <div className="preview-metrics three">
            <div className="highlight"><span>You pay</span><strong>{fmt(sellPreview.shares, 6)} {OUTCOMES[outcome]}</strong></div>
            <div><span>You receive net</span><strong>{fmt(sellPreview.returnAmount, 6)} PRED</strong></div>
            <div><span>LP fee</span><strong>{fmt(sellPreview.fee, 6)} PRED</strong></div>
          </div>
          <PoolChangeTable data={data} quote={sellPreview}/>
          <div className="estimate"><span>YES price after trade</span><strong>{pricePct(sellPreview.yesPriceAfter)}%</strong></div>
          <div className="estimate"><span>Maximum shares at {slippage}% slippage</span><strong>{validTolerance ? `${fmt(maxShares, 6)} ${OUTCOMES[outcome]}` : "Invalid tolerance"}</strong></div>
          <div className="estimate"><span>Your selected position after</span><strong>{fmt(sellPreview.balanceAfter, 6)} {OUTCOMES[outcome]}</strong></div>
          {sellPreview.sufficientShares === false && <p className="preview-warning">This sale requires more {OUTCOMES[outcome]} than your current balance of {fmt(sellPreview.selectedBalance, 6)}.</p>}
        </CalculationPreview> : <p className="preview-empty">Enter a valid net return below the available opposite-side reserve to preview the sale.</p>}
        <button className={tradeMode === "buy" ? "primary-btn full" : "secondary-btn full"} disabled={!!busy || !validTolerance || data.state !== 0 || data.now >= data.tradingClose || (tradeMode === "buy" ? !buyQuote || buyQuote.sufficientCollateral === false : !sellPreview || sellPreview.sufficientShares === false)} onClick={tradeMode === "buy" ? buy : sell}>{tradeMode === "buy" ? `Buy ${OUTCOMES[outcome]}` : `Sell ${OUTCOMES[outcome]} for ${amount || "0"} PRED net`}</button>
      </section>
      {settlementActions()}
    </>;
  }

  function reporterPage() {
    const canReport = data.state === 0 && data.now >= data.reportingStart && data.now < data.reportingClose;
    return <>
      {incentivePanel("reporter")}
      <section className="card role-card">
        <div className="card-title">Outcome report <span className="status">{STATES[data.state] || "—"}</span></div>
        <p className="section-copy">Submit YES or NO during Tr ≤ t &lt; Tp. The report requires bond B = {fmt(data.bond)} PRED. The evidence field stores a reference for other participants to inspect.</p>
        <label className="field"><span>Evidence reference</span><div><input value={evidence} onChange={e => setEvidence(e.target.value)}/></div></label>
        <div className="action-row"><button className="primary-btn" disabled={!!busy || !canReport} onClick={() => propose(0)}>Report YES</button><button className="secondary-btn" disabled={!!busy || !canReport} onClick={() => propose(1)}>Report NO</button></div>
        {data.state > 0 && <dl><div><dt>Current report</dt><dd>{OUTCOMES[Number(data.report.outcome)]}</dd></div><div><dt>Evidence</dt><dd className="wrap-value">{data.report.evidence}</dd></div><div><dt>Challenge deadline d</dt><dd>{timeText(data.reportDeadline)}</dd></div></dl>}
        {data.state === 1 && data.now >= data.reportDeadline && <button className="primary-btn full" disabled={!!busy} onClick={finalize}>Finalize unchallenged report</button>}
      </section>
      {settlementActions()}
    </>;
  }

  function challengerPage() {
    return <>
      {incentivePanel("challenger")}
      <section className="card role-card">
        <div className="card-title">Challenge the report <span className="status">{STATES[data.state] || "—"}</span></div>
        {data.state === 0 ? <p className="section-copy">There is no report to challenge. Wait until the Reporter submits one.</p> : <>
          <dl><div><dt>Reported outcome</dt><dd>{OUTCOMES[Number(data.report.outcome)]}</dd></div><div><dt>Report evidence</dt><dd className="wrap-value">{data.report.evidence}</dd></div><div><dt>Challenge deadline d</dt><dd>{timeText(data.reportDeadline)}</dd></div></dl>
          <p className="section-copy">Before d, you can submit the opposite YES/NO outcome with your own evidence and bond B = {fmt(data.bond)} PRED. This opens committee voting.</p>
          <label className="field"><span>Counter-evidence reference</span><div><input value={evidence} onChange={e => setEvidence(e.target.value)}/></div></label>
          <button className="primary-btn full" disabled={!!busy || data.state !== 1 || data.now >= data.reportDeadline} onClick={challenge}>Challenge with {Number(data.report.outcome) === 0 ? "NO" : "YES"}</button>
        </>}
      </section>
      {settlementActions()}
    </>;
  }

  function voterPage() {
    const canVote = data.state === 2 && data.now < data.votingDeadline && !data.hasVoted;
    return <>
      {incentivePanel("voter")}
      <section className="card role-card">
        <div className="card-title">Committee ballot <span className="status">{data.threshold ?? "—"} of {data.voters?.length ?? "—"} required</span></div>
        <div className="metric-grid three"><div><span>YES</span><strong>{data.tallies ? Number(data.tallies[0]) : "—"}</strong></div><div><span>NO</span><strong>{data.tallies ? Number(data.tallies[1]) : "—"}</strong></div><div><span>INVALID</span><strong>{data.tallies ? Number(data.tallies[2]) : "—"}</strong></div></div>
        <p className="section-copy">Each registered voter has one immutable ballot. m = {data.threshold ?? "—"} votes for the same outcome resolve the market immediately. Voting remains open while t &lt; a.</p>
        {data.hasVoted && <p className="your-vote"><Icon name="check"/>Your recorded vote: <strong>{OUTCOMES[data.voteOf]}</strong></p>}
        <div className="vote-grid">{[0, 1, 2].map(choice => <button key={choice} disabled={!!busy || !canVote} onClick={() => vote(choice)}>Vote {OUTCOMES[choice]}</button>)}</div>
        {data.state === 2 && data.now >= data.votingDeadline && <button className="secondary-btn full" disabled={!!busy} onClick={finalize}>Finalize voting timeout</button>}
      </section>
      {settlementActions()}
    </>;
  }

  function observerPage() {
    const canFinalize = (data.state === 0 && data.now >= data.reportingClose) || (data.state === 1 && data.now >= data.reportDeadline) || (data.state === 2 && data.now >= data.votingDeadline);
    return <section className="card role-card">
      <div className="card-title">Read-only market monitor <span className="status">{phase.name}</span></div>
      <p className="section-copy">Observer has no special role in the protocol. Like any account, it may submit finalize after the applicable deadline.</p>
      <dl><div><dt>Current interval</dt><dd>{phase.rule}</dd></div><div><dt>Chain time t</dt><dd>{timeText(data.now)}</dd></div><div><dt>Market state</dt><dd>{STATES[data.state] || "—"}</dd></div><div><dt>Final outcome</dt><dd>{data.state === 3 ? OUTCOMES[data.finalOutcome] : "Not resolved"}</dd></div></dl>
      {canFinalize && <button className="primary-btn full" disabled={!!busy} onClick={finalize}>Finalize after deadline</button>}
    </section>;
  }

  function symbolValue(id) {
    const latestTx = history.transactions.at(-1);
    const largest = data.yes !== undefined ? (data.yes > data.no ? data.yes : data.no) : undefined;
    const values = {
      t: timeText(data.now), Tc: timeText(data.tradingClose), Tr: timeText(data.reportingStart), Tp: timeText(data.reportingClose),
      W: data.challengeWindow === undefined ? "—" : `${data.challengeWindow} seconds`, V: data.votingWindow === undefined ? "—" : `${data.votingWindow} seconds`,
      d: data.state > 0 ? timeText(data.reportDeadline) : "Not scheduled", a: data.state > 1 ? timeText(data.votingDeadline) : "Not scheduled",
      omega: data.state === 3 ? OUTCOMES[data.finalOutcome] : "Not resolved", Y: "Outcome index 0", N: "Outcome index 1",
      bY: data.yes === undefined ? "—" : `${fmt(data.yes, 6)} YES`, bN: data.no === undefined ? "—" : `${fmt(data.no, 6)} NO`,
      k: data.yes === undefined ? "—" : fmtProduct(data.yes * data.no),
      pY: data.yes !== undefined && data.yes + data.no > 0n ? `${pricePct(data.price)}%` : "No liquidity",
      pN: data.yes !== undefined && data.yes + data.no > 0n ? `${(100 - yesPct).toFixed(2)}%` : "No liquidity",
      Delta: buyQuote ? `${fmt(buyQuote.net, 6)} PRED in current buy preview` : "Enter a Trader buy amount",
      qY: outcome === 0 && buyQuote ? `${fmt(buyQuote.shares, 6)} YES in current preview` : "Select YES and enter a buy amount",
      f: data.feeBps === undefined ? "—" : `${data.feeBps} bps = ${data.feeBps / 100}%`,
      S: buyQuote ? `${fmt(buyQuote.target, 6)} ${OUTCOMES[outcome]}` : "—", O: buyQuote ? `${fmt(buyQuote.opposite, 6)} ${OUTCOMES[1 - outcome]}` : "—",
      amount: buyQuote ? `${fmt(buyQuote.amount, 6)} PRED` : "—", netAmount: buyQuote ? `${fmt(buyQuote.net, 6)} PRED` : "—",
      fee: tradeMode === "buy" ? (buyQuote ? `${fmt(buyQuote.fee, 6)} PRED` : "—") : (sellPreview ? `${fmt(sellPreview.fee, 6)} PRED` : "—"),
      returnAmount: sellPreview ? `${fmt(sellPreview.returnAmount, 6)} PRED` : "—", gross: sellPreview ? `${fmt(sellPreview.gross, 6)} PRED` : "—",
      shares: tradeMode === "buy" ? (buyQuote ? fmt(buyQuote.shares, 6) : "—") : (sellPreview ? fmt(sellPreview.shares, 6) : "—"),
      minShares: buyQuote ? `${fmt(minShares, 6)} shares` : "—", maxShares: sellPreview ? `${fmt(maxShares, 6)} shares` : "—",
      ceil: "Contract upward rounding", floor: "Contract downward rounding",
      L: data.totalLpSupply === undefined ? "—" : `${fmt(data.totalLpSupply, 6)} LP`, M: largest === undefined ? "—" : fmt(largest, 6),
      lpShares: removeQuote ? `${fmt(removeQuote.lpShares, 6)} LP` : "—", y: data.yes === undefined ? "—" : fmt(data.yes, 6), nLp: data.no === undefined ? "—" : fmt(data.no, 6),
      nCommittee: data.voters?.length ?? "—", m: data.threshold ?? "—", B: data.bond === undefined ? "—" : `${fmt(data.bond, 6)} PRED`,
      R: data.reportReward === undefined ? "—" : `${fmt(data.reportReward, 6)} PRED`, F: data.votingBudget === undefined ? "—" : `${fmt(data.votingBudget, 6)} PRED`,
      G: latestTx ? `${latestTx.gasUsed.toLocaleString()} (latest transaction)` : "—", q: latestTx ? `${fmtGwei(latestTx.effectiveGasPrice)} gwei/gas (latest)` : "—",
      Ceth: latestTx ? `${fmt(latestTx.fee, 10)} ETH (latest)` : "—", ETH: "Native gas token", PRED: "18-decimal test collateral", gwei: "10⁹ gwei = 1 ETH",
      beta: "Background LMSR only", nLmsr: "Background LMSR only", ln: "Natural logarithm"
    };
    return values[id] ?? "—";
  }

  function symbolGuidePage() {
    const roleLinks = { lifecycle: 0, fpmm: 2, lp: 1, governance: 0, cost: 2, background: 2 };
    return <>
      <section className="card role-card symbol-intro"><div className="card-title">Notation linked to the live prototype</div><p className="section-copy">Hover or focus any underlined symbol in the workspace for its meaning. Expand “Symbols used here” beside a calculation for local definitions. Current values below come from the active market or your current preview; background-only symbols are explicitly separated.</p></section>
      {SYMBOL_GROUPS.map(group => <section className="card role-card symbol-group" key={group.id}>
        <div className="card-title">{group.title}<button className="text-button" onClick={() => openRole(roleLinks[group.id])}>Open related page →</button></div>
        <p className="section-copy">{group.context}</p>
        <div className="table-wrap"><table><thead><tr><th>Symbol</th><th>Meaning</th><th>Current value / status</th></tr></thead><tbody>{group.entries.map(entry => <tr key={entry.id}><td><Symbol id={entry.id}/></td><td className="meaning-cell">{entry.meaning}</td><td className="wrap-value">{symbolValue(entry.id)}</td></tr>)}</tbody></table></div>
      </section>)}
    </>;
  }

  function rolePage() {
    if (accountIndex === 0) return creatorPage();
    if (accountIndex === 1) return lpPage();
    if (accountIndex === 2) return traderPage();
    if (accountIndex === 3) return reporterPage();
    if (accountIndex === 4) return challengerPage();
    if (accountIndex >= 5 && accountIndex <= 7) return voterPage();
    return observerPage();
  }

  const heading = view === "role" ? { eyebrow: "ROLE-SPECIFIC PAGE", title: ROLES[accountIndex][0], copy: ROLES[accountIndex][1] } : view === "explorer" ? { eyebrow: "LOCAL BLOCKCHAIN", title: "Chain explorer", copy: "Inspect every block, transaction, receipt, event, entity, and its actual network cost." } : { eyebrow: "PAPER ↔ PROTOTYPE", title: "Symbol guide", copy: "Definitions, formulas, and current values without crowding the operation pages." };

  return <div>
    <header className="topbar"><a className="brand" href="#" onClick={event => { event.preventDefault(); openRole(); }}><span className="brandmark">B</span><span className="brand-name">Blockchain for Prediction Markets</span><span className="beta">LOCAL TESTNET</span></a><div className="header-right"><span className="network"><i/>Hardhat · 31337</span><label className="account-select"><Icon name="wallet"/><select aria-label="Role page" value={accountIndex} onChange={event => openRole(Number(event.target.value))}>{ROLES.map((role, i) => <option key={role[0]} value={i}>{role[0]} · {short(activeDeployment.accounts[i])}</option>)}</select></label></div></header>
    <main>
      <nav className="app-nav" aria-label="Main views">
        <button className={view === "role" ? "active" : ""} onClick={() => setView("role")}>Role workspace</button>
        <button className={view === "explorer" ? "active" : ""} onClick={() => { setExplorerFocus({ tab: "transactions" }); setView("explorer"); }}>Chain explorer</button>
        <button className={view === "symbols" ? "active" : ""} onClick={() => setView("symbols")}>Symbol guide</button>
      </nav>
      <section className="role-heading"><div><div className="eyebrow">{heading.eyebrow}</div><h1>{heading.title}</h1><p>{heading.copy}</p></div>{view === "role" ? <div className="phase-badge"><span>Current stage</span><strong>{phase.name}</strong><code title="Open Symbol guide for T_c, T_r, T_p, d, a, and t.">{phase.rule}</code></div> : <div className="phase-badge"><span>{view === "explorer" ? "Current chain height" : "Notation coverage"}</span><strong>{view === "explorer" ? history.latestBlock ?? "Loading…" : `${SYMBOL_GROUPS.reduce((sum, group) => sum + group.entries.length, 0)} symbols`}</strong><code>{view === "explorer" ? `${history.transactions.length} mined transactions` : "Paper and live DApp"}</code></div>}</section>
      {view === "role" && <section className="market-question"><Icon name="file"/><div><strong>{data.question || "Loading market…"}</strong><span>{data.evidenceSource || "Registered evidence source"}</span></div></section>}
      {view === "role" ? <div className="layout">
        <div className="primary">{rolePage()}<EntityCostCard address={currentAddress} roleName={ROLES[accountIndex][0]} history={history} onOpen={() => openEntity()} onGroup={group => openCostGroup(group)}/></div>
        <aside>
          <section className="card side-card"><div className="card-title">Your account</div><dl><div><dt>Role</dt><dd>{ROLES[accountIndex][0]}</dd></div><div><dt>Address</dt><dd className="wrap-value"><button className="table-link" onClick={() => openEntity()}>{short(currentAddress)}</button></dd></div><div><dt>PRED balance</dt><dd>{fmt(data.balance, 4)}</dd></div><div><dt>ETH balance</dt><dd>{fmt(data.accounts[accountIndex]?.eth, 6)}</dd></div><div><dt>YES / NO</dt><dd>{fmt(data.yesShares, 2)} / {fmt(data.noShares, 2)}</dd></div><div><dt>Market credit</dt><dd>{fmt(data.credit, 4)}</dd></div></dl></section>
          <section className="card side-card"><div className="card-title">On-chain activity <button className="text-button" onClick={() => { setExplorerFocus({ tab: "transactions" }); setView("explorer"); }}>View all →</button></div>{events.length === 0 ? <p className="empty">No events on this chain.</p> : <div className="event-list">{events.map(e => <button className="event" key={`${e.transactionHash}-${e.index}-${e.eventName}`} onClick={() => openTransaction(e.transactionHash)}><span className="event-dot"/><div><strong>{e.eventName}</strong><small>Block {e.blockNumber} · View transaction →</small></div></button>)}</div>}</section>
        </aside>
      </div> : view === "explorer" ? <ChainExplorer history={history} deployment={activeDeployment} data={data} roles={ROLES} focus={explorerFocus} onFocus={setExplorerFocus}/> : symbolGuidePage()}
      <div className="prototype-note"><Icon name="info"/><span>Local research DApp. PRED has no real value. ETH network fees and PRED protocol payments are separate. Reset all replaces the entire local chain and its history.</span></div>
    </main>
    {notice && <div className={`toast ${notice.error ? "error" : ""}`}><span>{notice.text}</span><button onClick={() => setNotice(null)}>×</button></div>}
  </div>;
}
