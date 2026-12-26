import assert from "node:assert/strict";
import {presaleArtifact as artifact} from "./lib/presale-artifact.mjs";
import {readPresaleSnapshot} from "./exportPresaleSnapshot.mjs";
import {spawnSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, decodeEventLog, getAddress, http, parseEther, parseUnits} from "viem";
import {generatePrivateKey, privateKeyToAccount} from "viem/accounts";
import {baseSepolia} from "viem/chains";

dotenv.config({quiet: true});
const root = process.cwd();
const runId = "presale-v2-independent-base-sepolia-20261021-v1";
const fixtureId = `${runId}-fixtures`;
const reportPath = join(root, "docs", "reports", `${runId}.json`);
const secretPath = join(root, ".env.presale-independent-rehearsal");
const feed = "0x4adc67696ba383f43dd60a9e78f2c97fbbfc7cb1";
const state = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : {
  runId, chainId: 84532, status: "in_progress", transactions: {}, checks: {}, phases: {}, deployments: {},
};
let confirmedBlock = Object.values(state.transactions).reduce((latest, entry) => {
  const block = BigInt(entry.blockNumber || 0);
  return block > latest ? block : latest;
}, 0n) || undefined;
const stringify = (value) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v, 2);
function save() { mkdirSync(dirname(reportPath), {recursive: true}); writeFileSync(reportPath, `${stringify(state)}\n`); }
const secrets = [process.env.SEPOLIA_PRIVATE_KEY, process.env.PRIVATE_KEY_ADMIN,
  process.env.BASESCAN_API_KEY, process.env.BASE_SEPOLIA_RPC_URL].filter(Boolean);
const redact = (value) => secrets.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), String(value));
const log = (value) => console.log(redact(value));

function wallet(key) {
  secrets.push(key);
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  return createWalletClient({account, chain: baseSepolia, transport: http(rpc, {timeout: 30000})});
}
const rpc = process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";
const publicClient = createPublicClient({chain: baseSepolia, cacheTime: 0, transport: http(rpc, {timeout: 30000, retryCount: 2})});
const admin = wallet(process.env.SEPOLIA_PRIVATE_KEY || "");
const at = (name, address) => ({address, abi: artifact(name).abi});
const read = (contract, functionName, args = [], options = {}) => publicClient.readContract({
  ...contract, functionName, args, blockNumber: confirmedBlock, ...options,
});

async function transaction(name, send) {
  if (!state.transactions[name]) {
    const hash = await send();
    state.transactions[name] = {hash};
    save();
  }
  const entry = state.transactions[name];
  const receipt = await publicClient.waitForTransactionReceipt({hash: entry.hash, confirmations: 2, timeout: 180000});
  assert.equal(receipt.status, "success", `${name} reverted`);
  if (!confirmedBlock || receipt.blockNumber > confirmedBlock) confirmedBlock = receipt.blockNumber;
  Object.assign(entry, {status: receipt.status, blockNumber: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(), effectiveGasPrice: receipt.effectiveGasPrice.toString()});
  save();
  log(`${name}: ${entry.hash}`);
  return receipt;
}
async function write(name, contract, functionName, args = [], signer = admin, value = 0n) {
  return transaction(name, async () => {
    const {request} = await publicClient.simulateContract({
      ...contract, functionName, args, account: signer.account, value, blockNumber: confirmedBlock,
    });
    // Pin preflight to a confirmed block; a gas ceiling avoids a second estimate against
    // a potentially lagging `latest` replica. Only actual gas used is charged.
    return signer.writeContract({...request, gas: 1_000_000n});
  });
}
async function checkRevert(name, contract, functionName, args, signer, reason, value = 0n) {
  if (state.checks[name]) return;
  await assert.rejects(publicClient.simulateContract({...contract, functionName, args,
    account: signer.account, value, blockNumber: confirmedBlock}), (error) => String(error).includes(reason));
  state.checks[name] = {passed: true, expectedReason: reason};
  save();
  log(`PASS ${name}`);
}
function check(name, actual, expected) {
  assert.equal(actual, expected, name);
  state.checks[name] = {passed: true, actual: typeof actual === "bigint" ? actual.toString() : actual};
  save();
}
function deploy(module, id, parameters) {
  if (!state.deployments[id]) {
    const parametersFile = join(root, "ignition", "parameters", "generated", `${id}.json5`);
    mkdirSync(dirname(parametersFile), {recursive: true});
    writeFileSync(parametersFile, `${JSON.stringify(parameters, null, 2)}\n`);
    const result = spawnSync(process.execPath, [join(root, "node_modules", "hardhat", "dist", "src", "cli.js"),
      "ignition", "deploy", module, "--network", "baseSepolia", "--build-profile", "production",
      "--parameters", parametersFile, "--deployment-id", id], {
      cwd: root, env: {...process.env, HARDHAT_IGNITION_CONFIRM_DEPLOYMENT: "true"}, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    });
    log(result.stdout || "");
    if (result.status !== 0) throw new Error(redact((result.stderr || "Ignition deployment failed").slice(-5000)));
    state.deployments[id] = {completed: true};
    save();
  }
  const deploymentPath = join(root, "ignition", "deployments", id);
  const journal = readFileSync(join(deploymentPath, "journal.jsonl"), "utf8").trim().split(/\r?\n/).map(JSON.parse);
  for (const entry of journal) if (entry.type === "TRANSACTION_CONFIRM") {
    const block = BigInt(entry.receipt.blockNumber);
    if (!confirmedBlock || block > confirmedBlock) confirmedBlock = block;
  }
  return JSON.parse(readFileSync(join(deploymentPath, "deployed_addresses.json"), "utf8"));
}
async function manage(action) {
  const result = spawnSync(process.execPath, ["scripts/managePresaleV2.mjs", "--network", "baseSepolia", "--deployment-id", runId,
    "--action", action, "--snapshot", state.snapshotFile, "--batch-size", "2"], {cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024});
  log(result.stdout || "");
  for (const hash of (result.stdout || "").match(/0x[a-fA-F0-9]{64}/g) || []) {
    await transaction(`manage_${action}_${hash}`, () => Promise.resolve(hash));
  }
  if (result.status !== 0) throw new Error(redact(result.stderr || "Historical management command failed"));
  const latest = await publicClient.getBlockNumber({cacheTime: 0});
  if (!confirmedBlock || latest > confirmedBlock) confirmedBlock = latest;
}

async function waitUntil(timestamp, label) {
  let lastLog = 0;
  while (true) {
    const block = await publicClient.getBlock();
    const now = block.timestamp;
    if (now >= timestamp) { confirmedBlock = block.number; return; }
    if (Date.now() - lastLog > 30000) {
      log(`${label}: waiting ${timestamp - now}s of real testnet time`);
      lastLog = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
}

async function main() {
  assert.equal(await publicClient.getChainId(), 84532, "This rehearsal is restricted to Base Sepolia");
  if (process.argv.includes("--status")) { log(stringify(state)); return; }
  let keys;
  if (existsSync(secretPath)) keys = dotenv.parse(readFileSync(secretPath));
  else {
    assert(!state.buyers, "Rehearsal buyer keys are missing; do not regenerate wallets for an existing run");
    keys = Object.fromEntries(["A", "B", "C"].map((id) => [`BUYER_${id}_PRIVATE_KEY`, generatePrivateKey()]));
    writeFileSync(secretPath, Object.entries(keys).map(([key, value]) => `${key}=${value}`).join("\n") + "\n", {mode: 0o600});
  }
  const buyers = Object.fromEntries(["A", "B", "C"].map((id) => [id, wallet(keys[`BUYER_${id}_PRIVATE_KEY`])]));
  state.admin = admin.account.address;
  state.buyers = Object.fromEntries(Object.entries(buyers).map(([id, client]) => [id, client.account.address]));
  state.priceFeed = feed;
  state.startedAt ??= new Date().toISOString();
  state.initialAdminBalanceWei ??= (await publicClient.getBalance({address: state.admin})).toString();
  save();
  const fixture = deploy("ignition/modules/PresaleV2Rehearsal.ts", fixtureId, {PresaleV2RehearsalModule: {priceFeed: feed}});
  const sugar = at("MockRestrictedSugarCoin", fixture["PresaleV2RehearsalModule#MockRestrictedSugarCoin"]);
  const usdt = at("MockERC20", fixture["PresaleV2RehearsalModule#USDT"]);
  const usdc = at("MockERC20", fixture["PresaleV2RehearsalModule#USDC"]);
  const legacy = at("Presale", fixture["PresaleV2RehearsalModule#Presale"]);
  state.addresses = {...state.addresses, sugar: sugar.address, usdt: usdt.address, usdc: usdc.address, legacy: legacy.address};
  save();
  if (!state.phases.historySeeded) {
    for (const [id, signer] of Object.entries(buyers)) {
      await transaction(`fund_buyer_${id}`, () => admin.sendTransaction({to: signer.account.address, value: parseEther("0.00015")}));
      await write(`mint_usdc_${id}`, usdc, "mint", [signer.account.address, parseUnits("1000", 6)]);
      await write(`approve_legacy_${id}`, usdc, "approve", [legacy.address, parseUnits("1000", 6)], signer);
    }
    await write("fund_legacy_inventory", sugar, "transfer", [legacy.address, parseEther("1000")]);
    await write("authorize_legacy", sugar, "grantRole", [await read(sugar, "TRANSFER_ROLE"), legacy.address]);
    const purchases = [[1, "0.08", "A", "10"], [2, "0.16", "B", "8"], [3, "0.36", "C", "36"], [4, "0.72", "A", "54"]];
    for (const [round, price, buyer, cost] of purchases) {
      await write(`legacy_start_${round}`, legacy, "startRound", [round, parseEther(price)]);
      await write(`legacy_buy_${round}`, legacy, "buyWithUSDC", [parseUnits(cost, 6)], buyers[buyer]);
    }
    check("historical_total_350", await read(legacy, "totalTokensSold"), parseEther("350"));
    for (const [id, amount] of [["A", "200"], ["B", "50"], ["C", "100"]]) {
      check(`historical_buyer_${id}`, await read(legacy, "purchasedTokens", [state.buyers[id]]), parseEther(amount));
    }
    state.snapshot = await readPresaleSnapshot(publicClient, legacy.address, confirmedBlock, {buyers: Object.values(state.buyers)});
    for (const entry of state.snapshot.records) entry.alreadyClaimed = getAddress(entry.beneficiary) === getAddress(state.buyers.A) ? parseEther("40").toString()
      : getAddress(entry.beneficiary) === getAddress(state.buyers.C) ? parseEther("100").toString() : "0";
    state.snapshotFile = join("docs", "reports", `${runId}-snapshot.json`);
    writeFileSync(state.snapshotFile, JSON.stringify(state.snapshot, null, 2) + "\n");
    state.phases.historySeeded = true;
    save();
  }
  if (!state.phases.oldOwnerUnavailable) {
    const unavailableOwner = "0x000000000000000000000000000000000000dEaD";
    await write("surrender_legacy_ownership", legacy, "transferOwnership", [unavailableOwner]);
    await checkRevert("old_admin_cannot_pause", legacy, "pauseRound", [], admin, "OwnableUnauthorizedAccount");
    await write("post_cutoff_existing_buyer", legacy, "buyWithUSDC", [parseUnits("0.72", 6)], buyers.A);
    await write("mint_post_cutoff_new_buyer", usdc, "mint", [state.admin, parseUnits("0.72", 6)]);
    await write("approve_post_cutoff_new_buyer", usdc, "approve", [legacy.address, parseUnits("0.72", 6)]);
    await write("post_cutoff_new_buyer", legacy, "buyWithUSDC", [parseUnits("0.72", 6)]);
    check("old_sale_still_active", (await read(legacy, "rounds", [4]))[3], true);
    check("old_sale_continued_to_352", await read(legacy, "totalTokensSold"), parseEther("352"));
    check("existing_buyer_now_201", await read(legacy, "purchasedTokens", [state.buyers.A]), parseEther("201"));
    state.phases.oldOwnerUnavailable = true;
    save();
  }
  if (!state.parameters) {
    const now = (await publicClient.getBlock()).timestamp;
    const tge = now + 600n;
    state.parameters = {PresaleV2Module: {saleToken: sugar.address, usdt: usdt.address, usdc: usdc.address,
      priceFeed: feed, legacySnapshot: state.snapshot.legacySnapshot, admin: state.admin, maxEthPriceAge: "3600n",
      rounds: ["0.08", "0.16", "0.36", "0.72", "0.75"].map((price, i) => ({price: `${parseEther(price)}n`,
        startTime: `${now - BigInt(5 - i) * 3600n}n`, endTime: `${i === 4 ? tge : now - BigInt(4 - i) * 3600n}n`})),
      tgeTimestamp: `${tge}n`, cliffEndTimestamp: `${tge + 60n}n`, vestingEndTimestamp: `${tge + 240n}n`,
    }};
    state.schedule = {tge: tge.toString(), cliff: (tge + 60n).toString(), end: (tge + 240n).toString()};
    save();
  }
  const addresses = deploy("ignition/modules/PresaleV2.ts", runId, state.parameters);
  const presale = at("PresaleV2", addresses["PresaleV2Module#PresaleV2"]);
  const vesting = at("PresaleVesting", addresses["PresaleV2Module#PresaleVesting"]);
  state.addresses = {...state.addresses, presale: presale.address, vesting: vesting.address};
  save();
  if (!state.phases.registered) {
    check("same_historical_source", await read(vesting, "previousPresale"), getAddress(legacy.address));
    check("fixed_historical_cap", await read(vesting, "legacyAllocationCap"), parseEther("350"));
    check("fixed_snapshot_block", await read(vesting, "legacySnapshotBlock"), BigInt(state.snapshot.blockNumber));
    check("fifth_only_from_deployment", await read(presale, "currentRoundIndex"), 5);
    await write("authorize_unified_vesting", sugar, "grantRole", [await read(sugar, "TRANSFER_ROLE"), vesting.address]);
    await checkRevert("historical_round_cannot_restart", presale, "startRound", [1, parseEther("0.08")], admin, "Historical round");
    await checkRevert("unsealed_import_rejected", vesting, "importLegacyAllocations", [[state.buyers.A]], admin, "Seal snapshot first");
    await checkRevert("incomplete_snapshot_rejected", vesting, "sealLegacySnapshot", [], admin, "Snapshot incomplete");
    await manage("register");
    await manage("seal");
    check("snapshot_gross_registered", await read(vesting, "totalSnapshotRegistered"), parseEther("350"));
    check("snapshot_is_sealed", await read(vesting, "legacySnapshotSealed"), true);
    check("existing_buyer_frozen_at_200", (await read(vesting, "legacySnapshot", [state.buyers.A]))[0], parseEther("200"));
    await checkRevert("snapshot_cannot_be_rewritten", vesting, "registerLegacySnapshot", [[{beneficiary: state.buyers.A, amount: parseEther("201"), alreadyClaimed: 0n}]], admin, "Snapshot sealed");
    await checkRevert("post_cutoff_buyer_cannot_migrate", vesting, "migrateLegacyTokens", [], admin, "Not in snapshot");
    state.phases.registered = true;
    save();
  }
  if (!state.phases.purchased) {
    await write("fund_fifth_round_inventory", sugar, "transfer", [presale.address, parseEther("50000000")]);
    await write("mint_test_usdt_B", usdt, "mint", [state.buyers.B, parseUnits("75", 6)]);
    await write("approve_fifth_usdt_B", usdt, "approve", [presale.address, parseUnits("75", 6)], buyers.B);
    await write("approve_fifth_usdc_C", usdc, "approve", [presale.address, parseUnits("75", 6)], buyers.C);
    await write("enable_fifth_round", presale, "startRound", [5, parseEther("0.75")]);
    const ethReceipt = await write("buy_fifth_ETH_A", presale, "buyWithETH", [], buyers.A, parseEther("0.00001"));
    const event = ethReceipt.logs.map((entry) => { try { return decodeEventLog({abi: presale.abi, data: entry.data, topics: entry.topics}); } catch { return null; } })
      .find((entry) => entry?.eventName === "TokensPurchased");
    assert(event);
    state.ethPurchaseTokens = event.args.amount.toString();
    save();
    check("eth_purchase_cost", event.args.cost, parseEther("0.00001"));
    check("eth_purchase_oracle_conversion", event.args.amount,
      parseEther("0.00001") * await read(presale, "getLatestETHPrice", [], {blockNumber: ethReceipt.blockNumber}) / parseEther("0.75"));
    await write("buy_fifth_USDT_B", presale, "buyWithUSDT", [parseUnits("75", 6)], buyers.B);
    await write("buy_fifth_USDC_C", presale, "buyWithUSDC", [parseUnits("75", 6)], buyers.C);
    const added = BigInt(state.ethPurchaseTokens) + parseEther("200");
    check("combined_allocation", await read(vesting, "totalAllocated"), added);
    check("sales_snapshot_not_double_counted", await read(presale, "totalTokensSold"), parseEther("350") + added);
    check("fifth_sold", (await read(presale, "rounds", [5]))[1], added);
    check("usdt_received", await read(usdt, "balanceOf", [presale.address]), parseUnits("75", 6));
    check("usdc_received", await read(usdc, "balanceOf", [presale.address]), parseUnits("75", 6));
    check("eth_received", await publicClient.getBalance({address: presale.address, blockNumber: confirmedBlock}), parseEther("0.00001"));
    check("fifth_custody_is_funded", await read(sugar, "balanceOf", [vesting.address]), added);
    check("purchase_keeps_A_wallet_locked", await read(sugar, "balanceOf", [state.buyers.A]), parseEther("201"));
    check("purchase_keeps_B_wallet_locked", await read(sugar, "balanceOf", [state.buyers.B]), parseEther("50"));
    check("purchase_keeps_C_wallet_locked", await read(sugar, "balanceOf", [state.buyers.C]), parseEther("100"));
    for (const [id, signer] of Object.entries(buyers)) await checkRevert(`before_cliff_claim_${id}_rejected`, vesting, "claim", [], signer, "Nothing to claim");
    state.phases.purchased = true;
    save();
    log(`Three payment methods passed before historical import. TGE ${state.schedule.tge}, cliff ${state.schedule.cliff}, end ${state.schedule.end}`);
  }
  if (!state.phases.imported) {
    await checkRevert("fifth_assets_cannot_back_history", vesting, "importLegacyAllocations", [[state.buyers.A]], admin, "Allocation not funded");
    await write("migrate_partial_legacy_custody_A", sugar, "transfer", [vesting.address, parseEther("160")], buyers.A);
    await write("approve_wallet_migration_B", sugar, "approve", [vesting.address, parseEther("50")], buyers.B);
    await write("migrate_legacy_wallet_B", vesting, "migrateLegacyTokens", [], buyers.B);
    await manage("import");
    await manage("import"); // Resuming skips the already migrated B and already imported A/C.
    await checkRevert("duplicate_import_rejected", vesting, "importLegacyAllocations", [[state.buyers.A]], admin, "Legacy allocation already imported");
    await checkRevert("duplicate_wallet_migration_rejected", vesting, "migrateLegacyTokens", [], buyers.B, "Legacy allocation already imported");
    check("legacy_allocated_350", await read(vesting, "totalLegacyAllocated"), parseEther("350"));
    check("legacy_settled_140", await read(vesting, "totalClaimed"), parseEther("140"));
    const added = BigInt(state.ethPurchaseTokens) + parseEther("200");
    check("combined_remaining_obligation", await read(vesting, "outstandingObligation"), parseEther("210") + added);
    check("combined_custody", await read(sugar, "balanceOf", [vesting.address]), parseEther("210") + added);
    check("history_plus_new_allocations", await read(vesting, "totalAllocated"), parseEther("350") + added);
    check("history_not_double_counted", await read(presale, "totalTokensSold"), parseEther("350") + added);
    check("old_sales_never_paused", (await read(legacy, "rounds", [4]))[3], true);
    await manage("close");
    state.phases.imported = true;
    save();
  }
  if (!state.phases.partialClaimed) {
    const partial = BigInt(state.schedule.cliff) + 60n;
    await waitUntil(partial, "Partial release");
    for (const [id, signer] of Object.entries(buyers)) {
      const receipt = await write(`partial_claim_${id}`, vesting, "claim", [], signer);
      const timestamp = (await publicClient.getBlock({blockNumber: receipt.blockNumber})).timestamp;
      assert(timestamp < BigInt(state.schedule.end), "Partial claim happened after the schedule ended");
      const progress = timestamp - BigInt(state.schedule.cliff);
      const legacy = id === "A" ? parseEther("200") : id === "B" ? parseEther("50") : parseEther("100");
      const prior = id === "A" ? parseEther("40") : id === "C" ? parseEther("100") : 0n;
      const added = id === "A" ? BigInt(state.ethPurchaseTokens) : parseEther("100");
      const legacyVested = legacy * progress / 180n;
      const expected = (legacyVested > prior ? legacyVested : prior) + added * progress / 180n;
      check(`partial_claim_accounting_${id}`, await read(vesting, "claimedAmounts", [signer.account.address], {blockNumber: receipt.blockNumber}), expected);
    }
    state.phases.partialClaimed = true;
    save();
  }
  if (!state.phases.completed) {
    await waitUntil(BigInt(state.schedule.end), "Final release");
    for (const [id, signer] of Object.entries(buyers)) {
      await write(`final_claim_${id}`, vesting, "claim", [], signer);
      const allocation = await read(vesting, "allocations", [signer.account.address]);
      check(`final_claim_fully_settled_${id}`, await read(vesting, "claimedAmounts", [signer.account.address]), allocation);
      check(`final_wallet_matches_${id}`, await read(sugar, "balanceOf", [signer.account.address]), allocation + (id === "A" ? parseEther("1") : 0n));
      await checkRevert(`duplicate_final_claim_${id}_rejected`, vesting, "claim", [], signer, "Nothing to claim");
    }
    check("final_obligation_zero", await read(vesting, "outstandingObligation"), 0n);
    check("final_escrow_balance_zero", await read(sugar, "balanceOf", [vesting.address]), 0n);
    await checkRevert("ended_sale_rejected", presale, "buyWithUSDC", [1n], buyers.C, "Round not open");
    await write("withdraw_test_usdt", presale, "withdrawFunds", [usdt.address]);
    await write("withdraw_test_usdc", presale, "withdrawFunds", [usdc.address]);
    await write("withdraw_test_eth", presale, "withdrawFunds", ["0x0000000000000000000000000000000000000000"]);
    state.phases.completed = true;
    state.status = "passed";
    delete state.lastError;
    state.finishedAt = new Date().toISOString();
    state.finalAdminBalanceWei = (await publicClient.getBalance({address: state.admin})).toString();
    save();
  }
  state.verifications ??= {};
  for (const id of [fixtureId, runId]) {
    if (state.verifications[id]?.status === "verified") continue;
    const result = spawnSync(process.execPath, [join(root, "node_modules", "hardhat", "dist", "src", "cli.js"),
      "ignition", "verify", "--network", "baseSepolia", id], {cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024});
    log(result.stdout || "");
    if (result.status !== 0) throw new Error(redact(result.stderr || "Source verification failed"));
    state.verifications[id] = {status: "verified", completedAt: new Date().toISOString()};
    save();
  }
  delete state.lastError;
  save();
  log(`PASS: ${Object.keys(state.checks).length} recorded checks; report ${reportPath}`);
}

main().catch((error) => {
  state.lastError = redact(error.shortMessage || error.message || "Rehearsal failed");
  save();
  console.error(state.lastError);
  process.exitCode = 1;
});
