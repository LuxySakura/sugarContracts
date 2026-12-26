import assert from "node:assert/strict";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import dotenv from "dotenv";
import {encodeFunctionData, getAddress, parseEther, parseUnits, zeroAddress} from "viem";
import {generatePrivateKey} from "viem/accounts";
import {PRESALE_ROUNDS} from "../config/presale.ts";
import {rehearsal} from "./lib/rehearsal.mjs";

const runId = "round-vesting-base-sepolia-20261022-v1";
const r = rehearsal(runId, ".env.round-vesting-smoke");
const {state, save, admin, client, at, read, write, check, checkRevert} = r;
const cap = parseEther("5000");
const config = JSON.parse(readFileSync("config/fifth-round.base-sepolia.json", "utf8"));
const moduleKey = "RoundVestingModule";

function deploySale(id, end, start) {
  return r.deploy("ignition/modules/FifthRound.ts", id, {FifthRoundModule: {
    admin: admin.account.address, usdt: config.usdt, usdc: config.usdc, priceFeed: config.priceFeed,
    fifthRoundCap: `${cap}n`, maxEthPriceAge: "3600n", vestingAddress: zeroAddress,
    rounds: PRESALE_ROUNDS.map((round, i) => ({price: `${round.price}n`,
      startTime: `${i === 4 ? start : round.startTime}n`, endTime: `${i === 4 ? end : round.endTime}n`})),
  }});
}
function deployVault(id, token, end) {
  return r.deploy("ignition/modules/RoundVesting.ts", id, {[moduleKey]: {
    token, admin: admin.account.address, tgeTimestamp: `${end}n`, fifthRoundCap: `${cap}n`,
  }});
}
async function bind(prefix, token, sale, vault) {
  await write(`${prefix}_bind_sale`, sale, "setVesting", [vault.address]);
  await write(`${prefix}_bind_vault`, vault, "setPresale", [sale.address]);
  await write(`${prefix}_authorize_claims`, token, "setTransferAgent", [vault.address, true]);
  await write(`${prefix}_open_sale`, sale, "startRound", [5, parseEther("0.75")]);
}

async function main() {
  assert.equal(await client.getChainId(), 84532, "Base Sepolia only");
  state.startedAt ??= new Date().toISOString();
  state.admin = admin.account.address;
  state.saleEnd ??= String((await client.getBlock()).timestamp + 360n);
  state.saleStart ??= String((await client.getBlock()).timestamp - 1n);
  save();
  const end = BigInt(state.saleEnd), start = BigInt(state.saleStart);
  const saleAddresses = deploySale(`${runId}-sale`, end, start);
  const token = at("SugarCoinV2", saleAddresses["FifthRoundModule#SugarCoinV2"]);
  const sale = at("PresaleV2", saleAddresses["FifthRoundModule#PresaleV2"]);
  const vaultAddresses = deployVault(`${runId}-vault`, token.address, end);
  const vault = at("SugarPresaleVestingUpgradeable", vaultAddresses[`${moduleKey}#Vesting`]);
  const receipt = at("SugarPresaleReceipt", vaultAddresses[`${moduleKey}#SugarPresaleReceipt`]);
  const fixtures = r.deploy("ignition/modules/RoundVestingTestFixtures.ts", `${runId}-fixtures`, {
    RoundVestingTestFixturesModule: {token: token.address, vesting: vault.address},
  });
  const source = at("MockRoundHistoricalSource", fixtures["RoundVestingTestFixturesModule#MockRoundHistoricalSource"]);
  const upgrade = at("MockSugarVestingUpgrade", fixtures["RoundVestingTestFixturesModule#MockSugarVestingUpgrade"]);
  const usdt = at("MockERC20", config.usdt), usdc = at("MockERC20", config.usdc);
  state.addresses = {token: token.address, presale: sale.address, proxy: vault.address,
    initialImplementation: vaultAddresses[`${moduleKey}#SugarPresaleVestingUpgradeable`], receipt: receipt.address,
    syntheticHistoricalSource: source.address, testUpgradeImplementation: upgrade.address}; save();
  let key;
  if (existsSync(r.secretPath)) key = dotenv.parse(readFileSync(r.secretPath)).BUYER_PRIVATE_KEY;
  else { assert(!state.buyer, "Saved test buyer key missing"); key = generatePrivateKey(); writeFileSync(r.secretPath, `BUYER_PRIVATE_KEY=${key}\n`, {mode: 0o600}); }
  const buyer = r.wallet(key); state.buyer = buyer.account.address; save();

  if (!state.phases.purchases) {
    await bind("short", token, sale, vault);
    await r.transaction("fund_buyer", () => admin.sendTransaction({to: state.buyer, value: parseEther("0.0002")}));
    for (const [symbol, stable] of [["USDT", usdt], ["USDC", usdc]]) {
      await write(`mint_${symbol}`, stable, "mint", [state.buyer, parseUnits("10", 6)]);
      await write(`approve_${symbol}`, stable, "approve", [sale.address, parseUnits("10", 6)], buyer);
    }
    await write("buy_ETH", sale, "buyWithETH", [], buyer, parseEther("0.000001"));
    await write("buy_USDT", sale, "buyWithUSDT", [parseUnits("0.75", 6)], buyer);
    await write("buy_USDC", sale, "buyWithUSDC", [parseUnits("0.75", 6)], buyer);
    state.fifthPurchased = String(await read(sale, "purchasedTokens", [state.buyer])); save();
    check("three_currency_fifth_allocation", await read(vault, "roundAllocations", [5, state.buyer]), BigInt(state.fifthPurchased));
    check("pending_fifth_receipt", await read(receipt, "balanceOf", [state.buyer]), BigInt(state.fifthPurchased));
    await write("bind_synthetic_history", vault, "setHistoricalSource", [source.address]);
    await write("fund_synthetic_history", token, "transfer", [source.address, parseEther("1000")]);
    for (let round = 1; round <= 4; round++) {
      await write(`synthetic_history_${round}`, source, "settle", [state.buyer, round, parseEther(String(round * 10))]);
      check(`historical_round_${round}`, await read(vault, "roundAllocations", [round, state.buyer]), parseEther(String(round * 10)));
    }
    await checkRevert("historical_replay_rejected", source, "settle", [state.buyer, 3, 1n], admin, "already registered");
    await checkRevert("pending_round_claim_rejected", vault, "claimRound", [5], buyer, "Release schedule not set");
    check("pending_total_claimable_zero", await read(vault, "claimableAmount", [state.buyer]), 0n);
    check("old_rights_plus_new_receipts", await read(receipt, "totalSupply"), parseEther("100") + BigInt(state.fifthPurchased));
    await write("schedule_round_1", vault, "setRoundSchedule", [1, end, end, end]);
    await write("schedule_round_2", vault, "setRoundSchedule", [2, end, end, end + 120n]);
    await write("schedule_round_4", vault, "setRoundSchedule", [4, end, end + 20n, end + 120n]);
    await write("schedule_round_5", vault, "setRoundSchedule", [5, end, end + 10n, end + 130n]);
    await checkRevert("cannot_change_configured_round", vault, "setRoundSchedule", [1, end, end, end + 1n], admin, "already set");
    state.phases.purchases = true; save();
  }
  if (!state.phases.partialClaim) {
    await r.waitUntil(end + 40n, "partial round release");
    const tx = await write("partial_claim_all", vault, "claim", [], buyer);
    const timestamp = (await client.getBlock({blockNumber: tx.blockNumber})).timestamp;
    let expected = 0n;
    for (const round of [1, 2, 4, 5]) {
      const amount = await read(vault, "roundAllocations", [round, state.buyer]);
      const [, releaseStart, releaseEnd] = await read(vault, "roundSchedules", [round]);
      const unlocked = timestamp >= releaseEnd ? amount : timestamp <= releaseStart ? 0n : amount * (timestamp - releaseStart) / (releaseEnd - releaseStart);
      check(`partial_claim_round_${round}`, await read(vault, "roundClaimed", [round, state.buyer]), unlocked);
      expected += unlocked;
    }
    check("pending_round_three_untouched", await read(vault, "roundClaimed", [3, state.buyer]), 0n);
    check("partial_real_tokens_delivered", await read(token, "balanceOf", [state.buyer]), expected);
    state.phases.partialClaim = true; save();
  }
  if (!state.phases.upgrade) {
    state.upgradeSnapshot ??= {receiptSupply: String(await read(receipt, "totalSupply")),
      allocated: String(await read(vault, "totalAllocated")), claimed: String(await read(vault, "totalClaimed")),
      balance: String(await read(token, "balanceOf", [vault.address]))}; save();
    await checkRevert("buyer_cannot_upgrade", vault, "upgradeToAndCall", [upgrade.address, "0x"], buyer, "OwnableUnauthorizedAccount");
    const initialization = encodeFunctionData({abi: upgrade.abi, functionName: "initializeV2", args: [42n]});
    await write("upgrade_proxy", vault, "upgradeToAndCall", [upgrade.address, initialization]);
    const upgraded = at("MockSugarVestingUpgrade", vault.address);
    check("upgrade_marker", await read(upgraded, "upgradeMarker"), 42n);
    check("proxy_receipt_address_preserved", getAddress(await read(upgraded, "receiptToken")), getAddress(receipt.address));
    check("receipt_issuer_is_stable_proxy", getAddress(await read(receipt, "issuer")), getAddress(vault.address));
    check("receipt_supply_preserved", await read(receipt, "totalSupply"), BigInt(state.upgradeSnapshot.receiptSupply));
    check("allocations_preserved", await read(upgraded, "totalAllocated"), BigInt(state.upgradeSnapshot.allocated));
    check("claim_records_preserved", await read(upgraded, "totalClaimed"), BigInt(state.upgradeSnapshot.claimed));
    check("proxy_assets_preserved", await read(token, "balanceOf", [vault.address]), BigInt(state.upgradeSnapshot.balance));
    check("pending_round_preserved", (await read(upgraded, "roundSchedules", [3]))[3], false);
    await checkRevert("replay_still_rejected_after_upgrade", source, "settle", [state.buyer, 3, 1n], admin, "already registered");
    state.phases.upgrade = true; save();
  }
  if (!state.phases.finalClaim) {
    await r.waitUntil(end + 130n, "final round release");
    await checkRevert("pending_round_three_still_closed", vault, "claimRound", [3], buyer, "Release schedule not set");
    await write("late_schedule_round_3", vault, "setRoundSchedule", [3, end, end, end]);
    await write("claim_round_3", vault, "claimRound", [3], buyer);
    await write("final_claim_all", vault, "claim", [], buyer);
    check("all_real_tokens_delivered", await read(token, "balanceOf", [state.buyer]), parseEther("100") + BigInt(state.fifthPurchased));
    check("all_receipts_redeemed", await read(receipt, "totalSupply"), 0n);
    check("no_remaining_obligation", await read(vault, "outstandingObligation"), 0n);
    check("real_token_trading_separate", await read(token, "tradingEnabled"), false);
    await checkRevert("repeat_claim_rejected", vault, "claim", [], buyer, "Nothing to claim");
    state.phases.finalClaim = true; save();
  }
  if (!state.phases.frontend) {
    const frontEnd = 1800680400n, frontStart = PRESALE_ROUNDS[4].startTime;
    const frontSaleAddresses = deploySale(`${runId}-frontend-sale`, frontEnd, frontStart);
    const frontToken = at("SugarCoinV2", frontSaleAddresses["FifthRoundModule#SugarCoinV2"]);
    const frontSale = at("PresaleV2", frontSaleAddresses["FifthRoundModule#PresaleV2"]);
    const frontVaultAddresses = deployVault(`${runId}-frontend-vault`, frontToken.address, frontEnd);
    const frontVault = at("SugarPresaleVestingUpgradeable", frontVaultAddresses[`${moduleKey}#Vesting`]);
    const frontReceipt = at("SugarPresaleReceipt", frontVaultAddresses[`${moduleKey}#SugarPresaleReceipt`]);
    await bind("frontend", frontToken, frontSale, frontVault);
    for (const [symbol, stable] of [["USDT", usdt], ["USDC", usdc]]) await write(`frontend_mint_${symbol}`, stable, "mint", [state.admin, parseUnits("10000", 6)]);
    await write("frontend_approve_USDC", usdc, "approve", [frontSale.address, parseUnits("0.75", 6)]);
    await write("frontend_buy_USDC", frontSale, "buyWithUSDC", [parseUnits("0.75", 6)]);
    check("frontend_receipt_delivered", await read(frontReceipt, "balanceOf", [state.admin]), parseEther("1"));
    check("frontend_open", await read(frontSale, "isRoundOpen"), true);
    check("frontend_pending_round_five", (await read(frontVault, "roundSchedules", [5]))[3], false);
    check("frontend_no_real_historical_source", await read(frontVault, "historicalSource"), zeroAddress);
    state.frontend = {chainId: 84532, network: "Base Sepolia", token: frontToken.address, presale: frontSale.address,
      vesting: frontVault.address, receipt: frontReceipt.address,
      implementation: frontVaultAddresses[`${moduleKey}#SugarPresaleVestingUpgradeable`],
      usdt: config.usdt, usdc: config.usdc, priceFeed: config.priceFeed, admin: state.admin,
      presaleMaxStage: 5, fifthCapTokens: "5000", priceUsd: "0.75", endTimestamp: "1800680400",
      endNewYorkExclusive: "2027-01-23T00:00:00-05:00", isOpen: true, allRoundSchedulesPending: true,
      note: "Fresh frontend environment. No actual historical buyers imported. Test payment tokens only."};
    state.phases.frontend = true; save();
  }
  writeFileSync("docs/frontend/round-vesting.base-sepolia.json", JSON.stringify(state.frontend, null, 2) + "\n");
  for (const name of ["SugarPresaleVestingUpgradeable", "SugarPresaleReceipt"]) {
    writeFileSync(`docs/frontend/${name}.abi.json`, JSON.stringify(at(name, zeroAddress).abi, null, 2) + "\n");
  }
  for (const id of Object.keys(state.deployments)) r.verify(id);
  for (const [label, receiptAddress, proxyAddress] of [["short", receipt.address, vault.address], ["frontend", state.frontend.receipt, state.frontend.vesting]]) {
    state.verifications ??= {};
    if (state.verifications[`receipt_${label}`]) continue;
    // Internal CREATE receipts are verified separately from Ignition deployment futures.
    r.command(["node_modules/hardhat/dist/src/cli.js", "verify", "--network", "baseSepolia",
      "--contract", "contracts/SugarPresaleReceipt.sol:SugarPresaleReceipt", receiptAddress, proxyAddress]);
    state.verifications[`receipt_${label}`] = {status: "verified"}; save();
  }
  state.frontend.sourceVerified = true;
  writeFileSync("docs/frontend/round-vesting.base-sepolia.json", JSON.stringify(state.frontend, null, 2) + "\n");
  state.status = "passed"; state.finishedAt = new Date().toISOString(); delete state.lastError; save();
  r.log(`PASS: ${Object.keys(state.checks).length} checks. Fresh frontend proxy: ${state.frontend.vesting}`);
}
main().catch(error => { state.lastError = r.redact(error.shortMessage || error.message); save(); console.error(state.lastError); process.exitCode = 1; });
