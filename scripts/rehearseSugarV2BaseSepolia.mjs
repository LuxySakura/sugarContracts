import assert from "node:assert/strict";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import dotenv from "dotenv";
import {decodeEventLog, getAddress, parseEther, parseUnits, zeroAddress} from "viem";
import {generatePrivateKey} from "viem/accounts";
import {readPresaleSnapshot} from "./exportPresaleSnapshot.mjs";
import {readMigrationSnapshot} from "./exportSugarMigrationSnapshot.mjs";
import {rehearsal} from "./lib/rehearsal.mjs";

const runId = "sugar-v2-base-sepolia-20261021-v2";
const r = rehearsal(runId, ".env.sugar-v2-rehearsal");
const {state, save, log, admin, client, at, read, transaction, write, check, checkRevert, deploy, manage, waitUntil} = r;
const fixtureId = state.fixtureDeploymentId || `${runId}-fixtures`;
const feed = "0x4adc67696ba383f43dd60a9e78f2c97fbbfc7cb1", oldSupply = parseEther("200000000");
async function main() {
  assert.equal(await client.getChainId(), 84532, "This rehearsal only supports Base Sepolia");
  if (process.argv.includes("--status")) { log(r.stringify(state)); return; }
  let keys;
  if (existsSync(r.secretPath)) keys = dotenv.parse(readFileSync(r.secretPath));
  else {
    assert(!state.buyers, "Existing rehearsal wallet keys are missing");
    keys = Object.fromEntries(["A", "B", "C", "D"].map(id => [`BUYER_${id}_PRIVATE_KEY`, generatePrivateKey()]));
    writeFileSync(r.secretPath, Object.entries(keys).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", {mode: 0o600});
  }
  const buyers = Object.fromEntries(["A", "B", "C", "D"].map(id => [id, r.wallet(keys[`BUYER_${id}_PRIVATE_KEY`])]));
  state.admin = admin.account.address;
  state.buyers = Object.fromEntries(Object.entries(buyers).map(([id, w]) => [id, w.account.address]));
  state.startedAt ??= new Date().toISOString();
  state.priceFeed = feed;
  save();
  const fixtures = deploy("ignition/modules/PresaleV2Rehearsal.ts", fixtureId, {PresaleV2RehearsalModule: {priceFeed: feed}});
  const old = at("MockRestrictedSugarCoin", fixtures["PresaleV2RehearsalModule#MockRestrictedSugarCoin"]);
  const legacy = at("Presale", fixtures["PresaleV2RehearsalModule#Presale"]);
  const usdt = at("MockERC20", fixtures["PresaleV2RehearsalModule#USDT"]), usdc = at("MockERC20", fixtures["PresaleV2RehearsalModule#USDC"]);
  state.addresses = {...state.addresses, oldToken: old.address, legacy: legacy.address, usdt: usdt.address, usdc: usdc.address}; save();
  if (!state.phases.history) {
    await write("match_legacy_200m_supply", old, "burn", [parseEther("800000000")]);
    for (const [id, w] of Object.entries(buyers)) {
      await transaction(`fund_${id}`, () => admin.sendTransaction({to: w.account.address, value: parseEther("0.00015")}));
      await write(`mint_usdc_${id}`, usdc, "mint", [w.account.address, parseUnits("1000", 6)]);
      await write(`approve_legacy_${id}`, usdc, "approve", [legacy.address, parseUnits("1000", 6)], w);
    }
    await write("old_inventory", old, "transfer", [legacy.address, parseEther("1000")]);
    await write("authorize_original_presale", old, "grantRole", [await read(old, "TRANSFER_ROLE"), legacy.address]);
    for (const [round, price, id, cost] of [[1, "0.08", "A", "10"], [2, "0.16", "B", "8"], [3, "0.36", "C", "36"], [4, "0.72", "A", "54"]]) {
      await write(`start_old_${round}`, legacy, "startRound", [round, parseEther(price)]);
      await write(`buy_old_${round}`, legacy, "buyWithUSDC", [parseUnits(cost, 6)], buyers[id]);
    }
    await write("ordinary_holder_D", old, "transfer", [state.buyers.D, parseEther("100")]);
    const block = await client.getBlock();
    state.history = await readPresaleSnapshot(client, legacy.address, block.number, {buyers: Object.values(state.buyers)});
    state.snapshot = await readMigrationSnapshot(client, state.history, {holders: [state.admin, ...Object.values(state.buyers), legacy.address]});
    state.snapshotFile = `docs/reports/${runId}-snapshot.json`;
    writeFileSync(state.snapshotFile, JSON.stringify(state.snapshot, null, 2) + "\n");
    writeFileSync(`docs/reports/${runId}-history.json`, JSON.stringify(state.history, null, 2) + "\n");
    check("four_round_history_350", BigInt(state.history.totalTokensSold), parseEther("350"));
    check("complete_old_supply_200m", BigInt(state.snapshot.totalSupply), oldSupply);
    check("old_inventory_is_ordinary_reserve", BigInt(state.snapshot.records.find(e => getAddress(e.beneficiary) === getAddress(legacy.address)).presaleAmount), 0n);
    state.phases.history = true; save();
  }
  if (!state.phases.unavailable) {
    await write("old_owner_unavailable", legacy, "transferOwnership", ["0x000000000000000000000000000000000000dEaD"]);
    await checkRevert("cannot_pause_original_sale", legacy, "pauseRound", [], admin, "OwnableUnauthorizedAccount");
    await write("old_purchase_after_cutoff", legacy, "buyWithUSDC", [parseUnits("0.72", 6)], buyers.A);
    check("old_continues_active", (await read(legacy, "rounds", [4]))[3], true);
    check("old_live_total_351", await read(legacy, "totalTokensSold"), parseEther("351"));
    state.phases.unavailable = true; save();
  }
  if (!state.phases.manualSnapshot) {
    const manualPresale = {records: [{beneficiary: state.buyers.D, amountTokens: "40", reference: state.transactions.ordinary_holder_D.hash}]};
    state.snapshot = await readMigrationSnapshot(client, state.history, {holders: [state.admin, ...Object.values(state.buyers), legacy.address], manualPresale});
    state.snapshotFile = `docs/reports/${runId}-snapshot.json`;
    writeFileSync(state.snapshotFile, JSON.stringify(state.snapshot, null, 2) + "\n");
    writeFileSync(`docs/reports/${runId}-manual-presale.json`, JSON.stringify(manualPresale, null, 2) + "\n");
    writeFileSync(`docs/reports/${runId}-history.json`, JSON.stringify(state.history, null, 2) + "\n");
    state.phases.manualSnapshot = true; save();
  }
  if (!state.parameters) {
    const now = (await client.getBlock()).timestamp, tge = now + 600n;
    state.parameters = {SugarV2Module: {legacyToken: old.address, legacySupplyAtSnapshot: `${oldSupply}n`,
      usdt: usdt.address, usdc: usdc.address, priceFeed: feed, admin: state.admin, legacySnapshot: state.history.legacySnapshot,
      rounds: ["0.08", "0.16", "0.36", "0.72", "0.75"].map((price, i) => ({price: `${parseEther(price)}n`,
        startTime: `${now - BigInt(5 - i) * 3600n}n`, endTime: `${i === 4 ? tge : now - BigInt(4 - i) * 3600n}n`})),
      tgeTimestamp: `${tge}n`, cliffEndTimestamp: `${tge + 60n}n`, vestingEndTimestamp: `${tge + 240n}n`,
    }};
    state.schedule = {tge: tge.toString(), cliff: (tge + 60n).toString(), end: (tge + 240n).toString()}; save();
  }
  const core = deploy("ignition/modules/SugarV2.ts", runId, state.parameters);
  const token = at("SugarCoinV2", core["SugarV2Module#SugarCoinV2"]), migration = at("SugarMigration", core["SugarV2Module#SugarMigration"]);
  const presale = at("PresaleV2", core["SugarV2Module#PresaleV2"]), vesting = at("SugarPresaleVesting", core["SugarV2Module#SugarPresaleVesting"]);
  state.addresses = {...state.addresses, token: token.address, migration: migration.address, presale: presale.address, vesting: vesting.address}; save();
  if (!state.phases.earlyFifth) {
    check("fifth_launch_before_snapshot_sealed", await read(migration, "snapshotSealed"), false);
    await manage("start");
    const receipt = await write("buy_fifth_ETH_A", presale, "buyWithETH", [], buyers.A, parseEther("0.00001"));
    const event = receipt.logs.map(e => { try { return decodeEventLog({abi: presale.abi, data: e.data, topics: e.topics}); } catch { return null; } }).find(e => e?.eventName === "TokensPurchased");
    assert(event); state.ethPurchaseTokens = event.args.amount.toString();
    check("fifth_registered_before_any_history", await read(vesting, "totalPurchased"), event.args.amount);
    check("historical_migration_not_started", await read(migration, "totalMigrated"), 0n);
    state.phases.earlyFifth = true; save();
  }
  if (!state.phases.registered) {
    check("new_fixed_supply_250m", await read(token, "totalSupply"), parseEther("250000000"));
    check("separate_migration_200m_reserve", await read(token, "balanceOf", [migration.address]), oldSupply);
    check("fifth_inventory_less_first_purchase", await read(token, "balanceOf", [presale.address]), parseEther("50000000") - BigInt(state.ethPurchaseTokens));
    check("deployer_keeps_no_new_supply", await read(token, "balanceOf", [state.admin]), 0n);
    check("new_trading_initially_disabled", await read(token, "tradingEnabled"), false);
    check("old_trading_still_disabled", await read(old, "tradingEnabled"), false);
    check("converter_has_no_old_transfer_role", await read(old, "hasRole", [await read(old, "TRANSFER_ROLE"), migration.address]), false);
    check("historical_cap_fixed_at_350", await read(migration, "historicalCap"), parseEther("350"));
    check("fixed_snapshot_block", await read(migration, "legacySnapshotBlock"), BigInt(state.history.blockNumber));
    await checkRevert("cannot_seal_incomplete_snapshot", migration, "sealSnapshot", [], admin, "Snapshot incomplete");
    await checkRevert("cannot_migrate_before_seal", migration, "migrate", [1n], buyers.A, "Seal snapshot first");
    await checkRevert("cannot_restart_history", presale, "startRound", [1, parseEther("0.08")], admin, "Historical round");
    await manage("register"); await manage("register"); await manage("seal");
    check("sealed_full_holder_snapshot", await read(migration, "snapshotSealed"), true);
    check("registered_entire_200m", await read(migration, "totalSnapshotRegistered"), oldSupply);
    check("registered_onchain_plus_manual_390", await read(migration, "totalHistoricalRegistered"), parseEther("390"));
    check("sealed_history_includes_manual_40", await read(migration, "historicalCap"), parseEther("390"));
    check("A_quota_unchanged_after_old_purchase", await read(migration, "entitlement", [state.buyers.A]), parseEther("200"));
    state.phases.registered = true; save();
  }
  if (!state.phases.converted) {
    for (const [id, amount] of [["A", "200"], ["B", "50"], ["C", "100"], ["D", "100"]]) {
      await write(`approve_burn_${id}`, old, "approve", [migration.address, parseEther(amount)], buyers[id]);
    }
    await write("migrate_A_partial", migration, "migrate", [parseEther("80")], buyers.A);
    check("A_partial_locked_80", await read(vesting, "historicalAllocations", [state.buyers.A]), parseEther("80"));
    await write("migrate_A_remainder", migration, "migrate", [parseEther("120")], buyers.A);
    await write("migrate_B", migration, "migrate", [parseEther("50")], buyers.B);
    await write("ordinary_D_exchange", migration, "migrate", [parseEther("100")], buyers.D);
    check("D_ordinary_portion_received_60", await read(token, "balanceOf", [state.buyers.D]), parseEther("60"));
    check("D_manual_presale_locked_40", await read(vesting, "allocations", [state.buyers.D]), parseEther("40"));
    check("A_new_tokens_held_in_escrow", await read(token, "balanceOf", [state.buyers.A]), 0n);
    check("A_old_post_cutoff_coin_remains", await read(old, "balanceOf", [state.buyers.A]), parseEther("1"));
    check("actual_old_supply_burned_350", await read(old, "totalSupply"), oldSupply - parseEther("350"));
    await checkRevert("post_cutoff_coin_has_no_quota", migration, "migrate", [parseEther("1")], buyers.A, "Snapshot quota exceeded");
    await checkRevert("ordinary_conversion_cannot_repeat", migration, "migrate", [1n], buyers.D, "Snapshot quota exceeded");
    await checkRevert("ordinary_coin_still_respects_trading_control", token, "transfer", [state.buyers.A, 1n], buyers.D, "Trading is currently disabled");
    state.phases.converted = true; save();
  }
  if (!state.phases.purchased) {
    await write("mint_fifth_usdt_B", usdt, "mint", [state.buyers.B, parseUnits("75", 6)]);
    await write("approve_fifth_usdt_B", usdt, "approve", [presale.address, parseUnits("75", 6)], buyers.B);
    await write("approve_fifth_usdc_C", usdc, "approve", [presale.address, parseUnits("75", 6)], buyers.C);
    await manage("start");
    const receipt = await write("buy_fifth_ETH_A", presale, "buyWithETH", [], buyers.A, parseEther("0.00001"));
    const event = receipt.logs.map(e => { try { return decodeEventLog({abi: presale.abi, data: e.data, topics: e.topics}); } catch { return null; } }).find(e => e?.eventName === "TokensPurchased");
    assert(event); state.ethPurchaseTokens = event.args.amount.toString(); save();
    check("ETH_oracle_conversion", event.args.amount, parseEther("0.00001") * await read(presale, "getLatestETHPrice", [], {blockNumber: receipt.blockNumber}) / parseEther("0.75"));
    await write("buy_fifth_USDT_B", presale, "buyWithUSDT", [parseUnits("75", 6)], buyers.B);
    await write("buy_fifth_USDC_C", presale, "buyWithUSDC", [parseUnits("75", 6)], buyers.C);
    const added = BigInt(state.ethPurchaseTokens) + parseEther("200");
    check("fifth_live_total", await read(vesting, "totalPurchased"), added);
    check("history_not_double_counted_in_sale", await read(presale, "totalTokensSold"), parseEther("350") + added);
    check("combined_registered_before_late_C", await read(vesting, "totalAllocated"), parseEther("290") + added);
    check("USDT_payment_received", await read(usdt, "balanceOf", [presale.address]), parseUnits("75", 6));
    check("USDC_payment_received", await read(usdc, "balanceOf", [presale.address]), parseUnits("75", 6));
    check("escrow_fully_funded", await read(token, "balanceOf", [vesting.address]), parseEther("290") + added);
    for (const [id, signer] of Object.entries(buyers)) await checkRevert(`no_early_claim_${id}`, vesting, "claim", [], signer, "Nothing to claim");
    state.phases.purchased = true; save();
  }
  if (!state.phases.lateMigration) {
    await waitUntil(BigInt(state.schedule.tge), "TGE");
    await write("migrate_history_C_after_TGE", migration, "migrate", [parseEther("100")], buyers.C);
    check("all_390_history_locked", await read(vesting, "totalHistoricalAllocated"), parseEther("390"));
    check("450_old_coins_actually_burned", await read(old, "totalSupply"), oldSupply - parseEther("450"));
    check("reserve_reduced_only_by_migrations", await read(token, "balanceOf", [migration.address]), oldSupply - parseEther("450"));
    check("C_combined_history_and_fifth_200", await read(vesting, "allocations", [state.buyers.C]), parseEther("200"));
    await checkRevert("still_locked_at_TGE", vesting, "claim", [], buyers.C, "Nothing to claim");
    state.phases.lateMigration = true; save();
  }
  if (!state.phases.partial) {
    await waitUntil(BigInt(state.schedule.cliff) + 60n, "Partial linear release");
    for (const id of ["A", "B", "C", "D"]) {
      const receipt = await write(`partial_claim_${id}`, vesting, "claim", [], buyers[id]);
      const now = (await client.getBlock({blockNumber: receipt.blockNumber})).timestamp;
      assert(now < BigInt(state.schedule.end), "Partial claim occurred after final release");
      const allocation = await read(vesting, "allocations", [state.buyers[id]]);
      check(`partial_linear_math_${id}`, await read(vesting, "claimedAmounts", [state.buyers[id]]), allocation * (now - BigInt(state.schedule.cliff)) / 180n);
    }
    state.phases.partial = true; save();
  }
  if (!state.phases.completed) {
    await waitUntil(BigInt(state.schedule.end), "Final release");
    for (const id of ["A", "B", "C", "D"]) {
      await write(`final_claim_${id}`, vesting, "claim", [], buyers[id]);
      const allocation = await read(vesting, "allocations", [state.buyers[id]]);
      check(`fully_claimed_${id}`, await read(vesting, "claimedAmounts", [state.buyers[id]]), allocation);
      check(`new_wallet_equals_allocation_${id}`, await read(token, "balanceOf", [state.buyers[id]]), allocation + (id === "D" ? parseEther("60") : 0n));
      await checkRevert(`no_duplicate_final_claim_${id}`, vesting, "claim", [], buyers[id], "Nothing to claim");
    }
    check("escrow_final_balance_zero", await read(token, "balanceOf", [vesting.address]), 0n);
    check("outstanding_obligation_zero", await read(vesting, "outstandingObligation"), 0n);
    check("new_supply_still_exactly_250m", await read(token, "totalSupply"), parseEther("250000000"));
    check("mixed_holder_kept_full_exchange", await read(token, "balanceOf", [state.buyers.D]), parseEther("100"));
    check("old_presale_never_paused", (await read(legacy, "rounds", [4]))[3], true);
    await checkRevert("sale_closed_after_end", presale, "buyWithUSDC", [1n], buyers.C, "Round not open");
    for (const payment of [usdt.address, usdc.address, zeroAddress]) await write(`withdraw_${payment}`, presale, "withdrawFunds", [payment]);
    state.phases.completed = true; state.finishedAt = new Date().toISOString(); save();
  }
  for (const id of [fixtureId, runId]) r.verify(id);
  state.status = "passed"; delete state.lastError; save();
  log(`PASS: ${Object.keys(state.checks).length} checks; ${r.reportPath}`);
}
main().catch(error => { state.lastError = r.redact(error.shortMessage || error.message); save(); console.error(state.lastError); process.exitCode = 1; });
