import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {getAddress, parseEther} from "viem";
import {rehearsal} from "./lib/rehearsal.mjs";

const runId = "weekly-presale-vesting-base-sepolia-20261125-v1";
const tester = getAddress("0x8A631f184b529f5E575450FE3c5371E8E4513850");
const tokenAddress = getAddress("0x8D9Fa3e8F5E79868384a90e1885F0F519765C4D6");
const previousVault = getAddress("0x95F5EA81289e71eE19472e4676714Ac3b5Ce7bFd");
const contractName = "WeeklyPresaleVestingRehearsal";
const artifactPath = `artifacts/contracts/mocks/${contractName}.sol/${contractName}.json`;
const phaseTwo = BigInt(Date.parse("2026-11-30T00:00:00Z") / 1000);
const oneWeek = 7n * 24n * 60n * 60n;
const allocation = parseEther("25");
const allocations = Array(6).fill(allocation);
const total = allocation * BigInt(allocations.length);
let runner;

async function main() {
  const r = rehearsal(runId, ".env.weekly-presale-vesting-unused");
  runner = r;
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
  const {state, client, admin, read, at, save, log, transaction} = r;
  assert.equal(await client.getChainId(), 84532, "Base Sepolia only");
  assert.equal(admin.account.address, tester, "Unexpected Base Sepolia signer");

  if (state.status === "passed") {
    log(r.stringify(state.addresses));
    return;
  }

  const oldVault = at("SugarPresaleVestingUpgradeable", previousVault);
  // Phase 1 retains the first release of the previous isolated test vault.
  const [, firstRelease, , configured] = await read(oldVault, "roundSchedules", [1]);
  assert(configured && firstRelease > 0n && firstRelease < phaseTwo, "Unexpected existing test release time");
  const releaseTimes = [firstRelease, ...Array.from({length: 5}, (_, index) => phaseTwo + BigInt(index) * oneWeek)];
  const token = at("SugarCoinV2", tokenAddress);
  assert.equal(getAddress(await read(token, "owner")), tester, "Unexpected owner of isolated test SUGAR");
  if (!state.transactions.fund) {
    assert(await read(token, "balanceOf", [tester]) >= total, "Insufficient isolated test SUGAR backing");
  }

  state.schedule = releaseTimes.map(time => new Date(Number(time) * 1000).toISOString());
  state.beneficiary = tester;
  save();

  const deployment = await transaction("deploy", () => admin.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args: [tokenAddress, tester, releaseTimes],
  }));
  assert(deployment.contractAddress, "Vesting deployment did not return a contract address");
  const vault = {address: getAddress(deployment.contractAddress), abi: artifact.abi};
  const receipt = at("SugarPresaleReceipt", getAddress(await read(vault, "receiptToken")));
  assert.equal(getAddress(await read(vault, "vestingToken")), tokenAddress, "Unexpected vesting token");
  for (const [index, timestamp] of releaseTimes.entries()) {
    assert.equal(await read(vault, "releaseTimes", [BigInt(index)]), timestamp, `Incorrect release time for phase ${index + 1}`);
  }
  state.addresses = {vesting: vault.address, receipt: receipt.address, token: tokenAddress};
  save();

  function write(name, contract, functionName, args) {
    return transaction(name, async () => {
      const {request} = await client.simulateContract({...contract, functionName, args, account: admin.account});
      const gas = await client.estimateContractGas(request);
      return admin.writeContract({...request, gas: gas * 12n / 10n});
    });
  }

  if (state.transactions.authorize || !await read(token, "transferAgents", [vault.address])) {
    await write("authorize", token, "setTransferAgent", [vault.address, true]);
  }
  await write("fund", token, "transfer", [vault.address, total]);
  const registration = await write("register", vault, "register", [tester, allocations]);

  const {blockNumber} = registration;
  const block = await client.getBlock({blockNumber});
  const eligible = allocation * BigInt(releaseTimes.filter(timestamp => timestamp <= block.timestamp).length);
  const [backing, outstanding, receiptBalance, claimable] = await Promise.all([
    read(token, "balanceOf", [vault.address], {blockNumber}),
    read(vault, "outstanding", [], {blockNumber}),
    read(receipt, "balanceOf", [tester], {blockNumber}),
    read(vault, "claimableAmount", [tester], {blockNumber}),
  ]);
  assert.equal(backing, total, "Incorrect SUGAR backing");
  assert.equal(outstanding, total, "Incorrect outstanding SUGAR");
  assert.equal(receiptBalance, total, "Incorrect pSUGAR balance");
  assert.equal(claimable, eligible, "Incorrect claimable SUGAR");
  await client.simulateContract({...vault, account: tester, functionName: "claim", blockNumber});

  state.verification = {blockNumber, backing, outstanding, receiptBalance, claimable, claimSimulation: "passed"};
  state.status = "passed";
  save();
  log(r.stringify({addresses: state.addresses, schedule: state.schedule, verification: state.verification}));
}

main().catch(error => {
  const message = error.shortMessage ?? error.message;
  console.error(runner ? runner.redact(message) : "Failed to initialize the weekly Base Sepolia vesting deployment.");
  process.exitCode = 1;
});
