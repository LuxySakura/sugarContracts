import assert from "node:assert/strict";
import {readFileSync, writeFileSync} from "node:fs";
import {createPublicClient, formatEther, getAddress, http, parseEther, zeroAddress} from "viem";
import {base} from "viem/chains";

// Read-only export of the existing mainnet deployment; never signs transactions.
const rpcIndex = process.argv.indexOf("--rpc");
const rpc = rpcIndex >= 0 ? process.argv[rpcIndex + 1] : "https://mainnet.base.org";
const json = path => JSON.parse(readFileSync(path, "utf8"));
const save = (path, value) => writeFileSync(path, JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v, 2) + "\n");
const deploymentId = "sugar-round-vesting-base-v1";
const saleAddresses = json("ignition/deployments/sugar-fifth-round-base-v1/deployed_addresses.json");
const addresses = json(`ignition/deployments/${deploymentId}/deployed_addresses.json`);
const at = (name, address) => ({address: getAddress(address), abi: json(`artifacts/contracts/${name}.sol/${name}.json`).abi});

async function main() {
  const client = createPublicClient({chain: base, cacheTime: 0, transport: http(rpc)});
  assert.equal(await client.getChainId(), 8453, "Base mainnet required");
  const blockNumber = await client.getBlockNumber({cacheTime: 0});
  const read = (contract, functionName, args = []) => client.readContract({...contract, functionName, args, blockNumber});
  const token = at("SugarCoinV2", saleAddresses["FifthRoundModule#SugarCoinV2"]);
  const presale = at("PresaleV2", saleAddresses["FifthRoundModule#PresaleV2"]);
  const vesting = at("SugarPresaleVestingUpgradeable", addresses["RoundVestingModule#Vesting"]);
  const receipt = at("SugarPresaleReceipt", addresses["RoundVestingModule#SugarPresaleReceipt"]);
  const checks = {};
  const check = (name, actual, expected) => { assert.deepEqual(actual, expected, name); checks[name] = {passed: true, actual}; };
  const [saleOwner, vaultOwner, tokenOwner, saleReceiver, boundPresale, asset, receiptAddress, issuer,
    historicalSource, round, window, isOpen, agent, tradingEnabled, supply, inventory, outstanding,
    receiptSupply, vaultBalance, allocated, claimed, fifthCap, tge, usdt, usdc, priceFeed] = await Promise.all([
    read(presale, "owner"), read(vesting, "owner"), read(token, "owner"), read(presale, "vesting"),
    read(vesting, "presale"), read(vesting, "vestingToken"), read(vesting, "receiptToken"), read(receipt, "issuer"),
    read(vesting, "historicalSource"), read(presale, "rounds", [5]), read(presale, "roundWindows", [5]),
    read(presale, "isRoundOpen"), read(token, "transferAgents", [vesting.address]), read(token, "tradingEnabled"),
    read(token, "totalSupply"), read(token, "balanceOf", [presale.address]), read(vesting, "outstandingObligation"),
    read(receipt, "totalSupply"), read(token, "balanceOf", [vesting.address]), read(vesting, "totalAllocated"),
    read(vesting, "totalClaimed"), read(vesting, "FIFTH_CAP"), read(vesting, "tgeTimestamp"),
    read(presale, "usdt"), read(presale, "usdc"), read(presale, "priceFeed"),
  ]);
  const admin = "0xE64eDE13945E1DfF11BE70B6657b5440BF3c4ADB";
  check("presaleOwner", saleOwner, admin); check("vestingOwner", vaultOwner, admin); check("tokenOwner", tokenOwner, admin);
  check("presaleReceiverIsProxy", saleReceiver, vesting.address); check("vaultAuthorizedPresale", boundPresale, presale.address);
  check("vaultAsset", asset, token.address); check("vaultReceipt", receiptAddress, receipt.address); check("receiptIssuerIsProxy", issuer, vesting.address);
  check("historyDeferred", historicalSource, zeroAddress); check("fifthPrice", round[0], parseEther("0.75"));
  check("fifthCap", round[2], parseEther("50000000")); check("vaultFifthCap", fifthCap, round[2]);
  check("saleEnd", window[1], 1796101200n); check("receiverSaleEnd", tge, window[1]);
  check("active", round[3], true); check("isRoundOpen", isOpen, true); check("claimTransferAgent", agent, true);
  check("globalTradingRemainsDisabled", tradingEnabled, false); check("totalSupply", supply, parseEther("250000000"));
  check("remainingSaleInventoryCovered", inventory >= round[2] - round[1], true);
  check("receiptMatchesObligation", receiptSupply, outstanding); check("allocationAccounting", outstanding, allocated - claimed);
  check("vaultBacking", vaultBalance >= outstanding, true);
  const schedules = await Promise.all([1, 2, 3, 4, 5].map(async roundIndex => {
    const [schedule, roundAllocated] = await Promise.all([read(vesting, "roundSchedules", [roundIndex]), read(vesting, "roundTotalAllocated", [roundIndex])]);
    check(`round${roundIndex}Pending`, schedule, [0n, 0n, 0n, false]);
    if (roundIndex < 5) check(`round${roundIndex}HistoryNotImported`, roundAllocated, 0n);
    return {round: roundIndex, lockStart: schedule[0], releaseStart: schedule[1], releaseEnd: schedule[2], configured: schedule[3], allocated: roundAllocated};
  }));
  const implementationWord = await client.getStorageAt({address: vesting.address, blockNumber,
    slot: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"});
  const implementation = getAddress(`0x${implementationWord.slice(-40)}`);
  check("implementation", implementation, getAddress(addresses["RoundVestingModule#SugarPresaleVestingUpgradeable"]));
  await client.simulateContract({...presale, functionName: "buyWithETH", account: admin, value: 1n, blockNumber});
  checks.ethPurchaseSimulation = {passed: true, valueWei: "1", sentTransaction: false};
  await assert.rejects(client.simulateContract({...vesting, functionName: "claimRound", args: [5], account: admin, blockNumber}),
    error => String(error).includes("Release schedule not set"));
  checks.pendingRoundClaimRejected = {passed: true};
  const log = readFileSync("docs/reports/round-vesting-base-mainnet-source-verification-20261022.log", "utf8");
  for (const address of [implementation, vesting.address, receipt.address]) assert.ok(log.includes(`https://basescan.org/address/${address}#code`), "Missing source verification record");
  const hashes = new Map();
  for (const line of readFileSync(`ignition/deployments/${deploymentId}/journal.jsonl`, "utf8").trim().split(/\r?\n/)) {
    const entry = JSON.parse(line);
    if (entry.type === "TRANSACTION_CONFIRM") hashes.set(entry.hash, entry.futureId);
  }
  for (const line of readFileSync("docs/reports/round-vesting-base-mainnet-execution-20261022.log", "utf8").split(/\r?\n/)) {
    const match = line.match(/^(\w+): (0x[a-fA-F0-9]{64})/);
    if (match) hashes.set(match[2], match[1]);
  }
  const transactions = await Promise.all([...hashes].map(async ([hash, action]) => {
    const result = await client.request({method: "eth_getTransactionReceipt", params: [hash]});
    assert.equal(result.status, "0x1", `${action} failed`);
    return {action, hash, status: "success", blockNumber: BigInt(result.blockNumber), gasUsed: BigInt(result.gasUsed),
      l2FeeWei: BigInt(result.gasUsed) * BigInt(result.effectiveGasPrice), l1FeeWei: BigInt(result.l1Fee || 0)};
  }));
  const frontend = {...json("docs/frontend/fifth-round.base.json"), admin, vesting: vesting.address, receipt: receipt.address, implementation,
    usdt, usdc, priceFeed, isOpen, sourceVerified: true, allRoundSchedulesPending: true, historicalSource,
    claimTransferAgent: agent, tradingEnabled, snapshotBlock: blockNumber, updatedAt: new Date().toISOString(),
    abiFiles: {presale: "PresaleV2.abi.json", token: "SugarCoinV2.abi.json", vesting: "SugarPresaleVestingUpgradeable.abi.json", receipt: "SugarPresaleReceipt.abi.json"},
    note: "Round five is open. Purchases mint nontransferable pSUGAR. All release schedules are pending; claims are unavailable. Legacy migration is deferred."};
  for (const [name, contract] of [["PresaleV2", presale], ["SugarCoinV2", token], ["SugarPresaleVestingUpgradeable", vesting], ["SugarPresaleReceipt", receipt]]) save(`docs/frontend/${name}.abi.json`, contract.abi);
  save("docs/frontend/fifth-round.base.json", frontend); save("docs/frontend/round-vesting.base.json", frontend);
  const report = {chainId: 8453, deploymentId, status: "passed", completedAt: frontend.updatedAt, blockNumber, addresses: frontend,
    checks, schedules, fifthRoundSold: round[1], presaleInventory: inventory, vaultBalance, receiptSupply, outstanding, transactions,
    totalTransactionFeeEth: formatEther(transactions.reduce((sum, tx) => sum + tx.l2FeeWei + tx.l1FeeWei, 0n)),
    adminEthBalance: formatEther(await client.getBalance({address: admin, blockNumber})),
    validation: {localRelatedTestsPassed: 17, typescript: "passed", priorBaseSepoliaChecksPassed: 37,
      mainnetPurchaseSent: false, sourceVerificationLog: "round-vesting-base-mainnet-source-verification-20261022.log"}};
  save("docs/reports/round-vesting-base-mainnet-20261022.json", report);
  console.log(JSON.stringify({blockNumber: blockNumber.toString(), checksPassed: Object.keys(checks).length, isOpen,
    vesting: vesting.address, receipt: receipt.address, totalFeeEth: report.totalTransactionFeeEth, adminEthBalance: report.adminEthBalance}, null, 2));
}
main().catch(error => { console.error(String(error.shortMessage || error.message).replaceAll(rpc, "[rpc]")); process.exitCode = 1; });
