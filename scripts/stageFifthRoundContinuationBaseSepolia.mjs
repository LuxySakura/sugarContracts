import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {encodeFunctionData, getAddress, parseEther} from "viem";
import {rehearsal} from "./lib/rehearsal.mjs";

const id = "fifth-round-continuation-base-sepolia-frontend-v1";
const moduleName = "FifthRoundContinuationModule";
const r = rehearsal(id, ".env.fifth-round-continuation-frontend");
const {admin, client, state, save, at, read, write, check} = r;
const price = parseEther("0.75");

async function main() {
  const action = process.argv[2] ?? "deploy";
  assert(["deploy", "close"].includes(action), "Expected deploy or close");
  assert.equal(await client.getChainId(), 84532, "Base Sepolia only");
  const readLatest = (contract, name, args = []) => client.readContract({...contract, functionName: name, args});
  if (action === "close") {
    assert(state.status === "open" || state.status === "closed", "Frontend continuation has not been opened");
    const sale = at("PresaleV2Continuation", state.addresses.presale);
    assert.equal(await readLatest(sale, "owner"), getAddress(admin.account.address));
    if (state.transactions.close_continuation || await readLatest(sale, "saleClosedAt") === 0n) {
      await write("close_continuation", sale, "pauseRound");
    }
    check("manually_closed", await readLatest(sale, "isRoundOpen"), false);
    state.status = "closed";
    save();
    return;
  }
  if (state.status === "open" || state.status === "closed") { r.log(r.reportPath); return; }

  const config = JSON.parse(readFileSync("docs/frontend/round-vesting.base-sepolia.json", "utf8"));
  const previous = at("PresaleV2", config.presale);
  const token = at("SugarCoinV2", config.token);
  const vault = at("SugarPresaleVestingUpgradeable", config.vesting);
  const owner = getAddress(admin.account.address);
  for (const contract of [previous, token, vault]) assert.equal(await readLatest(contract, "owner"), owner);
  assert.equal(await readLatest(previous, "saleToken"), getAddress(token.address));
  assert.equal(await readLatest(previous, "vesting"), getAddress(vault.address));
  assert.equal(await readLatest(vault, "receiptToken"), getAddress(config.receipt));
  assert(!(await readLatest(vault, "roundSchedules", [5]))[3], "Round five already has a release plan");
  assert(!await readLatest(token, "paused"), "Test SUGAR transfers are paused");
  assert(await readLatest(token, "transferAgents", [vault.address]), "Vesting needs SUGAR transfer authorization");
  if (!state.transactions.recover_inventory) {
    const [, sold, cap] = await readLatest(previous, "rounds", [5]);
    assert(sold < cap, "Round five has no inventory remaining");
    assert(await readLatest(token, "balanceOf", [previous.address]) >= cap - sold, "Previous presale inventory is short");
  }

  const addresses = r.deploy("ignition/modules/FifthRoundContinuation.ts", id, {
    [moduleName]: {previousPresale: previous.address},
  });
  const sale = at("PresaleV2Continuation", addresses[`${moduleName}#PresaleV2Continuation`]);
  const upgraded = at("SugarPresaleVestingContinuation", vault.address);
  const implementation = addresses[`${moduleName}#SugarPresaleVestingContinuation`];
  if (!state.transactions.upgrade_and_switch) assert.equal(await readLatest(vault, "presale"), getAddress(previous.address));
  state.addresses = {previousPresale: previous.address, presale: sale.address, token: token.address,
    vesting: vault.address, receipt: config.receipt, implementation, usdt: config.usdt, usdc: config.usdc, priceFeed: config.priceFeed};
  save();

  if (state.transactions.pause_previous || await readLatest(previous, "isRoundOpen")) {
    await write("pause_previous", previous, "pauseRound");
  }
  const [oldPrice, sold, cap] = await read(previous, "rounds", [5]);
  assert.equal(oldPrice, price);
  assert(sold < cap, "Round five has no inventory remaining");
  assert.equal(await read(vault, "roundTotalAllocated", [5]), sold);
  const remaining = cap - sold;
  if (!state.transactions.fund_continuation) {
    const inventory = await read(token, "balanceOf", [previous.address]);
    assert(state.transactions.recover_inventory || inventory >= remaining, "Previous presale inventory is short");
    await write("recover_inventory", previous, "withdrawFunds", [token.address]);
  }
  const activation = encodeFunctionData({abi: upgraded.abi, functionName: "activateContinuation", args: [sale.address]});
  await write("upgrade_and_switch", vault, "upgradeToAndCall", [implementation, activation]);
  await write("fund_continuation", token, "transfer", [sale.address, remaining]);
  await write("start_continuation", sale, "startRound", [5, price]);

  check("same_receipt", await read(upgraded, "receiptToken"), getAddress(config.receipt));
  check("same_allocations", await read(upgraded, "roundTotalAllocated", [5]), sold);
  check("previous_closed", await read(previous, "isRoundOpen"), false);
  check("no_deadline", (await read(sale, "roundWindows", [5]))[1], 0n);
  check("continuation_open", await read(sale, "isRoundOpen"), true);
  check("inventory", await read(token, "balanceOf", [sale.address]), remaining);
  state.price = "0.75";
  state.status = "open";
  save();
  r.log(r.reportPath);
}

main().catch(error => { r.log(error.shortMessage || error.message); process.exitCode = 1; });
