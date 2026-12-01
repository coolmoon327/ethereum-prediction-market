import { expect } from "chai";
import hre from "hardhat";
import solc from "solc";
import { time } from "@nomicfoundation/hardhat-network-helpers";
const { ethers } = hre;
const U = ethers.parseEther;

// 仅用于攻击/回滚测试；不进入六个业务合约，也不参与 Slither 的业务源码统计。
const source = `pragma solidity ^0.8.0;
interface Pool { function totalLpSupply() external view returns(uint); function lpBalance(address) external view returns(uint); function feePerShare() external view returns(uint); }
contract HookCollateral {
 mapping(address=>uint) public balanceOf;
 mapping(address=>mapping(address=>uint)) public allowance;
 address public caller; address public target; bytes public data;
 bool public armed; bool public callbackOK; bool public failTransfer;
 address public watchPool; address public watchProvider;
 uint public observedSupply; uint public observedBalance; uint public observedFee;
 function mint(address to,uint a) external { balanceOf[to]+=a; }
 function approve(address to,uint a) external returns(bool) { allowance[msg.sender][to]=a; return true; }
 function configure(address c,address t,bytes calldata d,bool fail,address pool,address provider) external {
  caller=c;target=t;data=d;armed=true;callbackOK=false;failTransfer=fail;
  watchPool=pool;watchProvider=provider;allowance[address(this)][c]=type(uint).max;
 }
 function transfer(address to,uint a) external returns(bool) { move(msg.sender,to,a);return !runHook(); }
 function transferFrom(address from,address to,uint a) external returns(bool) {
  uint n=allowance[from][msg.sender];require(n>=a,"allowance");
  if(n!=type(uint).max) allowance[from][msg.sender]=n-a;
  move(from,to,a);
  return !runHook();
 }
 function runHook() internal returns(bool) {
  if(armed && msg.sender==caller) {
   armed=false;
   if(watchPool!=address(0)) {
    observedSupply=Pool(watchPool).totalLpSupply();observedBalance=Pool(watchPool).lpBalance(watchProvider);observedFee=Pool(watchPool).feePerShare();
   }
   (callbackOK,)=target.call(data);
   return failTransfer;
  }
  return false;
 }
 function move(address from,address to,uint a) internal { require(balanceOf[from]>=a,"balance");balanceOf[from]-=a;balanceOf[to]+=a; }
}`;
const output = JSON.parse(solc.compile(JSON.stringify({ language:"Solidity", sources:{"HookCollateral.sol":{content:source}}, settings:{outputSelection:{"*":{"*":["abi","evm.bytecode"]}}} })));
const artifact = output.contracts["HookCollateral.sol"].HookCollateral;

async function fixture() {
 const [creator, lp, reporter, challenger, v1, v2, v3] = await ethers.getSigners();
 const token = await new ethers.ContractFactory(artifact.abi,artifact.evm.bytecode.object,creator).deploy();
 const ctf = await (await ethers.getContractFactory("ConditionalTokens")).deploy(token);
 const factory = await (await ethers.getContractFactory("MarketFactory")).deploy(token,ctf);
 for(const a of [creator,lp,reporter,challenger,token]) await token.mint(a,U("1000"));
 await token.approve(factory,U("5"));
 const t=await time.latest();
 const receipt=await(await factory.createMarket("Q","Evidence",[t+100,t+200,t+1000],[100,100],[U("10"),U("2"),U("3")],[v1,v2,v3],2,30)).wait();
 const e=receipt.logs.map(l=>{try{return factory.interface.parseLog(l);}catch{return null;}}).find(x=>x?.name==="MarketCreated");
 const market=await ethers.getContractAt("Market",e.args.market), pool=await ethers.getContractAt("FPMM",e.args.fpmm);
 const voting=await ethers.getContractAt("Voting",e.args.voting);
 await token.connect(reporter).approve(market,U("10"));await token.connect(challenger).approve(market,U("10"));
 await token.connect(lp).approve(pool,U("100"));
 return {creator,lp,reporter,challenger,token,ctf,market,pool,voting,conditionId:e.args.conditionId,reportAt:t+200};
}
const off=ethers.ZeroAddress;
async function hook(c,target,data,fail=false,pool=off,provider=off){await c.token.configure(target,target,data,fail,pool,provider);}

describe("external-call ordering security regressions",()=>{
 it("rejects a nested proposal without replacing the outer reporter",async()=>{
  const c=await fixture();await time.increaseTo(c.reportAt);
  await hook(c,c.market,c.market.interface.encodeFunctionData("propose",[1,"nested"]));
  await expect(c.market.connect(c.reporter).propose(0,"outer")).to.emit(c.market,"ReportProposed");
  expect(await c.token.callbackOK()).to.equal(false);
  expect((await c.market.report()).reporter).to.equal(c.reporter.address);
  expect(await c.token.balanceOf(c.market)).to.equal(U("15"));
 });
 it("rejects nested challenge while opening exactly one voting round",async()=>{
  const c=await fixture();await time.increaseTo(c.reportAt);await c.market.connect(c.reporter).propose(0,"report");
  await hook(c,c.market,c.market.interface.encodeFunctionData("challenge",[1,"nested"]));
  await expect(c.market.connect(c.challenger).challenge(1,"outer")).to.emit(c.market,"ReportChallenged");
  expect(await c.token.callbackOK()).to.equal(false);expect(await c.market.challenger()).to.equal(c.challenger.address);
  expect(await c.voting.deadline()).to.equal(await c.market.votingDeadline());
  expect(await c.token.balanceOf(c.market)).to.equal(U("25"));
 });
 it("restores all report state and balances when bond transfer fails",async()=>{
  const c=await fixture();await time.increaseTo(c.reportAt);await hook(c,c.market,"0x",true);
  await expect(c.market.connect(c.reporter).propose(0,"report")).to.be.revertedWith("bond transfer");
  expect(await c.market.state()).to.equal(0);expect((await c.market.report()).reporter).to.equal(off);
  expect(await c.token.balanceOf(c.reporter)).to.equal(U("1000"));expect(await c.token.balanceOf(c.market)).to.equal(U("5"));
 });
 it("restores the proposed state and closed vote when challenge funding fails",async()=>{
  const c=await fixture();await time.increaseTo(c.reportAt);await c.market.connect(c.reporter).propose(0,"report");
  await hook(c,c.market,"0x",true);
  await expect(c.market.connect(c.challenger).challenge(1,"challenge")).to.be.revertedWith("bond transfer");
  expect(await c.market.state()).to.equal(1);expect(await c.market.challenger()).to.equal(off);
  expect(await c.market.votingDeadline()).to.equal(0);expect(await c.voting.deadline()).to.equal(0);
  expect(await c.token.balanceOf(c.challenger)).to.equal(U("1000"));expect(await c.token.balanceOf(c.market)).to.equal(U("15"));
 });
 it("records initial LP shares before callbacks and rejects nested funding",async()=>{
  const c=await fixture();await hook(c,c.pool,c.pool.interface.encodeFunctionData("addFunding",[U("1")]),false,c.pool,c.lp);
  await c.pool.connect(c.lp).addFunding(U("100"));
  expect(await c.token.observedSupply()).to.equal(U("100"));expect(await c.token.observedBalance()).to.equal(U("100"));
  expect(await c.token.callbackOK()).to.equal(false);expect(await c.pool.reserve(0)).to.equal(U("100"));
 });
 it("rolls back LP accounting when collateral collection fails",async()=>{
  const c=await fixture();await hook(c,c.pool,"0x",true);
  await expect(c.pool.connect(c.lp).addFunding(U("100"))).to.be.revertedWith("collateral transfer");
  expect(await c.pool.totalLpSupply()).to.equal(0);expect(await c.pool.lpBalance(c.lp)).to.equal(0);
  expect(await c.token.balanceOf(c.lp)).to.equal(U("1000"));expect(await c.pool.reserve(0)).to.equal(0);
 });
});

// 在资产回调中观察手续费记账；同时验证失败交易不会留下手续费或份额变化。
describe("trade fee accounting before external calls",()=>{
 async function funded(){
  const c=await fixture();await c.pool.connect(c.lp).addFunding(U("100"));
  await c.token.connect(c.reporter).approve(c.pool,U("100"));
  await c.ctf.connect(c.reporter).setApprovalForAll(c.pool,true);return c;
 }
 it("records buy fees before collateral callbacks",async()=>{
  const c=await funded();await hook(c,c.pool,c.pool.interface.encodeFunctionData("buy",[0,U("1"),0]),false,c.pool,c.lp);
  await c.pool.connect(c.reporter).buy(0,U("10"),0);
  expect(await c.token.observedFee()).to.equal(await c.pool.feePerShare());
  expect(await c.token.observedFee()).to.be.greaterThan(0);expect(await c.token.callbackOK()).to.equal(false);
 });
 it("records sell fees before CTF releases collateral",async()=>{
  const c=await funded();await c.pool.connect(c.reporter).buy(0,U("10"),0);
  const before=await c.pool.feePerShare();
  await c.token.configure(c.ctf,c.pool,c.pool.interface.encodeFunctionData("sell",[0,U("1"),U("10")]),false,c.pool,c.lp);
  await c.pool.connect(c.reporter).sell(0,U("5"),U("10"));
  expect(await c.token.observedFee()).to.equal(await c.pool.feePerShare());
  expect(await c.token.observedFee()).to.be.greaterThan(before);expect(await c.token.callbackOK()).to.equal(false);
 });
 it("restores buy fees and balances after a rejected collateral transfer",async()=>{
  const c=await funded();await hook(c,c.pool,"0x",true);
  await expect(c.pool.connect(c.reporter).buy(0,U("10"),0)).to.be.revertedWith("collateral transfer");
  expect(await c.pool.feePerShare()).to.equal(0);expect(await c.token.balanceOf(c.reporter)).to.equal(U("1000"));
  expect(await c.pool.reserve(0)).to.equal(U("100"));expect(await c.pool.reserve(1)).to.equal(U("100"));
 });
 it("restores sell fees and shares after CTF collateral release fails",async()=>{
  const c=await funded();await c.pool.connect(c.reporter).buy(0,U("10"),0);
  const before=await c.pool.feePerShare(),id=await c.ctf.positionId(c.conditionId,0),shares=await c.ctf.balanceOf(id,c.reporter);
  await c.token.configure(c.ctf,c.pool,"0x",true,c.pool,c.lp);
  await expect(c.pool.connect(c.reporter).sell(0,U("5"),U("10"))).to.be.revertedWith("collateral transfer");
  expect(await c.pool.feePerShare()).to.equal(before);expect(await c.ctf.balanceOf(id,c.reporter)).to.equal(shares);
  expect(await c.token.balanceOf(c.reporter)).to.equal(U("990"));
 });
});
