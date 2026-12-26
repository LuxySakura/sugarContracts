import assert from "node:assert/strict";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import dotenv from "dotenv";
import {decodeEventLog, parseEther, parseUnits} from "viem";
import {generatePrivateKey} from "viem/accounts";
import {rehearsal} from "./lib/rehearsal.mjs";

const deploymentId = "sugar-fifth-round-base-sepolia-v1", receiverId = `${deploymentId}-receiver`;
const r = rehearsal("fifth-round-base-sepolia-20261021", ".env.fifth-round-smoke");
const {state, save, admin, client, at, read, write, check, checkRevert} = r;
async function main() {
  assert.equal(await client.getChainId(), 84532, "Base Sepolia only");
  const addresses = JSON.parse(readFileSync(`ignition/deployments/${deploymentId}/deployed_addresses.json`, "utf8"));
  const parameters = JSON.parse(readFileSync("ignition/parameters/fifth-round.base-sepolia.json5", "utf8")).FifthRoundModule;
  const token = at("SugarCoinV2", addresses["FifthRoundModule#SugarCoinV2"]), presale = at("PresaleV2", addresses["FifthRoundModule#PresaleV2"]);
  const usdt = at("MockERC20", parameters.usdt), usdc = at("MockERC20", parameters.usdc);
  state.startedAt ??= new Date().toISOString();
  state.addresses = {token: token.address, presale: presale.address, usdt: usdt.address, usdc: usdc.address, priceFeed: parameters.priceFeed};
  state.admin = admin.account.address;
  save();
  if (!state.phases.receiver) {
    check("testnet_supply_200m_plus_5000", await read(token, "totalSupply"), parseEther("200005000"));
    check("fifth_quota_5000", (await read(presale, "rounds", [5]))[2], parseEther("5000"));
    check("New_York_cutoff_2027_01_23", (await read(presale, "roundWindows", [5]))[1], 1800680400n);
    check("no_legacy_dependency", await read(presale, "previousPresale"), "0x0000000000000000000000000000000000000000");
    check("initially_disabled", await read(presale, "isRoundOpen"), false);
    await checkRevert("cannot_open_without_receiver", presale, "startRound", [5, parseEther("0.75")], admin, "Bind vesting first");
    const receiver = r.deploy("ignition/modules/FifthRoundTestReceiver.ts", receiverId, {FifthRoundTestReceiverModule: {
      token: token.address, presale: presale.address,
    }});
    state.receiver = receiver["FifthRoundTestReceiverModule#PresaleVesting"];
    check("fifth_open_for_frontend", await read(presale, "isRoundOpen"), true);
    state.phases.receiver = true; save();
  }
  const vesting = at("PresaleVesting", state.receiver);
  state.addresses.vesting = vesting.address; save();
  if (!state.phases.payments) {
    let key;
    if (existsSync(r.secretPath)) key = dotenv.parse(readFileSync(r.secretPath)).BUYER_PRIVATE_KEY;
    else { assert(!state.buyer, "Saved test buyer key is missing"); key = generatePrivateKey(); writeFileSync(r.secretPath, `BUYER_PRIVATE_KEY=${key}\n`, {mode: 0o600}); }
    const buyer = r.wallet(key); state.buyer = buyer.account.address; save();
    await r.transaction("fund_test_buyer", () => admin.sendTransaction({to: state.buyer, value: parseEther("0.0001")}));
    for (const [symbol, payment] of [["USDT", usdt], ["USDC", usdc]]) {
      await write(`mint_buyer_${symbol}`, payment, "mint", [state.buyer, parseUnits("100", 6)]);
      await write(`approve_${symbol}`, payment, "approve", [presale.address, parseUnits("100", 6)], buyer);
      // The configured frontend test wallet also has test payment assets.
      await write(`mint_frontend_${symbol}`, payment, "mint", [state.admin, parseUnits("10000", 6)]);
    }
    await checkRevert("historical_round_not_available", presale, "startRound", [4, parseEther("0.72")], admin, "Historical round");
    const receipt = await write("purchase_ETH", presale, "buyWithETH", [], buyer, parseEther("0.00001"));
    const event = receipt.logs.map(e => { try { return decodeEventLog({abi: presale.abi, data: e.data, topics: e.topics}); } catch { return null; } }).find(e => e?.eventName === "TokensPurchased");
    assert(event); state.ethTokens = event.args.amount.toString(); save();
    check("ETH_oracle_price", event.args.amount, parseEther("0.00001") * await read(presale, "getLatestETHPrice", [], {blockNumber: receipt.blockNumber}) / parseEther("0.75"));
    await write("purchase_USDT", presale, "buyWithUSDT", [parseUnits("0.75", 6)], buyer);
    await write("purchase_USDC", presale, "buyWithUSDC", [parseUnits("0.75", 6)], buyer);
    const bought = BigInt(state.ethTokens) + parseEther("2");
    check("three_payments_counted_once", await read(presale, "purchasedTokens", [state.buyer]), bought);
    check("same_sale_total", await read(presale, "totalTokensSold"), bought);
    check("receiver_allocation_funded", await read(vesting, "allocations", [state.buyer]), bought);
    check("receiver_balance", await read(token, "balanceOf", [vesting.address]), bought);
    check("buyer_tokens_remain_escrowed", await read(token, "balanceOf", [state.buyer]), 0n);
    check("USDT_received", await read(usdt, "balanceOf", [presale.address]), parseUnits("0.75", 6));
    check("USDC_received", await read(usdc, "balanceOf", [presale.address]), parseUnits("0.75", 6));
    await checkRevert("no_early_claim", vesting, "claim", [], buyer, "Nothing to claim");
    await write("pause_for_check", presale, "pauseRound");
    await checkRevert("paused_purchase_rejected", presale, "buyWithUSDC", [1n], buyer, "Round not open");
    await write("reopen_for_frontend", presale, "startRound", [5, parseEther("0.75")]);
    check("left_open_for_frontend", await read(presale, "isRoundOpen"), true);
    state.remainingTokens = (parseEther("5000") - bought).toString();
    state.phases.payments = true; save();
  }
  for (const id of [deploymentId, receiverId, "sugar-v2-base-sepolia-20261021-v1-fixtures"]) r.verify(id);
  const frontend = {chainId: 84532, network: "Base Sepolia", ...state.addresses,
    presaleMaxStage: 5, currentStage: 5, priceUsd: "0.75", fifthCapTokens: "5000", totalSupplyTokens: "200005000",
    startTimestamp: "1782014400", endTimestamp: "1800680400", endNewYorkExclusive: "2027-01-23T00:00:00-05:00",
    stablecoinDecimals: 6, tokenDecimals: 18, isOpen: await read(presale, "isRoundOpen"),
    note: "The receiver is a testnet integration fixture. Mainnet and final migration/vesting are not deployed."};
  mkdirSync("docs/frontend", {recursive: true});
  writeFileSync("docs/frontend/fifth-round.base-sepolia.json", JSON.stringify(frontend, null, 2) + "\n");
  for (const [name, contract] of [["PresaleV2", presale], ["SugarCoinV2", token], ["MockERC20", usdc], ["PresaleVesting", vesting]]) {
    writeFileSync(`docs/frontend/${name}.abi.json`, JSON.stringify(contract.abi, null, 2) + "\n");
  }
  state.status = "passed"; state.finishedAt = new Date().toISOString(); delete state.lastError; save();
  r.log(`PASS: ${Object.keys(state.checks).length} Base Sepolia checks; frontend config and ABI exported`);
}
main().catch(error => { state.lastError = r.redact(error.shortMessage || error.message); save(); console.error(state.lastError); process.exitCode = 1; });
