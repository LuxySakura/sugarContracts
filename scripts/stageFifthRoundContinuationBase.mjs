import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {network} from "hardhat";
import {custom, encodeDeployData, encodeFunctionData, formatEther, getAddress, parseEther} from "viem";
import {rehearsal} from "./lib/rehearsal.mjs";

const id = "fifth-round-continuation-base-v1";
const connection = await network.connect("base");
const transport = custom({request: args => connection.provider.request(args)}, {retryCount: 0});
const r = rehearsal(id, ".env.fifth-round-continuation-base", "base", transport);
const {admin, client, state, save, at, read, write, check} = r;
const config = JSON.parse(readFileSync("docs/frontend/round-vesting.base.json", "utf8"));
const price = parseEther("0.75");
const cap = parseEther("50000000");
const previous = at("PresaleV2", config.presale);
const token = at("SugarCoinV2", config.token);
const vault = at("SugarPresaleVestingUpgradeable", config.vesting);
const receipt = at("SugarPresaleReceipt", config.receipt);
const owner = getAddress(admin.account.address);
const call = (contract, functionName, args = []) => ({...contract, functionName, args});
const latest = (contract, functionName, args = []) => client.readContract(call(contract, functionName, args));

async function deployContract(name, args) {
  const {abi, bytecode} = JSON.parse(readFileSync(`artifacts/contracts/${name}.sol/${name}.json`, "utf8"));
  const tx = await r.transaction(`deploy_${name}`, async () => {
    const data = encodeDeployData({abi, bytecode, args});
    // The balance override is confined to the gas estimate. Base checks the real balance at submission.
    const gas = await client.estimateGas({account: owner, data, stateOverride: [{address: owner, balance: parseEther("1")}]});
    return admin.deployContract({abi, bytecode, args, gas});
  });
  assert(tx.contractAddress, `${name} deployment returned no address`);
  return getAddress(tx.contractAddress);
}

async function inspect() {
  const blockNumber = await client.getBlockNumber();
  const [saleOwner, tokenOwner, vaultOwner, saleToken, saleVault, boundSale, vaultToken, vaultReceipt, issuer,
    round, open, inventory, schedule, allocated, obligation, receiptSupply, backing, paused, transferAgent,
    usdt, usdc, feed] = await client.multicall({blockNumber, allowFailure: false, contracts: [
    call(previous, "owner"), call(token, "owner"), call(vault, "owner"), call(previous, "saleToken"),
    call(previous, "vesting"), call(vault, "presale"), call(vault, "vestingToken"), call(vault, "receiptToken"),
    call(receipt, "issuer"), call(previous, "rounds", [5]), call(previous, "isRoundOpen"),
    call(token, "balanceOf", [previous.address]), call(vault, "roundSchedules", [5]),
    call(vault, "roundTotalAllocated", [5]), call(vault, "outstandingObligation"), call(receipt, "totalSupply"),
    call(token, "balanceOf", [vault.address]), call(token, "paused"), call(token, "transferAgents", [vault.address]),
    call(previous, "usdt"), call(previous, "usdc"), call(previous, "priceFeed"),
  ]});
  const [actualPrice, sold, actualCap] = round;
  assert([saleOwner, tokenOwner, vaultOwner].every(address => address === owner), "Deployment signer does not own all three contracts");
  assert.equal(owner, getAddress(config.admin));
  assert.equal(saleToken, getAddress(token.address));
  assert.equal(vaultToken, getAddress(token.address));
  assert.equal(saleVault, getAddress(vault.address));
  assert.equal(issuer, getAddress(vault.address));
  assert.equal(vaultReceipt, getAddress(receipt.address));
  assert.equal(usdt, getAddress(config.usdt));
  assert.equal(usdc, getAddress(config.usdc));
  assert.equal(feed, getAddress(config.priceFeed));
  assert.equal(actualPrice, price);
  assert.equal(actualCap, cap);
  assert.equal(receiptSupply, obligation);
  assert(backing >= obligation, "pSUGAR obligations are underfunded");
  assert(!paused && transferAgent, "SUGAR cannot move through the vault");
  if (!state.transactions.upgrade_and_switch) assert.equal(boundSale, getAddress(previous.address));
  if (!state.transactions.start_continuation) {
    assert(!schedule[3], "The fifth-round release is already configured");
    assert(sold < cap && sold === allocated, "Prior sales and allocations do not reconcile");
  }
  if (!state.transactions.recover_inventory) {
    assert.equal(inventory, cap - sold, "Old inventory does not match the remaining cap");
  }
  const nativeBalance = await client.getBalance({address: owner, blockNumber});
  return {blockNumber, owner, nativeBalance, sold, inventory, open, boundSale, receipt: vaultReceipt};
}

async function main() {
  const action = process.argv[2];
  assert(["inspect", "deploy", "cutover", "close"].includes(action), "Expected inspect, deploy, cutover or close");
  assert.equal(await client.getChainId(), 8453, "Base mainnet only");
  assert.equal(config.chainId, 8453);
  if (action === "close") {
    assert(state.status === "open" || state.status === "closed", "The continuation has not been opened");
    const sale = at("PresaleV2Continuation", state.addresses.presale);
    assert.equal(await latest(sale, "owner"), owner);
    if (state.transactions.close_continuation || await latest(sale, "saleClosedAt") === 0n) {
      await write("close_continuation", sale, "pauseRound");
    }
    check("manually_closed", await latest(sale, "isRoundOpen"), false);
    state.status = "closed";
    save();
    return;
  }

  const snapshot = await inspect();
  r.log(r.stringify({...snapshot, nativeBalance: formatEther(snapshot.nativeBalance),
    sold: formatEther(snapshot.sold), inventory: formatEther(snapshot.inventory)}));
  if (action === "inspect") return;

  if (action === "deploy") {
    const presale = await deployContract("PresaleV2Continuation", [previous.address, owner]);
    const implementation = await deployContract("SugarPresaleVestingContinuation", []);
    state.addresses = {previousPresale: previous.address, presale, implementation, token: token.address,
      vesting: vault.address, receipt: receipt.address, usdt: config.usdt, usdc: config.usdc, priceFeed: config.priceFeed};
    const sale = at("PresaleV2Continuation", presale);
    check("successor_owner", await read(sale, "owner"), owner);
    check("successor_previous_sale", await read(sale, "previousRoundFiveSale"), getAddress(previous.address));
    check("successor_vault", await read(sale, "vesting"), getAddress(vault.address));
    check("successor_token", await read(sale, "saleToken"), getAddress(token.address));
    check("successor_price", (await read(sale, "rounds", [5]))[0], price);
    check("successor_cap", await read(sale, "FIFTH_CAP"), cap);
    check("no_deadline", (await read(sale, "roundWindows", [5]))[1], 0n);
    if (state.status === "in_progress") {
      check("inactive_on_deploy", await read(sale, "isRoundOpen"), false);
      state.status = "deployed";
    }
    save();
    r.log(r.reportPath);
    return;
  }

  assert(state.status === "deployed" || state.status === "open", "Deploy the continuation first");
  const sale = at("PresaleV2Continuation", state.addresses.presale);
  const upgraded = at("SugarPresaleVestingContinuation", vault.address);
  const implementation = state.addresses.implementation;
  const [successorOwner, successorPrevious, successorVault, successorToken, successorRound, successorWindow, closedAt] =
    await client.multicall({allowFailure: false, contracts: [call(sale, "owner"), call(sale, "previousRoundFiveSale"),
      call(sale, "vesting"), call(sale, "saleToken"), call(sale, "rounds", [5]), call(sale, "roundWindows", [5]), call(sale, "saleClosedAt")]});
  assert.equal(successorOwner, owner);
  assert.equal(successorPrevious, getAddress(previous.address));
  assert.equal(successorVault, getAddress(vault.address));
  assert.equal(successorToken, getAddress(token.address));
  assert.equal(successorRound[0], price);
  assert.equal(successorRound[2], cap);
  assert.equal(successorWindow[1], 0n);
  assert.equal(closedAt, 0n, "The continuation has already been closed");
  const activation = encodeFunctionData({abi: upgraded.abi, functionName: "activateContinuation", args: [sale.address]});
  const pause = state.transactions.pause_previous || snapshot.open ? await write("pause_previous", previous, "pauseRound") : undefined;
  const stopped = {blockNumber: pause?.blockNumber ?? snapshot.blockNumber};
  const [, sold] = await read(previous, "rounds", [5], stopped);
  const remaining = cap - sold;
  if (!state.transactions.recover_inventory) {
    check("prior_allocations", await read(vault, "roundTotalAllocated", [5], stopped), sold);
    check("inventory_to_move", await read(token, "balanceOf", [previous.address], stopped), remaining);
  }
  await write("recover_inventory", previous, "withdrawFunds", [token.address]);
  await write("upgrade_and_switch", vault, "upgradeToAndCall", [implementation, activation]);
  check("same_receipt", await read(upgraded, "receiptToken"), getAddress(receipt.address));
  check("proxy_binds_successor", await read(upgraded, "presale"), getAddress(sale.address));
  if (!state.transactions.start_continuation) {
    if (state.transactions.fund_continuation) await write("fund_continuation", token, "transfer", [sale.address, remaining]);
    else {
      const funded = await client.readContract({...call(token, "balanceOf", [sale.address]), blockTag: "pending"});
      assert(funded <= remaining, "Continuation inventory exceeds the remaining allocation");
      if (funded < remaining) await write("fund_continuation", token, "transfer", [sale.address, remaining - funded]);
    }
    check("same_allocations", await read(upgraded, "roundTotalAllocated", [5]), sold);
    check("funded_remaining_inventory", await latest(token, "balanceOf", [sale.address]), remaining);
  }
  await write("start_continuation", sale, "startRound", [5, price]);

  check("old_closed", await read(previous, "isRoundOpen"), false);
  check("continuation_open", await read(sale, "isRoundOpen"), true);
  const [activePrice, totalSold] = await read(sale, "rounds", [5]);
  check("active_price", activePrice, price);
  check("no_deadline", (await read(sale, "roundWindows", [5]))[1], 0n);
  check("shared_sale_accounting", totalSold, await read(upgraded, "roundTotalAllocated", [5]));
  check("remaining_inventory", await read(token, "balanceOf", [sale.address]), cap - totalSold);
  check("old_inventory_empty", await read(token, "balanceOf", [previous.address]), 0n);
  state.status = "open";
  save();
  await client.simulateContract({...sale, functionName: "pauseRound", account: owner});
  check("administrator_can_close", true, true);
  await assert.rejects(client.simulateContract({...sale, functionName: "pauseRound", account: receipt.address}),
    error => String(error).includes("OwnableUnauthorizedAccount"));
  check("non_administrator_cannot_close", true, true);
  const result = await client.simulateContract({...sale, functionName: "buyWithETH", account: admin.account, value: 1n});
  check("eth_purchase_simulation", result.request.address, sale.address);
  r.log(r.reportPath);
}

main().catch(error => { r.log(error.shortMessage || error.message); process.exitCode = 1; })
  .finally(() => connection.close());
