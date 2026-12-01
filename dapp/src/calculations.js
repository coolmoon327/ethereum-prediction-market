import { parseEther } from "ethers";

export const FEE_DENOMINATOR = 10000n;
export const PRICE_SCALE = 10n ** 18n;

export const ceilDiv = (value, divisor) => value === 0n ? 0n : (value - 1n) / divisor + 1n;

export function parsePositiveEther(value) {
  try {
    const parsed = parseEther(value || "");
    return parsed > 0n ? parsed : null;
  } catch {
    return null;
  }
}

function reservesFor(outcome, data) {
  return {
    target: outcome === 0 ? data.yes : data.no,
    opposite: outcome === 0 ? data.no : data.yes
  };
}

function withPoolChanges(quote, outcome) {
  const yesAfter = outcome === 0 ? quote.targetAfter : quote.oppositeAfter;
  const noAfter = outcome === 0 ? quote.oppositeAfter : quote.targetAfter;
  return {
    ...quote,
    yesAfter,
    noAfter,
    kAfter: yesAfter * noAfter,
    yesPriceAfter: yesAfter + noAfter > 0n ? noAfter * PRICE_SCALE / (yesAfter + noAfter) : null
  };
}

export function getBuyQuote(value, outcome, data) {
  const amount = parsePositiveEther(value);
  if (amount === null || data.yes === undefined || data.no === undefined || data.feeBps === undefined) return null;
  const { target, opposite } = reservesFor(outcome, data);
  const fee = amount * BigInt(data.feeBps) / FEE_DENOMINATOR;
  const net = amount - fee;
  if (net <= 0n || target <= 0n || opposite <= 0n || data.totalLpSupply <= 0n) return null;
  const k = target * opposite;
  const oppositeAfter = opposite + net;
  const targetAfter = ceilDiv(k, oppositeAfter);
  const shares = net + target - targetAfter;
  const selectedBalance = outcome === 0 ? data.yesShares : data.noShares;
  return withPoolChanges({
    amount,
    fee,
    net,
    target,
    opposite,
    k,
    targetAfter,
    oppositeAfter,
    shares,
    sufficientCollateral: data.balance === undefined ? null : data.balance >= amount,
    positionAfter: selectedBalance === undefined ? null : selectedBalance + shares,
    averagePrice: shares > 0n ? amount * PRICE_SCALE / shares : null
  }, outcome);
}

export function getSellQuote(value, outcome, data) {
  const returnAmount = parsePositiveEther(value);
  if (returnAmount === null || data.yes === undefined || data.no === undefined || data.feeBps === undefined) return null;
  const { target, opposite } = reservesFor(outcome, data);
  const denominator = FEE_DENOMINATOR - BigInt(data.feeBps);
  if (denominator <= 0n || target <= 0n || opposite <= 0n || data.totalLpSupply <= 0n) return null;
  const gross = ceilDiv(returnAmount * FEE_DENOMINATOR, denominator);
  if (gross >= opposite) return null;
  const k = target * opposite;
  const oppositeAfter = opposite - gross;
  const targetAfter = ceilDiv(k, oppositeAfter);
  const shares = gross + targetAfter - target;
  const selectedBalance = outcome === 0 ? data.yesShares : data.noShares;
  return withPoolChanges({
    returnAmount,
    gross,
    fee: gross - returnAmount,
    target,
    opposite,
    k,
    targetAfter,
    oppositeAfter,
    shares,
    burned: gross,
    retained: shares - gross,
    selectedBalance,
    sufficientShares: selectedBalance === undefined ? null : selectedBalance >= shares,
    balanceAfter: selectedBalance === undefined ? null : selectedBalance - shares,
    averageReturn: shares > 0n ? returnAmount * PRICE_SCALE / shares : null
  }, outcome);
}

export function getAddFundingQuote(value, data) {
  const amount = parsePositiveEther(value);
  if (amount === null || data.yes === undefined || data.no === undefined || data.totalLpSupply === undefined) return null;
  const initial = data.totalLpSupply === 0n;
  const largest = data.yes > data.no ? data.yes : data.no;
  if (!initial && largest === 0n) return null;
  const lpMinted = initial ? amount : amount * data.totalLpSupply / largest;
  if (lpMinted === 0n) return null;
  const yesKept = initial ? amount : amount * data.yes / largest;
  const noKept = initial ? amount : amount * data.no / largest;
  const yesAfter = data.yes + yesKept;
  const noAfter = data.no + noKept;
  const totalLpAfter = data.totalLpSupply + lpMinted;
  const accountLpAfter = (data.lpBalance ?? 0n) + lpMinted;
  return {
    amount,
    initial,
    largest,
    lpMinted,
    yesKept,
    noKept,
    yesReturned: amount - yesKept,
    noReturned: amount - noKept,
    yesAfter,
    noAfter,
    totalLpAfter,
    accountLpAfter,
    depositShareBps: lpMinted * FEE_DENOMINATOR / totalLpAfter,
    accountShareBps: accountLpAfter * FEE_DENOMINATOR / totalLpAfter,
    kBefore: data.yes * data.no,
    kAfter: yesAfter * noAfter,
    yesPriceAfter: yesAfter + noAfter > 0n ? noAfter * PRICE_SCALE / (yesAfter + noAfter) : null
  };
}

export function getRemoveFundingQuote(value, data) {
  const lpShares = parsePositiveEther(value);
  if (lpShares === null || data.yes === undefined || data.no === undefined || data.totalLpSupply === undefined || data.totalLpSupply === 0n || lpShares > data.totalLpSupply) return null;
  const yesOut = data.yes * lpShares / data.totalLpSupply;
  const noOut = data.no * lpShares / data.totalLpSupply;
  const yesAfter = data.yes - yesOut;
  const noAfter = data.no - noOut;
  return {
    lpShares,
    yesOut,
    noOut,
    yesAfter,
    noAfter,
    totalLpAfter: data.totalLpSupply - lpShares,
    kBefore: data.yes * data.no,
    kAfter: yesAfter * noAfter,
    mergeable: yesOut < noOut ? yesOut : noOut,
    payoutYes: yesOut,
    payoutNo: noOut,
    payoutInvalid: yesOut / 2n + noOut / 2n,
    exceedsBalance: data.lpBalance !== undefined && lpShares > data.lpBalance
  };
}

export function getRedemptionPayout(yesShares, noShares, outcome) {
  if (yesShares === undefined || noShares === undefined) return null;
  if (outcome === 0) return yesShares;
  if (outcome === 1) return noShares;
  if (outcome === 2) return yesShares / 2n + noShares / 2n;
  return null;
}
