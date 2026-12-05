require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");

// Sepolia settings are read from environment variables only (never commit keys):
//   SEPOLIA_RPC_URL   e.g. https://eth-sepolia.g.alchemy.com/v2/<key>
//   SEPOLIA_KEYS      comma-separated private keys, 13 accounts in this order:
//                     deployer,alice,bob,attacker,challenger,recovery,v1..v7
const sepoliaKeys = (process.env.SEPOLIA_KEYS || "")
  .split(",")
  .map((k) => k.trim())
  .filter(Boolean);

module.exports = {
  solidity: {
    version: "0.8.26",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "cancun",
    },
  },
  networks: {
    hardhat: {
      hardfork: "cancun",
      blockGasLimit: 30_000_000,
      allowUnlimitedContractSize: false,
      accounts: { count: 20 },
      // DRYRUN_INTERVAL_MS=2000 npx hardhat node  -> interval mining for Sepolia dry runs
      mining: process.env.DRYRUN_INTERVAL_MS
        ? { auto: false, interval: Number(process.env.DRYRUN_INTERVAL_MS) }
        : { auto: true },
    },
    localhost: { url: "http://127.0.0.1:8545" },
    sepolia: {
      url: process.env.SEPOLIA_RPC_URL || "",
      accounts: sepoliaKeys,
      chainId: 11155111,
    },
  },
  mocha: {
    timeout: 0,
    reporter: process.env.MOCHA_JSON ? "json" : "spec",
    reporterOptions: process.env.MOCHA_JSON ? { output: process.env.MOCHA_JSON } : {},
  },
};
