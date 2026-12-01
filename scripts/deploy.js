import hre from "hardhat";
import fs from "node:fs";
const { ethers } = hre;

const accounts = await ethers.getSigners();
const collateral = await (await ethers.getContractFactory("CollateralToken")).deploy();
const ctf = await (await ethers.getContractFactory("ConditionalTokens")).deploy(collateral);
const factory = await (await ethers.getContractFactory("MarketFactory")).deploy(collateral, ctf);
const U = ethers.parseEther;
for (const account of accounts) {
  await collateral.mint(account, U("1000"));
  await collateral.connect(account).approve(factory, ethers.MaxUint256);
  await collateral.connect(account).approve(ctf, ethers.MaxUint256);
}
const now = (await ethers.provider.getBlock("latest")).timestamp;
const times = [now + 3600, now + 7200, now + 86400];
const tx = await factory.createMarket(
  "Will Dubai record at least 1 mm of rain tomorrow?",
  "Dubai International Airport station; 00:00–23:59 GST; rainfall >= 1 mm",
  times, [3600, 3600], [U("10"), U("2"), U("3")],
  [accounts[5].address, accounts[6].address, accounts[7].address], 2, 30
);
const receipt = await tx.wait();
const event = receipt.logs.find(log => log.fragment?.name === "MarketCreated");
const names = ["CollateralToken", "ConditionalTokens", "MarketFactory", "Market", "Voting", "FPMM"];
const abis = {}, bytecodes = {};
for (const name of names) {
  const artifact = await hre.artifacts.readArtifact(name);
  abis[name] = artifact.abi;
  if (["CollateralToken", "ConditionalTokens", "MarketFactory"].includes(name)) bytecodes[name] = artifact.bytecode;
}
const deployment = {
  chainId: 31337,
  collateral: await collateral.getAddress(), ctf: await ctf.getAddress(), factory: await factory.getAddress(),
  market: event.args.market, voting: event.args.voting, fpmm: event.args.fpmm, conditionId: event.args.conditionId,
  accounts: accounts.slice(0, 10).map(a => a.address), abis, bytecodes
};
fs.mkdirSync("dapp/src", { recursive: true });
fs.writeFileSync("dapp/src/deployment.json", JSON.stringify(deployment, null, 2));
console.log(JSON.stringify({ collateral: deployment.collateral, ctf: deployment.ctf, factory: deployment.factory, market: deployment.market, fpmm: deployment.fpmm, voting: deployment.voting }, null, 2));
