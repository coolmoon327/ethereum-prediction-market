import { expect } from "chai";
import hre from "hardhat";
import solc from "solc";
import { time } from "@nomicfoundation/hardhat-network-helpers";
const { ethers } = hre;

const U = ethers.parseEther;
const YES = 0, NO = 1, INVALID = 2;

async function fixture(feeBps = 0, votingBudget = U("3")) {
  const [creator, lp, trader, reporter, challenger, voter1, voter2, voter3, outsider] = await ethers.getSigners();
  const Collateral = await ethers.getContractFactory("CollateralToken");
  const collateral = await Collateral.deploy();
  const CTF = await ethers.getContractFactory("ConditionalTokens");
  const ctf = await CTF.deploy(collateral);
  const Factory = await ethers.getContractFactory("MarketFactory");
  const factory = await Factory.deploy(collateral, ctf);
  const now = await time.latest();
  const times = [now + 100, now + 200, now + 1000];
  const windows = [100, 100];
  const economics = [U("10"), U("2"), votingBudget];
  for (const account of [creator, lp, trader, reporter, challenger]) {
    await collateral.mint(account, U("1000"));
    await collateral.connect(account).approve(factory, ethers.MaxUint256);
    await collateral.connect(account).approve(ctf, ethers.MaxUint256);
  }
  const tx = await factory.createMarket(
    "Will it rain at Station A tomorrow?", "Station A daily rainfall >= 1 mm; ipfs://observation-rules",
    times, windows, economics, [voter1, voter2, voter3], 2, feeBps
  );
  const receipt = await tx.wait();
  const event = receipt.logs.find(log => log.fragment?.name === "MarketCreated");
  const market = await ethers.getContractAt("Market", event.args.market);
  const fpmm = await ethers.getContractAt("FPMM", event.args.fpmm);
  const voting = await ethers.getContractAt("Voting", event.args.voting);
  const conditionId = event.args.conditionId;
  await collateral.connect(lp).approve(fpmm, ethers.MaxUint256);
  await collateral.connect(trader).approve(fpmm, ethers.MaxUint256);
  await collateral.connect(reporter).approve(market, ethers.MaxUint256);
  await collateral.connect(challenger).approve(market, ethers.MaxUint256);
  await ctf.connect(trader).setApprovalForAll(fpmm, true);
  await fpmm.connect(lp).addFunding(U("100"));
  return { creator, lp, trader, reporter, challenger, voter1, voter2, voter3, outsider, collateral, ctf, factory, market, fpmm, voting, conditionId, times };
}

async function buyRainShares(ctx) {
  await ctx.fpmm.connect(ctx.trader).buy(YES, U("10"), U("19"));
}

describe("prediction market lifecycle", () => {
  it("matches the 100/100 FPMM rainfall example and preserves collateral", async () => {
    const ctx = await fixture();
    await buyRainShares(ctx);
    const position = await ctx.ctf.positionId(ctx.conditionId, YES);
    expect(await ctx.ctf.balanceOf(position, ctx.trader)).to.be.closeTo(U("19.09090909"), U("0.0000001"));
    expect(await ctx.fpmm.reserve(YES)).to.be.closeTo(U("90.9090909"), U("0.0000001"));
    expect(await ctx.fpmm.reserve(NO)).to.equal(U("110"));
    expect(await ctx.fpmm.yesPrice()).to.be.closeTo(U("0.5475"), U("0.0001"));
    const total = U("110");
    expect(await ctx.collateral.balanceOf(ctx.ctf) + await ctx.collateral.balanceOf(ctx.fpmm)).to.equal(total);
  });

  it("sells shares with the slippage bound and blocks late trades", async () => {
    const ctx = await fixture();
    await buyRainShares(ctx);
    await expect(ctx.fpmm.connect(ctx.trader).sell(YES, U("5"), U("7"))).to.be.revertedWith("slippage");
    await ctx.fpmm.connect(ctx.trader).sell(YES, U("5"), U("10"));
    await time.increaseTo(ctx.times[0] + 1);
    await expect(ctx.fpmm.connect(ctx.trader).buy(YES, U("1"), 0)).to.be.revertedWith("trading closed");
    await expect(ctx.fpmm.connect(ctx.lp).removeFunding(U("1"))).not.to.be.reverted;
  });

  it("resolves an unchallenged report and redeems winning shares", async () => {
    const ctx = await fixture();
    await buyRainShares(ctx);
    await time.increaseTo(ctx.times[1]);
    await ctx.market.connect(ctx.reporter).propose(YES, "ipfs://station-a-rainfall");
    await time.increase(101);
    await ctx.market.finalize();
    expect(await ctx.market.finalOutcome()).to.equal(YES);
    await ctx.market.connect(ctx.reporter).claimCredit();
    expect(await ctx.collateral.balanceOf(ctx.reporter)).to.equal(U("1002"));
    const position = await ctx.ctf.positionId(ctx.conditionId, YES);
    const shares = await ctx.ctf.balanceOf(position, ctx.trader);
    await ctx.ctf.connect(ctx.trader).redeemPositions(ctx.conditionId, [shares, 0]);
    expect(await ctx.collateral.balanceOf(ctx.trader)).to.be.closeTo(U("1009.09090909"), U("0.0000001"));
  });

  it("pays the winning challenger and two deciding voters", async () => {
    const ctx = await fixture();
    await time.increaseTo(ctx.times[1]);
    await ctx.market.connect(ctx.reporter).propose(YES, "ipfs://incorrect-report");
    await ctx.market.connect(ctx.challenger).challenge(NO, "ipfs://station-a-no-rain");
    await ctx.voting.connect(ctx.voter1).castVote(NO);
    await expect(ctx.voting.connect(ctx.voter1).castVote(NO)).to.be.revertedWith("not eligible");
    await ctx.voting.connect(ctx.voter3).castVote(YES);
    await ctx.voting.connect(ctx.voter2).castVote(NO);
    expect(await ctx.market.finalOutcome()).to.equal(NO);
    expect(await ctx.market.credit(ctx.challenger)).to.equal(U("22"));
    expect(await ctx.market.credit(ctx.voter1)).to.equal(U("1.5"));
    expect(await ctx.market.credit(ctx.voter2)).to.equal(U("1.5"));
    expect(await ctx.market.credit(ctx.voter3)).to.equal(0);
    await expect(ctx.market.connect(ctx.outsider).onDecision(NO, [])).to.be.revertedWith("only voting");
  });

  it("refunds bonds and rewards after voting timeout", async () => {
    const ctx = await fixture();
    await time.increaseTo(ctx.times[1]);
    await ctx.market.connect(ctx.reporter).propose(YES, "ipfs://report");
    await ctx.market.connect(ctx.challenger).challenge(NO, "ipfs://counter-evidence");
    await time.increase(101);
    await ctx.market.finalize();
    expect(await ctx.market.finalOutcome()).to.equal(INVALID);
    expect(await ctx.market.credit(ctx.reporter)).to.equal(U("10"));
    expect(await ctx.market.credit(ctx.challenger)).to.equal(U("10"));
    expect(await ctx.market.credit(ctx.creator)).to.equal(U("5"));
  });

  it("rejects early reports, unauthorized votes and double finalization", async () => {
    const ctx = await fixture();
    await expect(ctx.market.connect(ctx.reporter).propose(YES, "ipfs://early")).to.be.revertedWith("reporting closed");
    await time.increaseTo(ctx.times[1]);
    await ctx.market.connect(ctx.reporter).propose(YES, "ipfs://report");
    await expect(ctx.voting.connect(ctx.outsider).castVote(YES)).to.be.revertedWith("not eligible");
    await time.increase(101);
    await ctx.market.finalize();
    await expect(ctx.market.finalize()).to.be.revertedWith("wrong state");
  });
});

describe("correctness regressions", () => {
  it("adds credits for overlapping creator/reporter roles", async () => {
    const c = await fixture();
    await c.collateral.approve(c.market, U("10"));
    await time.increaseTo(c.times[1]);
    await c.market.propose(YES, "creator is reporter");
    await time.setNextBlockTimestamp((await c.market.report()).deadline);
    await c.market.finalize();
    expect(await c.market.credit(c.creator)).to.equal(U("15"));
    await c.market.claimCredit();
    expect(await c.collateral.balanceOf(c.creator)).to.equal(U("1000"));
  });

  it("returns an indivisible voting-budget remainder to creator", async () => {
    const c = await fixture(0, 3n);
    await time.increaseTo(c.times[1]);
    await c.market.connect(c.reporter).propose(YES, "report");
    await c.market.connect(c.challenger).challenge(NO, "challenge");
    await c.voting.connect(c.voter1).castVote(INVALID);
    await c.voting.connect(c.voter2).castVote(INVALID);
    expect(await c.market.credit(c.voter1)).to.equal(1n);
    expect(await c.market.credit(c.voter2)).to.equal(1n);
    expect(await c.market.credit(c.creator)).to.equal(U("2") + 1n);
  });

  it("rejects direct payout forgery without changing CTF state", async () => {
    const c = await fixture();
    await expect(c.ctf.connect(c.outsider).reportPayouts(c.conditionId, [1, 0])).to.be.revertedWith("only oracle");
    expect((await c.ctf.conditions(c.conditionId)).denominator).to.equal(0);
  });

  it("rejects challenge exactly at d without moving a bond", async () => {
    const c = await fixture();
    await time.increaseTo(c.times[1]);
    await c.market.connect(c.reporter).propose(YES, "report");
    const before = await c.collateral.balanceOf(c.challenger);
    await time.setNextBlockTimestamp((await c.market.report()).deadline);
    await expect(c.market.connect(c.challenger).challenge(NO, "late")).to.be.revertedWith("invalid challenge");
    expect(await c.collateral.balanceOf(c.challenger)).to.equal(before);
    await c.market.finalize();
    expect(await c.market.finalOutcome()).to.equal(YES);
  });

  for (const outcome of [YES, NO, INVALID]) {
    it(`settles two votes for ${outcome} without counting an uncast YES`, async () => {
      const c = await fixture();
      await time.increaseTo(c.times[1]);
      await c.market.connect(c.reporter).propose(YES, "report");
      await c.market.connect(c.challenger).challenge(NO, "challenge");
      await c.voting.connect(c.voter1).castVote(outcome);
      await c.voting.connect(c.voter2).castVote(outcome);
      expect(await c.market.finalOutcome()).to.equal(outcome);
      expect(await c.market.credit(c.voter3)).to.equal(0);
      expect(await c.market.credit(c.voter1)).to.equal(U("1.5"));
      expect(await c.market.credit(c.voter2)).to.equal(U("1.5"));
      const winner = outcome === YES ? c.reporter : c.challenger;
      expect(await c.market.credit(winner)).to.equal(U(outcome === INVALID ? "10" : "22"));
      if (outcome === INVALID) {
        expect(await c.market.credit(c.reporter)).to.equal(U("10"));
        expect(await c.market.credit(c.creator)).to.equal(U("2"));
      }
    });
  }

  for (const side of [YES, NO]) for (const fee of [0, 30]) {
    it(`preserves product, exact net sell return and slippage (side=${side}, fee=${fee})`, async () => {
      const c = await fixture(fee);
      let y = await c.fpmm.reserve(YES), n = await c.fpmm.reserve(NO);
      await expect(c.fpmm.connect(c.trader).buy(side, U("10"), U("21"))).to.be.revertedWith("slippage");
      expect(await c.fpmm.reserve(YES)).to.equal(y);
      await c.fpmm.connect(c.trader).buy(side, U("10"), 0);
      expect((await c.fpmm.reserve(YES)) * (await c.fpmm.reserve(NO))).to.be.gte(y * n);
      y = await c.fpmm.reserve(YES); n = await c.fpmm.reserve(NO);
      const before = await c.collateral.balanceOf(c.trader);
      const id = await c.ctf.positionId(c.conditionId, side), held = await c.ctf.balanceOf(id, c.trader);
      const gross = (U("5") * 10000n - 1n) / BigInt(10000 - fee) + 1n;
      const target = side === YES ? y : n, opposite = side === YES ? n : y;
      const needed = gross + (y * n - 1n) / (opposite - gross) + 1n - target;
      await expect(c.fpmm.connect(c.trader).sell(side, U("5"), 1)).to.be.revertedWith("slippage");
      await c.fpmm.connect(c.trader).sell(side, U("5"), U("11"));
      expect(await c.collateral.balanceOf(c.trader)).to.equal(before + U("5"));
      expect(await c.ctf.balanceOf(id, c.trader)).to.equal(held - needed);
      expect((await c.fpmm.reserve(YES)) * (await c.fpmm.reserve(NO))).to.be.gte(y * n);
    });
  }

  for (const skew of [false, true]) {
    it(`gives a second LP proportional inventory and fair shares (skew=${skew})`, async () => {
      const c = await fixture();
      if (skew) await buyRainShares(c);
      const y = await c.fpmm.reserve(YES), n = await c.fpmm.reserve(NO);
      const largest = y > n ? y : n;
      await c.collateral.connect(c.creator).approve(c.fpmm, U("100"));
      await c.fpmm.connect(c.creator).addFunding(U("100"));
      const minted = U("100") * U("100") / largest;
      expect(await c.fpmm.lpBalance(c.creator)).to.equal(minted);
      expect(await c.fpmm.reserve(YES)).to.equal(y + U("100") * y / largest);
      expect(await c.fpmm.reserve(NO)).to.equal(n + U("100") * n / largest);
      if (!skew) expect(minted).to.equal(U("100"));
      // New LP may exit with at most a few base units of rounding, not a diluted deposit.
      await c.fpmm.connect(c.creator).removeFunding(minted);
      for (const side of [YES, NO]) {
        expect(await c.ctf.balanceOf(await c.ctf.positionId(c.conditionId, side), c.creator)).to.be.closeTo(U("100"), 2n);
      }
    });
  }

  it("pays old fees only to old LPs; preserves fees after exit", async () => {
    const c = await fixture(100); // 1%: exact amounts for this accounting check
    await c.fpmm.connect(c.trader).buy(YES, U("10"), 0);
    await c.collateral.connect(c.creator).approve(c.fpmm, U("100"));
    await c.fpmm.connect(c.creator).addFunding(U("100"));
    await expect(c.fpmm.connect(c.creator).claimFees()).to.be.revertedWith("no fees");
    const before = await c.collateral.balanceOf(c.lp);
    await c.fpmm.connect(c.lp).removeFunding(U("100"));
    await c.fpmm.connect(c.lp).claimFees();
    expect(await c.collateral.balanceOf(c.lp)).to.equal(before + U("0.1"));
    await expect(c.fpmm.connect(c.lp).claimFees()).to.be.revertedWith("no fees");
    await c.fpmm.connect(c.trader).buy(NO, U("10"), 0);
    await c.fpmm.connect(c.creator).removeFunding(await c.fpmm.lpBalance(c.creator));
    const second = await c.collateral.balanceOf(c.creator);
    await c.fpmm.connect(c.creator).claimFees();
    expect(await c.collateral.balanceOf(c.creator)).to.be.closeTo(second + U("0.1"), 1n);
    expect(await c.collateral.balanceOf(c.fpmm)).to.be.lte(1n);
  });

  it("rejects same-address challenges and records pool links", async () => {
    const c = await fixture();
    expect(await c.market.fpmm()).to.equal(await c.fpmm.getAddress());
    await time.increaseTo(c.times[1]);
    await c.market.connect(c.reporter).propose(YES, "report");
    await expect(c.market.connect(c.reporter).challenge(NO, "counter")).to.be.revertedWith("self challenge");
  });

  it("shares new fees between LPs without changing inventory on claim", async () => {
    const c = await fixture(100);
    await c.collateral.connect(c.creator).approve(c.fpmm, U("100"));
    await c.fpmm.connect(c.creator).addFunding(U("100"));
    await c.fpmm.connect(c.trader).buy(YES, U("10"), 0);
    await c.fpmm.connect(c.trader).sell(YES, U("5"), U("11"));
    const fees = await c.collateral.balanceOf(c.fpmm);
    const y = await c.fpmm.reserve(YES), n = await c.fpmm.reserve(NO);
    for (const provider of [c.lp, c.creator]) {
      const before = await c.collateral.balanceOf(provider);
      await c.fpmm.connect(provider).claimFees();
      expect(await c.collateral.balanceOf(provider)).to.be.closeTo(before + fees / 2n, 1n);
    }
    expect(await c.fpmm.reserve(YES)).to.equal(y);
    expect(await c.fpmm.reserve(NO)).to.equal(n);
    expect(await c.collateral.balanceOf(c.fpmm)).to.be.lte(2n);
  });

  it("rejects trades without LP liquidity and permits fresh funding", async () => {
    const c = await fixture();
    await c.fpmm.connect(c.lp).removeFunding(U("100"));
    await expect(c.fpmm.connect(c.trader).buy(YES, U("1"), 0)).to.be.revertedWith("no liquidity");
    await expect(c.fpmm.connect(c.trader).sell(NO, U("1"), U("10"))).to.be.revertedWith("insufficient reserve");
    await c.fpmm.connect(c.lp).addFunding(U("10"));
    expect(await c.fpmm.totalLpSupply()).to.equal(U("10"));
  });

  for (const field of ["time", "bond", "reward", "budget", "challengeWindow", "votingWindow", "question", "evidence", "voters"]) {
    it(`rejects invalid creation ${field} atomically`, async () => {
      const c = await fixture(), now = await time.latest();
      const times = [now + 100, now + 200, now + 1000], windows = [100, 100], economics = [U("10"), U("2"), U("3")];
      if (field === "time") times[0] = now;
      if (field === "challengeWindow") windows[0] = 0;
      if (field === "votingWindow") windows[1] = 0;
      for (const [i, name] of ["bond", "reward", "budget"].entries()) if (field === name) economics[i] = 0;
      const before = await c.collateral.balanceOf(c.creator);
      await expect(c.factory.createMarket(field === "question" ? "" : "question", field === "evidence" ? "" : "rules", times, windows, economics,
        [c.voter1, field === "voters" ? c.voter1 : c.voter2, c.voter3], 2, 0)).to.be.reverted;
      expect(await c.factory.marketCount()).to.equal(1);
      expect(await c.collateral.balanceOf(c.creator)).to.equal(before);
    });
  }

  it("closes all direct pool entry points exactly at Tc but permits exit", async () => {
    const c = await fixture();
    await time.setNextBlockTimestamp(c.times[0]);
    await expect(c.fpmm.connect(c.trader).buy(YES, 1, 0)).to.be.revertedWith("trading closed");
    await expect(c.fpmm.connect(c.trader).sell(YES, 1, U("1"))).to.be.revertedWith("trading closed");
    await expect(c.fpmm.connect(c.lp).addFunding(1)).to.be.revertedWith("trading closed");
    await c.fpmm.connect(c.lp).removeFunding(U("100"));
  });

  it("finalizes no-report INVALID and redeems both sides once", async () => {
    const c = await fixture();
    await c.ctf.connect(c.trader).splitPosition(c.conditionId, U("10"));
    await time.setNextBlockTimestamp(c.times[2]);
    await c.market.connect(c.outsider).finalize();
    expect(await c.market.credit(c.creator)).to.equal(U("5"));
    await c.market.claimCredit();
    await expect(c.market.claimCredit()).to.be.revertedWith("nothing to claim");
    const before = await c.collateral.balanceOf(c.trader);
    await c.ctf.connect(c.trader).redeemPositions(c.conditionId, [U("10"), U("10")]);
    expect(await c.collateral.balanceOf(c.trader)).to.equal(before + U("10"));
    await expect(c.ctf.connect(c.trader).redeemPositions(c.conditionId, [1, 0])).to.be.revertedWith("position balance");
  });

  it("keeps full challenge/vote windows for a report just before Tp", async () => {
    const c = await fixture();
    await time.setNextBlockTimestamp(c.times[2] - 1);
    await c.market.connect(c.reporter).propose(NO, "late report");
    const report = await c.market.report();
    await expect(c.market.finalize()).to.be.revertedWith("challenge active");
    await time.setNextBlockTimestamp(Number(report.deadline) - 1);
    await c.market.connect(c.challenger).challenge(YES, "late challenge");
    await expect(c.market.finalize()).to.be.revertedWith("voting active");
    await time.setNextBlockTimestamp(await c.market.votingDeadline());
    await expect(c.voting.connect(c.voter1).castVote(YES)).to.be.revertedWith("voting closed");
    await c.market.finalize();
    expect(await c.market.finalOutcome()).to.equal(INVALID);
  });
});

// 安全分析中的局部加固：合法部署不变，无效零地址配置提前失败。
describe("deployment input hardening", () => {
  async function setup() {
    const [creator, other] = await ethers.getSigners();
    const collateral = await (await ethers.getContractFactory("CollateralToken")).deploy();
    const ctf = await (await ethers.getContractFactory("ConditionalTokens")).deploy(collateral);
    const Market = await ethers.getContractFactory("Market");
    const now = await time.latest();
    const args = [creator.address, collateral, ctf, "Question", "Evidence", [now+100,now+200,now+1000], [100,100], [U("10"),U("2"),U("3")]];
    return { creator, other, Market, args };
  }
  it("rejects a zero creator", async () => {
    const { Market, args } = await setup();
    args[0] = ethers.ZeroAddress;
    await expect(Market.deploy(...args)).to.be.revertedWithCustomError(Market, "ZeroAddress");
  });
  it("rejects zero linked contracts without consuming registration", async () => {
    const { creator, other, Market, args } = await setup();
    const market = await Market.deploy(...args);
    const id = ethers.id("test-condition");
    await expect(market.register(id, ethers.ZeroAddress, other.address)).to.be.revertedWithCustomError(market, "ZeroAddress");
    await expect(market.register(id, other.address, ethers.ZeroAddress)).to.be.revertedWithCustomError(market, "ZeroAddress");
    expect(await market.conditionId()).to.equal(ethers.ZeroHash);
    await expect(market.register(id, creator.address, other.address)).to.emit(market, "MarketRegistered");
  });
});

describe("collateral approval hardening", () => {
  it("rejects a collateral token that returns false from approve", async () => {
    const input = { language: "Solidity", sources: { "RejectApproval.sol": { content: "pragma solidity ^0.8.0; contract RejectApproval { function approve(address,uint256) external pure returns(bool) { return false; } }" } }, settings: { outputSelection: { "*": { "*": ["abi", "evm.bytecode"] } } } };
    const compiled = JSON.parse(solc.compile(JSON.stringify(input))).contracts["RejectApproval.sol"].RejectApproval;
    const [deployer] = await ethers.getSigners();
    const token = await new ethers.ContractFactory(compiled.abi, compiled.evm.bytecode.object, deployer).deploy();
    const ctf = await (await ethers.getContractFactory("ConditionalTokens")).deploy(token);
    const FPMM = await ethers.getContractFactory("FPMM");
    await expect(FPMM.deploy(token, ctf, ethers.id("approval-test"), (await time.latest())+100, 30)).to.be.revertedWithCustomError(FPMM, "CollateralApprovalFailed");
  });
});
