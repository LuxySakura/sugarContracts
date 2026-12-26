import assert from "node:assert/strict";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import dotenv from "dotenv";
import {encodeFunctionData, getAddress, maxUint256, parseEther, parseUnits} from "viem";
import {generatePrivateKey} from "viem/accounts";
import {PRESALE_ROUNDS} from "../config/presale.ts";
import {rehearsal} from "./lib/rehearsal.mjs";

const id = "fifth-round-continuation-base-sepolia-20261115-v1";
const moduleName = "FifthRoundContinuationRehearsal";
const r = rehearsal(id, ".env.fifth-round-continuation-smoke");
const {state, save, client, admin, read, write, check, checkRevert} = r;
const price = parseEther("0.75"), oneSugar = parseEther("1"), cap = parseEther("10");
const payment = parseUnits("0.75", 6);

async function main() {
  assert.equal(await client.getChainId(), 84532, "Base Sepolia only");
  assert((await client.getBalance({address: admin.account.address})) > parseEther("0.001"), "Fund the Base Sepolia test admin");
  if (state.status === "passed") { r.log(r.reportPath); return; }
  const now = (await client.getBlock()).timestamp;
  state.oldCutoff ??= String(now + 360n);
  save();
  const oldCutoff = BigInt(state.oldCutoff);
  const addresses = r.deploy(`ignition/modules/${moduleName}.ts`, id, {[moduleName]: {
    cap: `${cap}n`, cutoff: `${oldCutoff}n`, rounds: PRESALE_ROUNDS.map((round, index) => ({
      price: `${round.price}n`, startTime: `${round.startTime}n`, endTime: `${index === 4 ? oldCutoff : round.endTime}n`,
    })),
  }});
  const at = (name, key = name) => r.at(name, addresses[`${moduleName}#${key}`]);
  const token = at("SugarCoinV2"), oldSale = at("PresaleV2"), next = at("PresaleV2Continuation");
  const vault = at("SugarPresaleVestingUpgradeable", "Vesting"), receipt = at("SugarPresaleReceipt");
  const upgraded = at("SugarPresaleVestingContinuation", "Vesting"), upgrade = at("SugarPresaleVestingContinuation");
  const usdt = at("MockERC20", "USDT"), usdc = at("MockERC20", "USDC");
  const feed = at("MockV3Aggregator");
  if (!existsSync(r.secretPath)) {
    assert(!state.buyer, "Saved test buyer key missing");
    writeFileSync(r.secretPath, `BUYER_PRIVATE_KEY=${generatePrivateKey()}\n`, {mode: 0o600});
  }
  const buyer = r.wallet(dotenv.parse(readFileSync(r.secretPath)).BUYER_PRIVATE_KEY);
  state.buyer = buyer.account.address;
  state.addresses = {oldSale: oldSale.address, continuation: next.address, token: token.address, receipt: receipt.address,
    proxy: vault.address, implementation: upgrade.address, usdt: usdt.address, usdc: usdc.address, priceFeed: feed.address};
  save();

  if (!state.phases.cutover) {
    await r.transaction("fund_buyer", () => admin.sendTransaction({to: state.buyer, value: parseEther("0.0005")}));
    await write("mint_test_usdc", usdc, "mint", [state.buyer, parseUnits("10", 6)]);
    await write("approve_old_sale", usdc, "approve", [oldSale.address, maxUint256], buyer);
    await write("bind_old_sale", vault, "setPresale", [oldSale.address]);
    await write("authorize_vault", token, "setTransferAgent", [vault.address, true]);
    await write("fund_old_sale", token, "transfer", [oldSale.address, cap]);
    await write("open_old_sale", oldSale, "startRound", [5, price]);
    await write("old_sale_purchase", oldSale, "buyWithUSDC", [payment], buyer);
    check("receipt_before_cutover", await read(receipt, "balanceOf", [state.buyer]), oneSugar);
    const activate = encodeFunctionData({abi: upgrade.abi, functionName: "activateContinuation", args: [next.address]});
    await checkRevert("old_sale_must_close_first", vault, "upgradeToAndCall", [upgrade.address, activate], admin, "Close previous presale first");
    await write("pause_old_sale", oldSale, "pauseRound");
    await write("upgrade_and_bind_continuation", vault, "upgradeToAndCall", [upgrade.address, activate]);
    check("same_receipt_address", getAddress(await read(upgraded, "receiptToken")), getAddress(receipt.address));
    check("old_allocation_preserved", await read(upgraded, "roundAllocations", [5, state.buyer]), oneSugar);
    check("proxy_binds_continuation", getAddress(await read(upgraded, "presale")), getAddress(next.address));
    await write("recover_old_inventory", oldSale, "withdrawFunds", [token.address]);
    await write("fund_continuation", token, "transfer", [next.address, cap - oneSugar]);
    await write("open_continuation", next, "startRound", [5, price]);
    const [actualPrice, sold, saleCap, active] = await read(next, "rounds", [5]);
    check("fixed_price", actualPrice, price);
    check("prior_sale_count_included", sold, oneSugar);
    check("shared_cap", saleCap, cap);
    check("opened", active, true);
    check("no_end_timestamp", (await read(next, "roundWindows", [5]))[1], 0n);
    state.phases.cutover = true;
    save();
  }

  if (!state.phases.purchases) {
    await write("mint_test_usdt", usdt, "mint", [state.buyer, parseUnits("10", 6)]);
    await write("approve_continuation_usdt", usdt, "approve", [next.address, maxUint256], buyer);
    await write("approve_continuation_usdc", usdc, "approve", [next.address, maxUint256], buyer);
    await r.waitUntil(oldCutoff + 1n, "Original sale deadline");
    check("open_after_original_cutoff", await read(next, "isRoundOpen"), true);
    check("old_sale_closed", await read(oldSale, "isRoundOpen"), false);
    await checkRevert("schedule_rejected_while_open", upgraded, "setRoundSchedule", [5, oldCutoff, oldCutoff, oldCutoff], admin, "Close presale before scheduling");
    await checkRevert("buyer_cannot_close", next, "pauseRound", [], buyer, "OwnableUnauthorizedAccount");
    await write("continue_with_eth", next, "buyWithETH", [], buyer, parseEther("0.00025"));
    await write("continue_with_usdt", next, "buyWithUSDT", [payment], buyer);
    await write("continue_with_usdc", next, "buyWithUSDC", [payment], buyer);
    check("three_new_tokens", await read(next, "purchasedTokens", [state.buyer]), 3n * oneSugar);
    check("combined_receipts", await read(receipt, "balanceOf", [state.buyer]), 4n * oneSugar);
    check("combined_sold", (await read(next, "rounds", [5]))[1], 4n * oneSugar);
    check("vault_funding", await read(token, "balanceOf", [vault.address]), 4n * oneSugar);
    await checkRevert("combined_cap_enforced", next, "buyWithUSDC", [parseUnits("4.500001", 6)], buyer, "Round cap exceeded");
    await checkRevert("claim_rejected_while_open", upgraded, "claimRound", [5], buyer, "Release schedule not set");
    state.phases.purchases = true;
    save();
  }

  await write("manually_close", next, "pauseRound");
  check("closed_with_inventory_remaining", await read(token, "balanceOf", [next.address]), 6n * oneSugar);
  check("manual_close_disables_purchase", await read(next, "isRoundOpen"), false);
  await checkRevert("cannot_reopen", next, "startRound", [5, price], admin, "Round ended");
  await checkRevert("eth_closed", next, "buyWithETH", [], buyer, "Round not open", 1n);
  await checkRevert("usdt_closed", next, "buyWithUSDT", [payment], buyer, "Round not open");
  await checkRevert("usdc_closed", next, "buyWithUSDC", [payment], buyer, "Round not open");
  const closedAt = await read(next, "saleClosedAt");
  await write("set_unified_release", upgraded, "setRoundSchedule", [5, closedAt, closedAt, closedAt]);
  await write("claim_all_round_five", upgraded, "claimRound", [5], buyer);
  check("combined_sugar_delivered", await read(token, "balanceOf", [state.buyer]), 4n * oneSugar);
  check("receipts_burned", await read(receipt, "balanceOf", [state.buyer]), 0n);
  check("round_five_fully_claimed", await read(upgraded, "roundClaimed", [5, state.buyer]), 4n * oneSugar);
  state.status = "passed";
  save();
  r.log(r.reportPath);
}

main().catch(error => { r.log(error.shortMessage || error.message); process.exitCode = 1; });
