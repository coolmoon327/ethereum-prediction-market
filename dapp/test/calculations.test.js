import test from "node:test";
import assert from "node:assert/strict";
import { parseEther as U } from "ethers";
import { getAddFundingQuote, getBuyQuote, getRedemptionPayout, getRemoveFundingQuote, getSellQuote } from "../src/calculations.js";

const base = {
  yes: U("100"),
  no: U("100"),
  feeBps: 30,
  totalLpSupply: U("100"),
  lpBalance: 0n,
  balance: U("1000"),
  yesShares: 0n,
  noShares: 0n
};

test("buy preview matches the contract rainfall example", () => {
  const quote = getBuyQuote("10", 0, base);
  assert.equal(quote.fee, U("0.03"));
  assert.equal(quote.net, U("9.97"));
  assert.equal(quote.targetAfter, U("90.933891061198508685"));
  assert.equal(quote.oppositeAfter, U("109.97"));
  assert.equal(quote.shares, U("19.036108938801491315"));
  assert.equal(quote.positionAfter, quote.shares);
  assert.ok(quote.kAfter >= quote.k);
});

test("sell preview separates burned pairs, retained shares, net return, and fee", () => {
  const buy = getBuyQuote("10", 0, base);
  const data = { ...base, yes: buy.yesAfter, no: buy.noAfter, yesShares: buy.shares };
  const quote = getSellQuote("5", 0, data);
  assert.equal(quote.gross, U("5.015045135406218656"));
  assert.equal(quote.returnAmount, U("5"));
  assert.equal(quote.fee, U("0.015045135406218656"));
  assert.equal(quote.shares, U("9.360124113319870522"));
  assert.equal(quote.burned, quote.gross);
  assert.equal(quote.retained, quote.shares - quote.gross);
  assert.equal(quote.balanceAfter, U("9.675984825481620793"));
  assert.equal(quote.sufficientShares, true);
  assert.ok(quote.kAfter >= quote.k);
});

test("sell preview detects insufficient user shares and pool reserves", () => {
  const insufficient = getSellQuote("5", 0, base);
  assert.equal(insufficient.sufficientShares, false);
  assert.equal(getSellQuote("200", 0, base), null);
});

test("subsequent funding preserves the skewed ratio and returns excess", () => {
  const data = { ...base, yes: U("50"), no: U("100") };
  const quote = getAddFundingQuote("10", data);
  assert.equal(quote.lpMinted, U("10"));
  assert.equal(quote.yesKept, U("5"));
  assert.equal(quote.noKept, U("10"));
  assert.equal(quote.yesReturned, U("5"));
  assert.equal(quote.noReturned, 0n);
  assert.equal(quote.yesAfter, U("55"));
  assert.equal(quote.noAfter, U("110"));
  assert.equal(quote.accountLpAfter, U("10"));
  assert.equal(quote.accountShareBps, 909n);
});

test("initial funding mints equal collateral and LP shares", () => {
  const quote = getAddFundingQuote("100", { ...base, yes: 0n, no: 0n, totalLpSupply: 0n });
  assert.equal(quote.initial, true);
  assert.equal(quote.lpMinted, U("100"));
  assert.equal(quote.yesKept, U("100"));
  assert.equal(quote.noKept, U("100"));
  assert.equal(quote.accountShareBps, 10000n);
});

test("removal returns proportional inventory and computes all payout scenarios", () => {
  const data = { ...base, yes: U("50"), no: U("100"), lpBalance: U("100") };
  const quote = getRemoveFundingQuote("10", data);
  assert.equal(quote.yesOut, U("5"));
  assert.equal(quote.noOut, U("10"));
  assert.equal(quote.yesAfter, U("45"));
  assert.equal(quote.noAfter, U("90"));
  assert.equal(quote.mergeable, U("5"));
  assert.equal(quote.payoutYes, U("5"));
  assert.equal(quote.payoutNo, U("10"));
  assert.equal(quote.payoutInvalid, U("7.5"));
  assert.equal(quote.exceedsBalance, false);
  assert.equal(getRemoveFundingQuote("11", { ...data, lpBalance: U("10") }).exceedsBalance, true);
});

test("redemption follows YES, NO, and per-side INVALID integer payouts", () => {
  assert.equal(getRedemptionPayout(5n, 3n, 0), 5n);
  assert.equal(getRedemptionPayout(5n, 3n, 1), 3n);
  assert.equal(getRedemptionPayout(5n, 3n, 2), 3n);
});

test("empty, zero, negative, and malformed amounts have no preview", () => {
  for (const value of ["", "0", "-1", "not-a-number"]) {
    assert.equal(getBuyQuote(value, 0, base), null);
    assert.equal(getSellQuote(value, 0, base), null);
    assert.equal(getAddFundingQuote(value, base), null);
    assert.equal(getRemoveFundingQuote(value, base), null);
  }
});
