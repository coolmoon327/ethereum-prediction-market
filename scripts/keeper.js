// Unprivileged timer keeper example: reads contract state and block time, calling finalize only after a valid timeout.
import hre from "hardhat";
const address=process.env.MARKET_ADDRESS;
if(!address) throw new Error("Set MARKET_ADDRESS; run with --network localhost");
if(hre.network.name!=="localhost") throw new Error("Local demonstration only");
const m=await hre.ethers.getContractAt("Market",address);
const state=Number(await m.state()), now=BigInt((await hre.ethers.provider.getBlock("latest")).timestamp);
const deadline=state===0?await m.reportingClose():state===1?(await m.report()).deadline:state===2?await m.votingDeadline():null;
if(deadline!==null && now>=deadline){const r=await(await m.finalize()).wait();console.log("Finalized",r.hash);}
else console.log("No callable timeout",{state,now:String(now),deadline:String(deadline)});
