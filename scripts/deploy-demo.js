// Prepare two independent demonstration markets (trading and dispute) on Hardhat localhost. Local test accounts only.
import hre from "hardhat";
import fs from "node:fs";
const { ethers } = hre, U = ethers.parseEther;
if (hre.network.name !== "localhost") throw new Error("Use --network localhost (test accounts only)");
const a = await ethers.getSigners();
const deploy = async (n,args=[]) => { const c=await(await ethers.getContractFactory(n)).deploy(...args); await c.waitForDeployment(); return c; };
const token = await deploy("CollateralToken"), ctf = await deploy("ConditionalTokens",[token]);
const factory = await deploy("MarketFactory",[token,ctf]);
for (const s of a.slice(0,9)) await(await token.mint(s,U("1000"))).wait();
await(await token.approve(factory,ethers.MaxUint256)).wait();
async function create(label, live = false) {
  const now=(await ethers.provider.getBlock("latest")).timestamp;
  const r=await(await factory.createMarket(label,"Controlled rainfall fixture; station A, threshold 1 mm; no real API",[now+(live?86400:100),now+(live?86500:200),now+1000000],[86400,86400],[U("10"),U("2"),U("3")],a.slice(5,8),2,30)).wait();
  const e=r.logs.map(l=>{try{return factory.interface.parseLog(l);}catch{return null;}}).find(x=>x?.name==="MarketCreated");
  return {market:await ethers.getContractAt("Market",e.args.market),pool:await ethers.getContractAt("FPMM",e.args.fpmm),voting:await ethers.getContractAt("Voting",e.args.voting),conditionId:e.args.conditionId,reportAt:now+200};
}
const resolution=await create("Station A rainfall: committee demonstration");
await(await token.connect(a[1]).approve(resolution.pool,U("100"))).wait();
await(await resolution.pool.connect(a[1]).addFunding(U("100"))).wait();
await(await token.connect(a[2]).approve(resolution.pool,U("10"))).wait();
await(await resolution.pool.connect(a[2]).buy(0,U("10"),U("18"))).wait();
await(await token.connect(a[3]).approve(resolution.market,U("10"))).wait();
await(await token.connect(a[4]).approve(resolution.market,U("10"))).wait();
await ethers.provider.send("evm_setNextBlockTimestamp",[resolution.reportAt]);
await(await resolution.market.connect(a[3]).propose(0,"fixture://report-yes")).wait();
await(await resolution.market.connect(a[4]).challenge(1,"fixture://challenge-no")).wait();
await(await resolution.voting.connect(a[5]).castVote(1)).wait();
const trading=await create("Station A rainfall: trading demonstration",true);
await(await token.connect(a[1]).approve(trading.pool,U("100"))).wait();
await(await trading.pool.connect(a[1]).addFunding(U("100"))).wait();
// Leave a 24-hour trading window and 24-hour voting window for interactive UI testing.
const names=["CollateralToken","ConditionalTokens","MarketFactory","Market","FPMM","Voting"];
fs.mkdirSync("remix",{recursive:true});
for(const n of names) fs.writeFileSync(`remix/${n}.abi`,JSON.stringify((await hre.artifacts.readArtifact(n)).abi,null,2));
const addresses=async x=>({market:await x.market.getAddress(),fpmm:await x.pool.getAddress(),voting:await x.voting.getAddress(),conditionId:x.conditionId,closeTime:String(await x.pool.tradingClose())});
const manifest={chainId:31337,rpc:"http://127.0.0.1:8545",collateral:await token.getAddress(),ctf:await ctf.getAddress(),factory:await factory.getAddress(),accounts:a.slice(0,9).map((s,i)=>({role:["Creator","LP","Trader","Reporter","Challenger","Voter1","Voter2","Voter3","Observer"][i],address:s.address})),resolution:await addresses(resolution),trading:await addresses(trading)};
fs.writeFileSync("remix/demo-addresses.json",JSON.stringify(manifest,null,2));
console.log(JSON.stringify(manifest,null,2));
