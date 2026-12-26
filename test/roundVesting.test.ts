import {describe, it} from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";
import {encodeFunctionData, getAddress, maxUint256, parseEther, parseUnits, zeroAddress, type Address} from "viem";
import {PRESALE_ROUNDS} from "../config/presale.js";
import RoundVestingModule from "../ignition/modules/RoundVesting.js";

const {viem, ignition, networkHelpers} = await hre.network.connect();
type Round = {price: bigint; startTime: bigint; endTime: bigint};

async function fixture() {
  const [owner, buyer, other] = await viem.getWalletClients();
  const pc = await viem.getPublicClient({cacheTime: 0});
  const cap = parseEther("5000");
  const token = await viem.deployContract("SugarCoinV2", ["SugarCoin", "SUGAR", owner.account.address, cap]);
  const usdt = await viem.deployContract("MockERC20", ["USDT", "USDT", 6]);
  const usdc = await viem.deployContract("MockERC20", ["USDC", "USDC", 6]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const now = (await pc.getBlock()).timestamp;
  const rounds = PRESALE_ROUNDS.map(({price}, i) => ({price, startTime: now + BigInt(i + 1) * 100n,
    endTime: now + BigInt(i + 2) * 100n})) as [Round, Round, Round, Round, Round];
  const tge = rounds[4].endTime;
  const deployed = await ignition.deploy(RoundVestingModule, {parameters: {RoundVestingModule: {
    token: token.address, admin: owner.account.address, tgeTimestamp: tge, fifthRoundCap: cap,
  }}}) as {vesting: {address: Address}; receipt: {address: Address}; implementation: {address: Address}; proxy: {address: Address}};
  const vault = await viem.getContractAt("SugarPresaleVestingUpgradeable", deployed.vesting.address);
  const receipt = await viem.getContractAt("SugarPresaleReceipt", deployed.receipt.address);
  const buyerVault = await viem.getContractAt("SugarPresaleVestingUpgradeable", vault.address, {client: {wallet: buyer}});
  const buyerReceipt = await viem.getContractAt("SugarPresaleReceipt", receipt.address, {client: {wallet: buyer}});
  const presale = await viem.deployContract("PresaleV2", [token.address, usdt.address, usdc.address, feed.address, zeroAddress,
    {source: zeroAddress, chainId: 0n, blockNumber: 0n, soldByRound: [0n, 0n, 0n, 0n]}, owner.account.address, 3600n, rounds, cap]);
  await presale.write.setVesting([vault.address]);
  await vault.write.setPresale([presale.address]);
  await token.write.setTransferAgent([presale.address, true]);
  await token.write.setTransferAgent([vault.address, true]);
  await token.write.transfer([presale.address, cap]);
  const source = await viem.deployContract("MockRoundHistoricalSource", [token.address, vault.address]);
  await vault.write.setHistoricalSource([source.address]);
  await token.write.transfer([source.address, parseEther("10000")]);
  const buyerSale = await viem.getContractAt("PresaleV2", presale.address, {client: {wallet: buyer}});
  for (const stable of [usdt, usdc]) {
    await stable.write.mint([buyer.account.address, parseUnits("1000", 6)]);
    const payer = await viem.getContractAt("MockERC20", stable.address, {client: {wallet: buyer}});
    await payer.write.approve([presale.address, maxUint256]);
  }
  await presale.write.startRound([5, parseEther("0.75")]);
  await networkHelpers.time.increaseTo(rounds[4].startTime);
  return {owner, buyer, other, pc, cap, token, usdt, usdc, feed, rounds, tge, vault, receipt, buyerVault,
    buyerReceipt, presale, source, buyerSale, deployed};
}

async function fundedFixture() {
  const f = await fixture();
  for (let round = 1; round <= 4; round++) await f.source.write.settle([f.buyer.account.address, round, parseEther(String(round * 100))]);
  await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
  return f;
}

describe("Upgradeable round vesting and funded receipts", () => {
  it("continues round five beyond its old deadline, then closes permanently before one shared release", async () => {
    const f = await networkHelpers.loadFixture(fundedFixture);
    const price = parseEther("0.75");
    const next = await viem.deployContract("PresaleV2Continuation", [f.presale.address, f.owner.account.address]);
    const upgrade = await viem.deployContract("SugarPresaleVestingContinuation");
    const activation = encodeFunctionData({abi: upgrade.abi, functionName: "activateContinuation", args: [next.address]});
    await assert.rejects(f.vault.write.upgradeToAndCall([upgrade.address, activation]), /Close previous presale first/);
    await f.presale.write.pauseRound();
    await f.vault.write.upgradeToAndCall([upgrade.address, activation]);
    const vault = await viem.getContractAt("SugarPresaleVestingContinuation", f.vault.address);
    assert.equal(await vault.read.historicalSource(), getAddress(f.source.address));
    assert.equal(await vault.read.receiptToken(), getAddress(f.receipt.address));
    assert.equal(await vault.read.roundAllocations([1, f.buyer.account.address]), parseEther("100"));
    assert.equal(await vault.read.roundAllocations([5, f.buyer.account.address]), parseEther("100"));
    await assert.rejects(vault.write.activateContinuation([next.address]), /Continuation unavailable/);
    await assert.rejects(next.write.startRound([5, price]), /Fund round inventory first/);
    await f.presale.write.withdrawFunds([f.token.address]);
    await f.token.write.transfer([next.address, f.cap - parseEther("100")]);
    await next.write.startRound([5, price]);
    assert.deepEqual(await next.read.rounds([5]), [price, parseEther("100"), f.cap, true]);
    assert.deepEqual(await next.read.roundWindows([5]), [f.rounds[4].startTime, 0n]);
    await assert.rejects(vault.write.setRoundSchedule([5, f.tge, f.tge, f.tge]), /Close presale before scheduling/);
    await assert.rejects(next.write.withdrawFunds([f.token.address]), /Pause round before withdrawing inventory/);

    const buyerSale = await viem.getContractAt("PresaleV2Continuation", next.address, {client: {wallet: f.buyer}});
    await assert.rejects(buyerSale.write.pauseRound(), /OwnableUnauthorizedAccount/);
    const payer = await viem.getContractAt("MockERC20", f.usdc.address, {client: {wallet: f.buyer}});
    await payer.write.approve([next.address, maxUint256]);
    await networkHelpers.time.increaseTo(f.tge + 365n * 24n * 60n * 60n);
    assert.equal(await next.read.isRoundOpen(), true);
    await f.usdc.write.mint([f.buyer.account.address, parseUnits("4000", 6)]);
    await assert.rejects(buyerSale.write.buyWithUSDC([parseUnits("3675.000001", 6)]), /Round cap exceeded/);
    await buyerSale.write.buyWithUSDC([parseUnits("3675", 6)]);
    assert.deepEqual(await next.read.rounds([5]), [price, f.cap, f.cap, true]);
    assert.equal(await vault.read.roundTotalAllocated([5]), f.cap);
    assert.equal(await f.token.read.balanceOf([next.address]), 0n);
    await assert.rejects(buyerSale.write.buyWithUSDC([1n]), /Round cap exceeded/);
    await assert.rejects(f.buyerVault.write.claimRound([5]), /Release schedule not set/);

    await next.write.pauseRound();
    const closed = await next.read.saleClosedAt();
    assert(typeof closed === "bigint");
    assert.equal(await next.read.isRoundOpen(), false);
    await assert.rejects(next.write.startRound([5, price]), /Round sold out|Round ended/);
    await assert.rejects(buyerSale.write.buyWithUSDC([1n]), /Round not open/);
    await assert.rejects(vault.write.setRoundSchedule([5, closed - 1n, closed, closed]), /Invalid schedule/);
    await vault.write.setRoundSchedule([5, closed, closed, closed]);
    await f.buyerVault.write.claimRound([5]);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), f.cap);
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("1000"));
  });

  it("atomically initializes the proxy and locks the implementation and proxy against reinitialization", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    assert.equal(getAddress(f.vault.address), getAddress(f.deployed.proxy.address));
    assert.notEqual(getAddress(f.vault.address), getAddress(f.deployed.implementation.address));
    assert.equal(await f.vault.read.owner(), getAddress(f.owner.account.address));
    assert.equal(await f.receipt.read.issuer(), getAddress(f.vault.address));
    assert.equal(await f.vault.read.vestingToken(), getAddress(f.token.address));
    for (const address of [f.vault.address, f.deployed.implementation.address]) {
      const contract = await viem.getContractAt("SugarPresaleVestingUpgradeable", address);
      await assert.rejects(contract.write.initialize([f.token.address, f.other.account.address, f.tge, f.cap]), /InvalidInitialization/);
    }
    for (let round = 1; round <= 5; round++) {
      assert.deepEqual(await f.vault.read.roundSchedules([round]), [0n, 0n, 0n, false]);
      assert.equal(await f.vault.read.roundCap([round]), round === 5 ? f.cap : parseEther("50000000"));
    }
    assert.equal(await f.token.read.totalSupply(), parseEther("200005000"));
  });

  for (const currency of ["ETH", "USDT", "USDC"] as const) it(`issues pending round-five receipts through ${currency} with the existing presale ABI`, async () => {
    const f = await networkHelpers.loadFixture(fixture);
    for (let i = 0; i < 2; i++) {
      if (currency === "ETH") await f.buyerSale.write.buyWithETH({value: parseEther("0.025")});
      else await f.buyerSale.write[currency === "USDT" ? "buyWithUSDT" : "buyWithUSDC"]([parseUnits("75", 6)]);
    }
    assert.equal(await f.vault.read.roundAllocations([5, f.buyer.account.address]), parseEther("200"));
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("200"));
    assert.equal(await f.token.read.balanceOf([f.vault.address]), parseEther("200"));
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 0n);
    assert.equal(await f.vault.read.claimableAmount([f.buyer.account.address]), 0n);
    await assert.rejects(f.buyerVault.write.claimRound([5]), /Release schedule not set/);
    await assert.rejects(f.buyerVault.write.claim(), /Nothing to claim/);
  });

  it("separates all historical rounds from fifth-round purchases and prevents wallet/round historical replay", async () => {
    const f = await networkHelpers.loadFixture(fundedFixture);
    for (let round = 1; round <= 4; round++) {
      assert.equal(await f.vault.read.roundAllocations([round, f.buyer.account.address]), parseEther(String(round * 100)));
      assert.equal(await f.vault.read.historicalRegistered([round, f.buyer.account.address]), true);
      await assert.rejects(f.source.write.settle([f.buyer.account.address, round, 1n]), /already registered/);
    }
    assert.equal(await f.vault.read.roundAllocations([5, f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.receipt.read.totalSupply(), parseEther("1100"));
    assert.equal(await f.receipt.read.totalSupply(), await f.vault.read.outstandingObligation());
    await assert.rejects(f.source.write.settle([f.buyer.account.address, 5, 1n]), /Invalid historical round/);
    await assert.rejects(f.vault.write.registerHistorical([f.buyer.account.address, 1, 1n]), /Only historical source/);
    await assert.rejects(f.vault.write.registerPurchase([f.buyer.account.address, 5, 1n]), /Only presale/);
  });

  it("checks source identity and one-time binding by the owner", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await assert.rejects(f.buyerVault.write.setPresale([f.presale.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vault.write.setPresale([f.presale.address]), /Presale already bound/);
    await assert.rejects(f.vault.write.setHistoricalSource([f.source.address]), /Historical source already bound/);
    const bad = await viem.deployContract("MockRoundHistoricalSource", [f.usdc.address, f.vault.address]);
    const implementation = await viem.deployContract("SugarPresaleVestingUpgradeable");
    const initialization = encodeFunctionData({abi: implementation.abi, functionName: "initialize",
      args: [f.token.address, f.owner.account.address, f.tge, f.cap]});
    const proxy = await viem.deployContract("SugarVestingProxy", [implementation.address, initialization]);
    const vault = await viem.getContractAt("SugarPresaleVestingUpgradeable", proxy.address);
    await assert.rejects(vault.write.setHistoricalSource([bad.address]), /Historical source mismatch/);
    await assert.rejects(vault.write.setHistoricalSource([zeroAddress]), /Invalid historical source/);
    await assert.rejects(vault.write.setPresale([f.presale.address]), /Presale mismatch/);
  });

  it("validates each independent lock/cliff/end plan and fixes only the selected round", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await assert.rejects(f.buyerVault.write.setRoundSchedule([1, f.tge, f.tge, f.tge]), /OwnableUnauthorizedAccount/);
    for (const args of [[0, f.tge, f.tge, f.tge], [6, f.tge, f.tge, f.tge],
      [1, f.tge - 1n, f.tge, f.tge], [1, f.tge + 1n, f.tge, f.tge], [1, f.tge, f.tge + 2n, f.tge + 1n]] as const) {
      await assert.rejects(f.vault.write.setRoundSchedule(args), /Invalid round|Invalid schedule/);
    }
    await f.vault.write.setRoundSchedule([1, f.tge, f.tge + 100n, f.tge + 1000n]);
    await f.vault.write.setRoundSchedule([5, f.tge + 200n, f.tge + 400n, f.tge + 2000n]);
    await assert.rejects(f.vault.write.setRoundSchedule([1, f.tge, f.tge, f.tge]), /already set/);
    assert.deepEqual(await f.vault.read.roundSchedules([2]), [0n, 0n, 0n, false]);
    assert.deepEqual(await f.vault.read.roundSchedules([5]), [f.tge + 200n, f.tge + 400n, f.tge + 2000n, true]);
  });

  it("keeps every pending round closed even after sale end and permits independent late configuration", async () => {
    const f = await networkHelpers.loadFixture(fundedFixture);
    await networkHelpers.time.increaseTo(f.tge + 2000n);
    for (let round = 1; round <= 5; round++) {
      assert.equal(await f.vault.read.claimableForRound([round, f.buyer.account.address]), 0n);
      await assert.rejects(f.buyerVault.write.claimRound([round]), /Release schedule not set/);
    }
    await f.vault.write.setRoundSchedule([2, f.tge, f.tge, f.tge]);
    await f.buyerVault.write.claim();
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("200"));
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("900"));
    assert.equal(await f.vault.read.roundClaimed([1, f.buyer.account.address]), 0n);
    await assert.rejects(f.buyerSale.write.buyWithUSDC([1n]), /Round not open/);
  });

  it("claims configured rounds together without touching pending rounds and supports partial/final round claims", async () => {
    const f = await networkHelpers.loadFixture(fundedFixture);
    await f.vault.write.setRoundSchedule([1, f.tge, f.tge, f.tge]);
    await f.vault.write.setRoundSchedule([2, f.tge, f.tge, f.tge + 1000n]);
    await f.vault.write.setRoundSchedule([5, f.tge + 100n, f.tge + 200n, f.tge + 1200n]);
    await networkHelpers.time.setNextBlockTimestamp(f.tge + 500n);
    await f.buyerVault.write.claim(); // R1=100, R2=100, R5=30.
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("230"));
    assert.equal(await f.vault.read.roundClaimed([1, f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.vault.read.roundClaimed([2, f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.vault.read.roundClaimed([3, f.buyer.account.address]), 0n);
    await networkHelpers.time.setNextBlockTimestamp(f.tge + 1000n);
    await f.buyerVault.write.claimRound([2]);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("330"));
    await assert.rejects(f.buyerVault.write.claimRound([2]), /Nothing to claim/);
    await networkHelpers.time.increaseTo(f.tge + 1200n);
    await f.buyerVault.write.claim();
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("400"));
    assert.equal(await f.receipt.read.totalSupply(), parseEther("700"));
    assert.equal(await f.receipt.read.totalSupply(), await f.vault.read.outstandingObligation());
  });

  it("rolls back all selected-round claims and receipt burns if the real token is paused", async () => {
    const f = await networkHelpers.loadFixture(fundedFixture);
    for (const round of [1, 2, 5]) await f.vault.write.setRoundSchedule([round, f.tge, f.tge, f.tge]);
    await networkHelpers.time.increaseTo(f.tge);
    await f.token.write.pause();
    await assert.rejects(f.buyerVault.write.claim(), /EnforcedPause/);
    assert.equal(await f.vault.read.totalClaimed(), 0n);
    assert.equal(await f.receipt.read.totalSupply(), parseEther("1100"));
    for (const round of [1, 2, 5]) assert.equal(await f.vault.read.roundClaimed([round, f.buyer.account.address]), 0n);
    await f.token.write.unpause();
    await f.buyerVault.write.claim();
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("400"));
  });

  it("rolls back failed historical settlements and enforces the per-round backing and cap", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await assert.rejects(f.source.write.settle([f.buyer.account.address, 1, parseEther("10001")]), /ERC20InsufficientBalance/);
    assert.equal(await f.vault.read.historicalRegistered([1, f.buyer.account.address]), false);
    await f.token.write.transfer([f.source.address, parseEther("50000001")]);
    await assert.rejects(f.source.write.settle([f.buyer.account.address, 1, parseEther("50000001")]), /Round cap exceeded/);
    assert.equal(await f.vault.read.roundTotalAllocated([1]), 0n);
    assert.equal(await f.receipt.read.totalSupply(), 0n);
    await assert.rejects(f.source.write.settle([zeroAddress, 1, 1n]), /Invalid allocation/);
    await assert.rejects(f.source.write.settle([f.buyer.account.address, 1, 0n]), /Invalid allocation/);
  });

  it("cannot transfer or mint receipts arbitrarily and does not reset schedule rights through ownership transfer", async () => {
    const f = await networkHelpers.loadFixture(fundedFixture);
    await assert.rejects(f.buyerReceipt.write.transfer([f.other.account.address, 1n]), /not transferable/);
    await assert.rejects(f.receipt.write.mint([f.other.account.address, 1n]), /Only escrow/);
    await f.vault.write.setRoundSchedule([1, f.tge, f.tge, f.tge]);
    await f.vault.write.transferOwnership([f.other.account.address]);
    assert.equal(await f.vault.read.owner(), getAddress(f.owner.account.address));
    const nextOwner = await viem.getContractAt("SugarPresaleVestingUpgradeable", f.vault.address, {client: {wallet: f.other}});
    await nextOwner.write.acceptOwnership();
    await assert.rejects(nextOwner.write.setRoundSchedule([1, f.tge, f.tge, f.tge]), /already set/);
    await nextOwner.write.setRoundSchedule([2, f.tge, f.tge, f.tge]);
    await assert.rejects(f.vault.write.setRoundSchedule([3, f.tge, f.tge, f.tge]), /OwnableUnauthorizedAccount/);
  });

  it("upgrades only through the authorized proxy and preserves per-round records, pending plans, receipts, backing and subsequent claims", async () => {
    const f = await networkHelpers.loadFixture(fundedFixture);
    await f.vault.write.setRoundSchedule([1, f.tge, f.tge, f.tge]);
    await f.vault.write.setRoundSchedule([2, f.tge, f.tge, f.tge + 1000n]);
    await networkHelpers.time.setNextBlockTimestamp(f.tge + 500n);
    await f.buyerVault.write.claim(); // 200 of 1,100 paid.
    const upgrade = await viem.deployContract("MockSugarVestingUpgrade");
    const data = encodeFunctionData({abi: upgrade.abi, functionName: "initializeV2", args: [42n]});
    await assert.rejects(f.buyerVault.write.upgradeToAndCall([upgrade.address, data]), /OwnableUnauthorizedAccount/);
    const implementation = await viem.getContractAt("SugarPresaleVestingUpgradeable", f.deployed.implementation.address);
    await assert.rejects(implementation.write.upgradeToAndCall([upgrade.address, "0x"]), /UUPSUnauthorizedCallContext/);
    await assert.rejects(f.vault.write.upgradeToAndCall([f.token.address, "0x"]), /ERC1967InvalidImplementation/);
    await f.vault.write.upgradeToAndCall([upgrade.address, data]);
    const upgraded = await viem.getContractAt("MockSugarVestingUpgrade", f.vault.address);
    assert.equal(await upgraded.read.upgradeMarker(), 42n);
    assert.equal(await upgraded.read.receiptToken(), getAddress(f.receipt.address));
    assert.equal(await f.receipt.read.issuer(), getAddress(f.vault.address));
    assert.equal(await upgraded.read.presale(), getAddress(f.presale.address));
    assert.equal(await upgraded.read.historicalSource(), getAddress(f.source.address));
    assert.equal(await upgraded.read.roundAllocations([3, f.buyer.account.address]), parseEther("300"));
    assert.equal(await upgraded.read.roundClaimed([2, f.buyer.account.address]), parseEther("100"));
    assert.deepEqual(await upgraded.read.roundSchedules([5]), [0n, 0n, 0n, false]);
    assert.equal(await upgraded.read.historicalRegistered([1, f.buyer.account.address]), true);
    assert.equal(await f.receipt.read.totalSupply(), parseEther("900"));
    assert.equal(await f.token.read.balanceOf([f.vault.address]), parseEther("900"));
    await assert.rejects(upgraded.write.initializeV2([7n]), /InvalidInitialization/);
    await assert.rejects(f.source.write.settle([f.buyer.account.address, 1, 1n]), /already registered/);
    for (const round of [3, 4, 5]) await upgraded.write.setRoundSchedule([round, f.tge, f.tge, f.tge]);
    await networkHelpers.time.increaseTo(f.tge + 1000n);
    await f.buyerVault.write.claim();
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("1100"));
    assert.equal(await f.receipt.read.totalSupply(), 0n);
    assert.equal(await upgraded.read.outstandingObligation(), 0n);
    await assert.rejects(f.buyerVault.write.claim(), /Nothing to claim/);
  });
});
