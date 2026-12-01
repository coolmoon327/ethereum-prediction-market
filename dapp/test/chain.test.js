import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Interface, ZeroAddress, parseEther as U } from "ethers";
import { decodeTransaction, loadChainHistory, summarizeCosts } from "../src/chain.js";

const deployment = JSON.parse(readFileSync(new URL("../src/deployment.json", import.meta.url), "utf8"));
const block = { timestamp: "0x64" };

function receipt(overrides = {}) {
  return {
    status: "0x1",
    gasUsed: "0x186a0",
    effectiveGasPrice: "0x26906fc0",
    transactionIndex: "0x0",
    contractAddress: null,
    logs: [],
    ...overrides
  };
}

function rawTx(overrides = {}) {
  return {
    hash: `0x${"01".repeat(32)}`,
    blockNumber: "0x40",
    from: deployment.accounts[2],
    to: deployment.fpmm,
    input: "0x",
    value: "0x0",
    gas: "0x30000",
    gasPrice: "0x26906fc0",
    nonce: "0x0",
    ...overrides
  };
}

test("decodes the entity, operation, arguments, and exact receipt cost", () => {
  const abi = new Interface(deployment.abis.FPMM);
  const tx = rawTx({ input: abi.encodeFunctionData("buy", [0, U("10"), U("19")]) });
  const decoded = decodeTransaction(tx, receipt(), block, deployment);
  assert.equal(decoded.actor.name, "Trader");
  assert.equal(decoded.step, "Trading");
  assert.equal(decoded.contractName, "FPMM");
  assert.equal(decoded.functionName, "buy");
  assert.equal(decoded.args[0].name, "outcome");
  assert.equal(decoded.args[1].value, U("10"));
  assert.equal(decoded.gasUsed, 100000n);
  assert.equal(decoded.effectiveGasPrice, 647000000n);
  assert.equal(decoded.fee, 64700000000000n);
  assert.equal(decoded.status, "Success");
});

test("labels direct deployments separately from market registration", () => {
  const deploymentTx = rawTx({ from: deployment.accounts[0], to: null, input: deployment.bytecodes.CollateralToken });
  const deployed = decodeTransaction(deploymentTx, receipt({ contractAddress: deployment.collateral }), block, deployment);
  assert.equal(deployed.actor.name, "Creator");
  assert.equal(deployed.step, "Deployment");
  assert.equal(deployed.contractName, "CollateralToken");
  assert.equal(deployed.functionName, "contractCreation");

  const factory = new Interface(deployment.abis.MarketFactory);
  const createTx = rawTx({ from: deployment.accounts[0], to: deployment.factory, input: factory.encodeFunctionData("createMarket", [
    "Question", "Evidence", [1, 2, 3], [4, 5], [6, 7, 8], deployment.accounts.slice(5, 8), 2, 30
  ]) });
  const created = decodeTransaction(createTx, receipt(), block, deployment);
  assert.equal(created.step, "Market registration");
  assert.equal(created.functionName, "createMarket");
  assert.equal(created.displayContract, "Market / Voting / FPMM / CTF");
  assert.equal(created.displayFunction, "create + fund + prepare + register");
  assert.equal(created.protocolOperations.length, 6);
  const summary = summarizeCosts([created], deployment.accounts[0]);
  assert.equal(summary.marketCreationGas, 100000n);
  assert.equal(summary.groups[0].contractName, "Market / Voting / FPMM / CTF");
});

test("classifies Factory deployment as experiment infrastructure, not protocol deployment", () => {
  const factoryTx = rawTx({ from: deployment.accounts[0], to: null, input: deployment.bytecodes.MarketFactory });
  const decoded = decodeTransaction(factoryTx, receipt({ contractAddress: deployment.factory }), block, deployment);
  assert.equal(decoded.contractName, "MarketFactory");
  assert.equal(decoded.step, "Experiment infrastructure");
  assert.ok(decoded.helperNote.includes("experiment infrastructure"));
  const summary = summarizeCosts([decoded], deployment.accounts[0]);
  assert.equal(summary.deploymentGas, 0n);
  assert.equal(summary.experimentGas, 100000n);
  assert.equal(summary.experimentFee, 64700000000000n);
});

test("decodes emitted token events with their entity operation", () => {
  const token = new Interface(deployment.abis.CollateralToken);
  const event = token.encodeEventLog(token.getEvent("Transfer"), [ZeroAddress, deployment.accounts[1], U("1000")]);
  const tx = rawTx({ from: deployment.accounts[0], to: deployment.collateral, input: token.encodeFunctionData("mint", [deployment.accounts[1], U("1000")]) });
  const decoded = decodeTransaction(tx, receipt({ logs: [{ address: deployment.collateral, ...event }] }), block, deployment);
  assert.equal(decoded.step, "Demo setup");
  assert.equal(decoded.logs[0].name, "Transfer");
  assert.equal(decoded.logs[0].args[2].value, U("1000"));
});

test("aggregates per-entity gas and fees by step and function", () => {
  const abi = new Interface(deployment.abis.FPMM);
  const first = decodeTransaction(rawTx({ input: abi.encodeFunctionData("buy", [0, U("10"), U("19")]) }), receipt(), block, deployment);
  const second = decodeTransaction(rawTx({ hash: `0x${"02".repeat(32)}`, input: abi.encodeFunctionData("sell", [0, U("5"), U("10")]) }), receipt(), block, deployment);
  const summary = summarizeCosts([first, second], deployment.accounts[2]);
  assert.equal(summary.count, 2);
  assert.equal(summary.gasUsed, 200000n);
  assert.equal(summary.fee, 129400000000000n);
  assert.deepEqual(summary.groups.map(group => group.functionName), ["buy", "sell"]);
  assert.equal(summarizeCosts([first, second], deployment.accounts[1]).count, 0);
});

test("does not reread blocks when the chain height is unchanged", async () => {
  const previous = {
    key: `${deployment.chainId}:${deployment.collateral}:${deployment.market}`.toLowerCase(),
    latestBlock: 5,
    blocks: [{ number: 5 }],
    transactions: [],
    clientVersion: "test"
  };
  let rpcCalls = 0;
  const provider = {
    getBlockNumber: async () => 5,
    send: async () => { rpcCalls += 1; throw new Error("Unexpected block read"); }
  };
  const result = await loadChainHistory(provider, deployment, previous);
  assert.equal(rpcCalls, 0);
  assert.equal(result.blocks, previous.blocks);
  assert.equal(result.transactions, previous.transactions);
});

test("appends a new block and transaction without duplicating prior history", async () => {
  const abi = new Interface(deployment.abis.FPMM);
  const transaction = rawTx({ blockNumber: "0x1", input: abi.encodeFunctionData("buy", [0, U("10"), U("19")]) });
  const rawBlock = {
    number: "0x1", hash: `0x${"aa".repeat(32)}`, parentHash: `0x${"00".repeat(32)}`,
    timestamp: "0x64", miner: ZeroAddress, gasUsed: "0x186a0", gasLimit: "0x30000",
    baseFeePerGas: "0x1", transactions: [transaction]
  };
  const previous = {
    key: `${deployment.chainId}:${deployment.collateral}:${deployment.market}`.toLowerCase(),
    latestBlock: 0,
    blocks: [{ number: 0 }],
    transactions: [],
    clientVersion: "test"
  };
  const provider = {
    getBlockNumber: async () => 1,
    send: async (method) => {
      if (method === "eth_getBlockByNumber") return rawBlock;
      if (method === "eth_getTransactionReceipt") return receipt();
      throw new Error(`Unexpected RPC method ${method}`);
    }
  };
  const result = await loadChainHistory(provider, deployment, previous);
  assert.equal(result.blocks.length, 2);
  assert.equal(result.blocks[0], previous.blocks[0]);
  assert.equal(result.transactions.length, 1);
  assert.equal(result.transactions[0].functionName, "buy");
});
