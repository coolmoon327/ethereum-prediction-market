import "@nomicfoundation/hardhat-toolbox";

export default {
  solidity: {
    version: "0.8.28",
    settings: { evmVersion: "paris", viaIR: true, optimizer: { enabled: true, runs: 200 } }
  },
  networks: {
    localhost: { url: "http://127.0.0.1:8545" }
  }
};
