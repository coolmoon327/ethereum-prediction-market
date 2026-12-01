import { AbiCoder, Interface } from "ethers";

const CONTRACT_TARGETS = {
  collateral: "CollateralToken",
  ctf: "ConditionalTokens",
  factory: "MarketFactory",
  market: "Market",
  voting: "Voting",
  fpmm: "FPMM"
};

const STEPS = {
  "CollateralToken.mint": "Demo setup",
  "CollateralToken.approve": "Authorization",
  "CollateralToken.transfer": "Collateral transfer",
  "CollateralToken.transferFrom": "Collateral transfer",
  "ConditionalTokens.setApprovalForAll": "Authorization",
  "ConditionalTokens.splitPosition": "Position management",
  "ConditionalTokens.mergePositions": "Position management",
  "ConditionalTokens.redeemPositions": "Redemption",
  "MarketFactory.createMarket": "Market registration",
  "FPMM.addFunding": "Liquidity provision",
  "FPMM.removeFunding": "Liquidity withdrawal",
  "FPMM.claimFees": "LP fee claim",
  "FPMM.buy": "Trading",
  "FPMM.sell": "Trading",
  "Market.propose": "Outcome reporting",
  "Market.challenge": "Dispute",
  "Market.finalize": "Finalization",
  "Market.claimCredit": "Reward / bond claim",
  "Voting.castVote": "Committee voting"
};

function directory(deployment) {
  const contracts = {};
  for (const [key, name] of Object.entries(CONTRACT_TARGETS)) {
    const address = deployment[key];
    if (address && deployment.abis[name]) contracts[address.toLowerCase()] = { name, address, interface: new Interface(deployment.abis[name]) };
  }
  return contracts;
}

function roles(deployment) {
  const names = ["Creator", "Liquidity provider", "Trader", "Reporter", "Challenger", "Voter 1", "Voter 2", "Voter 3", "Observer"];
  return Object.fromEntries(deployment.accounts.map((address, index) => [address.toLowerCase(), { name: names[index] || `Account ${index}`, index }]));
}

function namedArgs(fragment, values) {
  return fragment.inputs.map((input, index) => ({ name: input.name || `arg${index}`, type: input.type, value: values[index] }));
}

function decodeLogs(logs, contracts) {
  return logs.map((log, logIndex) => {
    const contract = contracts[log.address?.toLowerCase()];
    if (!contract) return { logIndex, address: log.address, contractName: "Unknown contract", name: "Unparsed log", args: [], raw: log };
    try {
      const parsed = contract.interface.parseLog(log);
      return { logIndex, address: log.address, contractName: contract.name, name: parsed.name, signature: parsed.signature, args: namedArgs(parsed.fragment, parsed.args), raw: log };
    } catch {
      return { logIndex, address: log.address, contractName: contract.name, name: "Unparsed log", args: [], raw: log };
    }
  });
}

export function decodeTransaction(rawTx, receipt, block, deployment) {
  const contracts = directory(deployment);
  const actors = roles(deployment);
  const target = rawTx.to ? contracts[rawTx.to.toLowerCase()] : null;
  const created = receipt.contractAddress ? contracts[receipt.contractAddress.toLowerCase()] : null;
  let contractName = target?.name || created?.name || "Unknown contract";
  let functionName = rawTx.to ? "unparsedCall" : "contractCreation";
  let args = [];
  if (target) {
    try {
      const parsed = target.interface.parseTransaction({ data: rawTx.input, value: rawTx.value });
      functionName = parsed.name;
      args = namedArgs(parsed.fragment, parsed.args);
    } catch { /* Raw calldata remains available in the detail view. */ }
  } else if (created) {
    const bytecode = deployment.bytecodes[created.name];
    if (bytecode && rawTx.input.toLowerCase().startsWith(bytecode.toLowerCase())) {
      try {
        const encodedArgs = `0x${rawTx.input.slice(bytecode.length)}`;
        const values = AbiCoder.defaultAbiCoder().decode(created.interface.deploy.inputs, encodedArgs);
        args = namedArgs(created.interface.deploy, values);
      } catch { /* Keep the deployment label even if constructor arguments cannot be decoded. */ }
    }
  }
  const gasUsed = BigInt(receipt.gasUsed);
  const effectiveGasPrice = BigInt(receipt.effectiveGasPrice ?? rawTx.gasPrice ?? 0);
  const fee = gasUsed * effectiveGasPrice;
  const actor = actors[rawTx.from.toLowerCase()] || { name: "Unknown account", index: -1 };
  const factoryCreate = contractName === "MarketFactory" && functionName === "createMarket";
  const factoryDeployment = !rawTx.to && created?.name === "MarketFactory";
  const step = factoryDeployment ? "Experiment infrastructure" : rawTx.to ? STEPS[`${contractName}.${functionName}`] || "Other contract call" : "Deployment";
  const displayContract = factoryCreate ? "Market / Voting / FPMM / CTF" : contractName;
  const displayFunction = factoryCreate ? "create + fund + prepare + register" : functionName;
  const protocolOperations = factoryCreate ? [
    { entity: "Creator → Market", action: "Deploy Market with the event terms, deadlines, B, R, F, W, and V." },
    { entity: "Creator → Market", action: "Fund R + F PRED for reporting and voting incentives." },
    { entity: "ConditionalTokens + Market", action: "Prepare the binary condition and designate Market as the payout oracle." },
    { entity: "Voting + committee", action: "Deploy Voting and register the n voters with threshold m." },
    { entity: "FPMM", action: "Deploy the pool with the shared collateral, CTF condition, T_c, and fee f." },
    { entity: "Market + Voting + FPMM", action: "Register the condition and contract links, then emit MarketRegistered and MarketCreated." }
  ] : [];
  return {
    hash: rawTx.hash,
    blockNumber: Number(rawTx.blockNumber),
    timestamp: Number(block.timestamp),
    from: rawTx.from,
    to: rawTx.to,
    actor,
    contractName,
    functionName,
    displayContract,
    displayFunction,
    helperNote: contractName === "MarketFactory" ? "MarketFactory is experiment infrastructure. The business effects belong to the contracts and roles listed here." : null,
    protocolOperations,
    operation: `${step} · ${displayContract}.${displayFunction}`,
    step,
    args,
    logs: decodeLogs(receipt.logs || [], contracts),
    gasUsed,
    gasLimit: BigInt(rawTx.gas ?? 0),
    effectiveGasPrice,
    fee,
    value: BigInt(rawTx.value ?? 0),
    nonce: Number(rawTx.nonce),
    transactionIndex: Number(receipt.transactionIndex ?? rawTx.transactionIndex ?? 0),
    status: Number(receipt.status) === 1 ? "Success" : "Reverted",
    success: Number(receipt.status) === 1,
    contractAddress: receipt.contractAddress,
    input: rawTx.input,
    rawTx,
    rawReceipt: receipt
  };
}

function normalizeBlock(raw) {
  return {
    number: Number(raw.number),
    hash: raw.hash,
    parentHash: raw.parentHash,
    timestamp: Number(raw.timestamp),
    miner: raw.miner,
    gasUsed: BigInt(raw.gasUsed),
    gasLimit: BigInt(raw.gasLimit),
    baseFeePerGas: raw.baseFeePerGas === undefined ? null : BigInt(raw.baseFeePerGas),
    transactionHashes: raw.transactions.map(tx => typeof tx === "string" ? tx : tx.hash),
    raw
  };
}

export async function loadChainHistory(provider, deployment, previous = null) {
  const latestBlock = await provider.getBlockNumber();
  const key = `${deployment.chainId}:${deployment.collateral}:${deployment.market}`.toLowerCase();
  const sameChain = previous && previous.key === key;
  if (sameChain && previous.latestBlock === latestBlock) return { ...previous, loadedAt: Date.now() };
  const canAppend = sameChain && previous.latestBlock < latestBlock;
  const start = canAppend ? previous.latestBlock + 1 : 0;
  const blocks = canAppend ? [...previous.blocks] : [];
  const transactions = canAppend ? [...previous.transactions] : [];
  for (let number = start; number <= latestBlock; number += 1) {
    const raw = await provider.send("eth_getBlockByNumber", [`0x${number.toString(16)}`, true]);
    if (!raw) continue;
    const block = normalizeBlock(raw);
    blocks.push(block);
    for (const rawTx of raw.transactions) {
      const transaction = typeof rawTx === "string" ? await provider.send("eth_getTransactionByHash", [rawTx]) : rawTx;
      const receipt = await provider.send("eth_getTransactionReceipt", [transaction.hash]);
      transactions.push(decodeTransaction(transaction, receipt, raw, deployment));
    }
  }
  const clientVersion = previous?.clientVersion || await provider.send("web3_clientVersion", []);
  return { key, latestBlock, blocks, transactions, clientVersion, chainId: deployment.chainId, loadedAt: Date.now() };
}

export function summarizeCosts(transactions, address) {
  const own = address ? transactions.filter(tx => tx.from.toLowerCase() === address.toLowerCase()) : [...transactions];
  const groups = {};
  const total = { transactions: own, count: own.length, gasUsed: 0n, fee: 0n, deploymentGas: 0n, deploymentFee: 0n, marketCreationGas: 0n, marketCreationFee: 0n, experimentGas: 0n, experimentFee: 0n, groups: [] };
  for (const tx of own) {
    total.gasUsed += tx.gasUsed;
    total.fee += tx.fee;
    if (tx.step === "Deployment") {
      total.deploymentGas += tx.gasUsed;
      total.deploymentFee += tx.fee;
    }
    if (tx.step === "Market registration") {
      total.marketCreationGas += tx.gasUsed;
      total.marketCreationFee += tx.fee;
    }
    if (tx.step === "Experiment infrastructure") {
      total.experimentGas += tx.gasUsed;
      total.experimentFee += tx.fee;
    }
    const key = `${tx.step}|${tx.displayContract}|${tx.displayFunction}`;
    if (!groups[key]) groups[key] = { key, step: tx.step, contractName: tx.displayContract, functionName: tx.displayFunction, count: 0, gasUsed: 0n, fee: 0n };
    groups[key].count += 1;
    groups[key].gasUsed += tx.gasUsed;
    groups[key].fee += tx.fee;
  }
  total.groups = Object.values(groups).sort((a, b) => b.gasUsed > a.gasUsed ? 1 : b.gasUsed < a.gasUsed ? -1 : 0);
  return total;
}
