# CAF-ERC20: prototype and evaluation harness

Reference implementation of **Challenge-Aware Finality (CAF)** as an ERC-20 extension, plus
everything needed to reproduce Section VIII (Implementation and Experimental Evaluation) of the paper.

```
contracts/
  CAFToken.sol             ERC-20 + CAF state machine (P,V,C,RC,RL), LIFO lot attribution
  ChallengeRegistry.sol    authorised challenger set K + evidence-digest records
  ValidatorCommittee.sol   n = 7, tau = 5 ballots; checks 3*tau > 2n and n - f >= tau
  ReferenceERC20.sol       unmodified OpenZeppelin 5.1 ERC20 baseline
  test/CAFProtocolModel.sol         persistent P stage / Algorithm 1 ordering (test only)
  test/CAFTokenReentrancyHarness.sol re-entry hook for the ReentrancyGuard row (test only)
  test/MockSwapPool.sol             swaps CAF into a non-CAF asset (scenario S5)
lib/
  caf.js         deployment, parameters, per-transaction recorder
  scenarios.js   scenarios S1-S6 (Table VI) - shared by local campaign and Sepolia run
  model.js       executable reference model of Fig. 1 + Algorithms 1-3 + LIFO
  difftest.js    differential (model-based) random testing against model.js
test/            mocha suite (scenarios, quorum sweep, expiry, negative matrix, model test)
scripts/
  campaign.js    local campaign: footprint, S1-S6 x 1000, gas, opcode attribution, lot scaling
  differential.js  differential testing phase on its own
  repeat-tests.sh  runs the test suite 10x (Tables X, XI)
  sepolia.js     live run on Sepolia: latency L1-L5, end-to-end, expiry drift, fee sweep
  report.js      results/ -> results/tables.tex + results/summary.md
  plots.py       Fig. 4 (lot scaling), Fig. 5 (latency CDF, after the Sepolia run)
related/         Table XII: rebuilds ERC-20R and Circle's recoverable wrapper and measures them
results/         outputs of the run that produced the numbers sent with this package
results-dryrun/  dry run of sepolia.js against a local 2-s-block node (NOT Sepolia data)
```

## Requirements

Node 20+ (tested on 22), npm, Python 3 with matplotlib (only for the figures).

```bash
npm install --legacy-peer-deps
npx hardhat compile
npx hardhat test                 # 45 tests incl. a 1,500-step differential test
```

## Reproducing the local results (no network, about 10 minutes on 2 cores)

```bash
REPS=1000 npx hardhat run scripts/campaign.js        # writes results/*.json, *.csv
DIFF_STEPS=5000 DIFF_SEEDS=1,2,3,4 npx hardhat run scripts/differential.js
bash scripts/repeat-tests.sh 10                      # results/mocha/run_*.json
bash related/setup.sh                                # optional, Table XII (clones 2 repos)
node scripts/report.js && python3 scripts/plots.py   # tables.tex, summary.md, figures
```

Gas in the EVM is a deterministic function of the code path and the storage it touches, so these
figures are the figures Sepolia gives for the same operation in the same state. The local campaign
fixes that state: each transfer goes to a fresh recipient from a steady-state sender.

## Running on Sepolia (what the local chain cannot measure)

Latency (Table IX, Fig. 5), expiry drift from proposer timestamps, and fee sensitivity need a live
network. The script is resumable and appends every mined transaction to `results-sepolia/tx_log.jsonl`.

1. Create 13 accounts (deployer, alice, bob, attacker, challenger, recovery, v1..v7) and fund them.
   With `REPS=30` the whole run is about 150M gas. At the default 1.5 gwei priority fee
   that is about 0.25 Sepolia ETH in total, or much less with `PRIORITY_GWEI=0.1`. Roughly: alice
   pays every transfer (most of the gas), the challenger pays challenges, proofs and releases, each
   validator pays about 180 votes (about 0.015 ETH each at 1.5 gwei), and the deployer pays
   deployment plus about 0.003 ETH per S5 hop wallet.
2. ```bash
   export SEPOLIA_RPC_URL="https://eth-sepolia.g.alchemy.com/v2/<key>"
   export SEPOLIA_KEYS="<k_deployer>,<k_alice>,<k_bob>,<k_attacker>,<k_challenger>,<k_recovery>,<k_v1>,...,<k_v7>"
   REPS=30 PRIORITY_GWEI=1.5 npx hardhat run scripts/sepolia.js --network sepolia
   ```
   S4 opens all 30 challenges first and then waits one review window (2 h) for all of them, so
   total wall time is about 3-4 h. Then:
   ```bash
   node scripts/report.js && python3 scripts/plots.py
   ```
   which adds the Sepolia latency table, gas agreement, expiry drift and Fig. 5.
3. Optional: `PARALLEL_VOTES=1` submits the five votes without waiting for each other, which shows
   that L4 is a harness artefact (votes are independent transactions).

To rehearse without spending test ETH (what was done for `results-dryrun/`):
```bash
DRYRUN_INTERVAL_MS=2000 npx hardhat node &
REPS=2 EXPIRY_REPS=3 FEE_SWEEP=1,2 REVIEW_WINDOW=40 CHALLENGE_WINDOW=60 OUT=results-dryrun \
  npx hardhat run scripts/sepolia.js --network localhost
```

## Implementation choices (worth stating in Section VII/VIII)

* **Transfer identifier**: `keccak256(token, chainid, from, to, amount, salt, nonce[from])`.
  `transfer`/`transferFrom` use `salt = 0`; `submitTransfer` takes a caller-chosen salt.
* **P stage**: written and overwritten inside the same transaction (`Pending` then `Valid`/`Challenged`).
* **LIFO lots**: one 32-byte slot per lot (`uint128 remaining`, `uint64 expiry`). Each transfer
  record stores the index of the lot it created, so `balance_for(id)` and `challengeTransfer` are
  O(1). Spending walks lots from the tail. Expiries are monotone per account, so the first expired
  lot ends the walk and a single head-cursor write discards the whole expired prefix.
* **Escrow**: locked value is held in the token contract's own balance; transfers to the token
  address are rejected. Escrow conservation (`balanceOf(token) == sum of open escrows`) is checked
  throughout the differential test.
* **Ballots**: one per transfer, opened by `submitProof`; the first side to reach tau decides it and
  later votes revert (`BallotDecided`). Votes are only accepted before d(id).
* **Release after expiry** requires that no accepting quorum exists (rule 7, `nu+ < tau`): an accepted
  ballot cannot be released even after d(id); it can only be recovered.

## Findings that affect the paper text

1. **Pre-challenge persistence on `transfer()` ids.** A pre-challenge against a `transfer()` id
   (salt 0) makes the call revert. Because the revert also rolls back the nonce, the same
   (recipient, amount) pair stays blocked until the sender changes the amount or uses
   `submitTransfer` with a new salt. This is a griefing vector, since the id is predictable, and it
   also means the pre-confirmation path can be evaded by changing the salt. The paper already calls
   this path opt-in (Table I footnote g); the griefing aspect is worth a sentence in Sec. X or XI.
   There is a test for it.
2. **Challenge cost does not grow with k.** Because the lot index is stored, `challengeTransfer`
   costs the same at k = 1 and k = 2,048. Only a transfer that must walk many lots grows linearly
   (about 5.7k gas per lot). The draft's Fig. 4 caption ("both series grow linearly") should change.
3. **The binding limit is the EIP-7825 per-transaction cap** (2^24 = 16,777,216 gas, live on Sepolia
   since Oct 2025 and on mainnet since Fusaka, 3 Dec 2025), not a 30M block limit. A worst-case
   transfer reaches it at about 2,900 active lots. Points up to k = 2,048 were measured directly
   rather than extrapolated, so the "k > 100 extrapolated" caveat in Threats to Validity can go.
4. **S5's 70% is set by construction**: the scenario routes 30% into a non-CAF asset at hop 2.
   Present it as a demonstration of the coverage boundary, not as a measured recovery rate.
5. **L4 is not structural.** The five votes are independent transactions. Sequential submission
   gives at least 5 blocks, while parallel submission can land them in one block
   (`PARALLEL_VOTES=1`).
6. Table III columns are reported as SSTORE *set / reset / dirty* plus cold/warm SLOAD. Solidity
   reads each slot before writing it, so the EIP-2929 cold surcharge lands on the SLOAD.

## Environment of the reported run

Solidity 0.8.26, optimizer on (200 runs), EVM target cancun, Hardhat 2.22.19 (EDR), ethers 6,
OpenZeppelin 5.1.0, Node 22. See `results/meta.json`. Gas figures do not depend on the host.
