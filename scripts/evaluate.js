// Local EVM evaluation harness: executes all seven lifecycle paths with receipt logging and balance assertions.
import hre from "hardhat";
import fs from "node:fs";
import crypto from "node:crypto";
import assert from "node:assert/strict";
const { ethers } = hre, U = ethers.parseEther;
const roles = ["creator", "lp", "trader", "reporter", "challenger", "voter1", "voter2", "voter3", "observer"];
const accounts = (await ethers.getSigners()).slice(0, roles.length);
const rows = [], scenarios = [], contracts = {};
let scenario = "shared";
async function send(label, promise) {
  const tx = await promise, r = await tx.wait(), block = await ethers.provider.getBlock(r.blockNumber);
  rows.push({ scenario, label, hash: r.hash, block: r.blockNumber, timestamp: block.timestamp,
    from: r.from, to: r.to, status: r.status, gasUsed: r.gasUsed.toString(), gasPriceWei: r.gasPrice.toString(),
    gasCostWei: (r.gasUsed * r.gasPrice).toString(), logs: r.logs.map(l => {
      for (const c of Object.values(contracts)) try {
        const p = c.interface.parseLog(l);
        if (p) return { address: l.address, name: p.name, args: [...p.args].map(String) };
      } catch {}
      return { address: l.address, topics: l.topics, data: l.data };
    }) });
  return r;
}
async function deploy(name, args = []) {
  const c = await (await ethers.getContractFactory(name)).deploy(...args);
  contracts[name] = c;
  await send(`deploy:${name}`, Promise.resolve(c.deploymentTransaction()));
  return c;
}
async function at(t) { await ethers.provider.send("evm_setNextBlockTimestamp", [Number(t)]); }
const token = await deploy("CollateralToken");
const ctf = await deploy("ConditionalTokens", [token]);
const factory = await deploy("MarketFactory", [token, ctf]);
for (const [i, a] of accounts.entries()) await send(`mint:${roles[i]}`, token.mint(a, U("10000")));
await send("approve:creation", token.approve(factory, ethers.MaxUint256));

for (const mode of ["unchallenged-yes", "unchallenged-no", "upheld", "overturned", "committee-invalid", "voting-timeout", "no-report"]) {
  scenario = mode;
  const now = (await ethers.provider.getBlock("latest")).timestamp;
  const times = [now + 100, now + 200, now + 400], economics = [U("10"), U("2"), U("3")];
  const r = await send("createMarket", factory.createMarket("Station A: rainfall >= 1 mm on the registered observation day?",
    "Controlled fixture: Station A; 00:00-23:59 UTC; threshold 1 mm; no live observation claim",
    times, [60, 60], economics, accounts.slice(5, 8), 2, 30));
  const e = r.logs.map(l => { try { return factory.interface.parseLog(l); } catch { return null; } }).find(p => p?.name === "MarketCreated");
  const market = await ethers.getContractAt("Market", e.args.market), pool = await ethers.getContractAt("FPMM", e.args.fpmm);
  const voting = await ethers.getContractAt("Voting", e.args.voting), conditionId = e.args.conditionId;
  Object.assign(contracts, { Market: market, FPMM: pool, Voting: voting });
  for (const [i, spender] of [[1, pool], [2, pool], [3, market], [4, market]])
    await send(`approve:${roles[i]}`, token.connect(accounts[i]).approve(spender, ethers.MaxUint256));
  const before = await Promise.all(accounts.map(a => token.balanceOf(a)));
  await send("addFunding", pool.connect(accounts[1]).addFunding(U("100")));
  const traderYes = await ctf.positionId(conditionId, 0);
  await send("buy:YES", pool.connect(accounts[2]).buy(0, U("10"), U("18")));
  const bought = await ctf.balanceOf(traderYes, accounts[2]);
  await send("approve:shares", ctf.connect(accounts[2]).setApprovalForAll(pool, true));
  await send("sell:YES", pool.connect(accounts[2]).sell(0, U("5"), U("10")));
  const afterSell = await ctf.balanceOf(traderYes, accounts[2]);
  if (mode === "no-report") {
    await at(times[2]); await send("finalize:no-report", market.connect(accounts[8]).finalize());
  } else {
    await at(times[1]);
    await send("propose", market.connect(accounts[3]).propose(mode === "unchallenged-no" ? 1 : 0, "fixture://rainfall/report.json"));
    if (mode.startsWith("unchallenged")) {
      await at((await market.report()).deadline);
      await send("finalize:unchallenged", market.connect(accounts[8]).finalize());
    } else {
      await send("challenge", market.connect(accounts[4]).challenge(1, "fixture://rainfall/counter.json"));
      if (mode === "voting-timeout") {
        await send("castVote:nondeciding", voting.connect(accounts[5]).castVote(0));
        await at(await market.votingDeadline());
        await send("finalize:voting-timeout", market.connect(accounts[8]).finalize());
      } else {
        const choice = mode === "upheld" ? 0 : mode === "overturned" ? 1 : 2;
        await send("castVote:first", voting.connect(accounts[5]).castVote(choice));
        await send("castVote:deciding", voting.connect(accounts[6]).castVote(choice));
      }
    }
  }
  const outcome = Number(await market.finalOutcome());
  assert.equal(Number(await market.state()), 3);
  const expected = mode === "unchallenged-yes" || mode === "upheld" ? 0 : mode === "unchallenged-no" || mode === "overturned" ? 1 : 2;
  assert.equal(outcome, expected);
  const credits = await Promise.all(accounts.map(a => market.credit(a)));
  const want = accounts.map(() => 0n);
  if (mode.startsWith("unchallenged")) { want[0] = U("3"); want[3] = U("12"); }
  else if (mode === "no-report") want[0] = U("5");
  else if (mode === "voting-timeout") { want[0] = U("5"); want[3] = U("10"); want[4] = U("10"); }
  else {
    want[5] = want[6] = U("1.5");
    if (outcome === 2) { want[0] = U("2"); want[3] = want[4] = U("10"); }
    else want[outcome === 0 ? 3 : 4] = U("22");
  }
  assert.deepEqual(credits, want);
  for (const [i, a] of accounts.entries()) if (credits[i] > 0n) await send(`claimCredit:${roles[i]}`, market.connect(a).claimCredit());
  await send("removeFunding", pool.connect(accounts[1]).removeFunding(await pool.lpBalance(accounts[1])));
  await send("claimFees", pool.connect(accounts[1]).claimFees());
  for (const i of [1, 2]) {
    const balances = await Promise.all([0, 1].map(async x => ctf.balanceOf(await ctf.positionId(conditionId, x), accounts[i])));
    await send(`redeem:${roles[i]}`, ctf.connect(accounts[i]).redeemPositions(conditionId, balances));
  }
  assert.equal(await token.balanceOf(market), 0n);
  assert.equal(await token.balanceOf(pool), 0n); // single LP and these inputs allocate fees exactly
  assert.equal((await Promise.all(accounts.map(a => market.credit(a)))).reduce((a,b)=>a+b,0n), 0n);
  const after = await Promise.all(accounts.map(a => token.balanceOf(a)));
  scenarios.push({ mode, outcome, market: await market.getAddress(), pool: await pool.getAddress(), voting: await voting.getAddress(), conditionId,
    times, windows: [60,60], economics: economics.map(String), feeBps:30, bought:String(bought), sold:String(bought-afterSell),
    balances: roles.map((role,i)=>({role,address:accounts[i].address,before:String(before[i]),credit:String(credits[i]),after:String(after[i]),delta:String(after[i]-before[i])})),
    transactionCount:rows.filter(x=>x.scenario===mode).length,
    totalGas:rows.filter(x=>x.scenario===mode).reduce((a,b)=>a+BigInt(b.gasUsed),0n).toString() });
}
const sizes = {};
for (const name of ["CollateralToken","ConditionalTokens","FPMM","Market","Voting","MarketFactory"]) {
  const a = await hre.artifacts.readArtifact(name); sizes[name] = (a.deployedBytecode.length-2)/2;
}
const sources = Object.fromEntries(fs.readdirSync("contracts").filter(x=>x.endsWith(".sol")).map(x=>[x,crypto.createHash("sha256").update(fs.readFileSync(`contracts/${x}`)).digest("hex")]));
const data={environment:{node:process.version,solc:"0.8.28",hardhat:"2.29.1",evmTarget:"paris",hardfork:hre.network.config.hardfork,optimizerRuns:200,viaIR:true,gasPriceScenarioGwei:10,usdNotEstimated:true},sources,sizes,scenarios,transactions:rows};
fs.mkdirSync("evidence",{recursive:true});
fs.writeFileSync("evidence/experiment.json",JSON.stringify(data,null,2));
fs.writeFileSync("evidence/transactions.csv","scenario,label,hash,block,timestamp,gasUsed,gasPriceWei,gasCostWei\n"+rows.map(r=>[r.scenario,r.label,r.hash,r.block,r.timestamp,r.gasUsed,r.gasPriceWei,r.gasCostWei].join(",")).join("\n")+"\n");
console.log(JSON.stringify({sizes,scenarios:scenarios.map(x=>({mode:x.mode,outcome:x.outcome,transactions:x.transactionCount,gas:x.totalGas,bought:x.bought,sold:x.sold})),ctfResidual:String(await token.balanceOf(ctf)),checks:"all assertions passed"},null,2));
