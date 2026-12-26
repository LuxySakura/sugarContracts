import {describe, it} from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";
import {getAddress, maxUint256, parseEther, parseUnits, zeroAddress, type Address} from "viem";
import {PRESALE_ROUNDS} from "../config/presale.js";
import PresaleReceiptVestingModule from "../ignition/modules/PresaleReceiptVesting.js";

const {viem, networkHelpers, ignition} = await hre.network.connect();
type Round = {price: bigint; startTime: bigint; endTime: bigint};

async function unboundFixture() {
  const [owner, buyer, other] = await viem.getWalletClients();
  const pc = await viem.getPublicClient({cacheTime: 0});
  const cap = parseEther("5000");
  const token = await viem.deployContract("SugarCoinV2", ["SugarCoin", "SUGAR", owner.account.address, cap]);
  const usdt = await viem.deployContract("MockERC20", ["Test USDT", "USDT", 6]);
  const usdc = await viem.deployContract("MockERC20", ["Test USDC", "USDC", 6]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const now = (await pc.getBlock()).timestamp;
  const rounds = PRESALE_ROUNDS.map(({price}, i) => ({price, startTime: now + BigInt(i + 1) * 100n,
    endTime: now + BigInt(i + 2) * 100n})) as [Round, Round, Round, Round, Round];
  const tge = rounds[4].endTime, cliff = tge + 100n, end = cliff + 1000n;
  const vesting = await viem.deployContract("SugarPresaleVesting", [token.address, owner.account.address, tge, 0n, 0n, cap]);
  const presale = await viem.deployContract("PresaleV2", [token.address, usdt.address, usdc.address, feed.address, zeroAddress,
    {source: zeroAddress, chainId: 0n, blockNumber: 0n, soldByRound: [0n, 0n, 0n, 0n]}, owner.account.address, 3600n, rounds, cap]);
  await token.write.transfer([presale.address, cap]);
  await token.write.setTransferAgent([presale.address, true]);
  const receipt = await viem.getContractAt("SugarPresaleReceipt", await vesting.read.receiptToken() as Address);
  const buyerReceipt = await viem.getContractAt("SugarPresaleReceipt", receipt.address, {client: {wallet: buyer}});
  const buyerSale = await viem.getContractAt("PresaleV2", presale.address, {client: {wallet: buyer}});
  const buyerVest = await viem.getContractAt("SugarPresaleVesting", vesting.address, {client: {wallet: buyer}});
  const buyerToken = await viem.getContractAt("SugarCoinV2", token.address, {client: {wallet: buyer}});
  for (const stable of [usdt, usdc]) {
    await stable.write.mint([buyer.account.address, parseUnits("1000", 6)]);
    const payer = await viem.getContractAt("MockERC20", stable.address, {client: {wallet: buyer}});
    await payer.write.approve([presale.address, maxUint256]);
  }
  return {owner, buyer, other, pc, cap, token, usdt, usdc, feed, rounds, tge, cliff, end,
    vesting, presale, receipt, buyerReceipt, buyerSale, buyerVest, buyerToken};
}

async function fixture() {
  const f = await unboundFixture();
  await f.presale.write.setVesting([f.vesting.address]);
  await f.vesting.write.setPresale([f.presale.address]);
  return f;
}

async function activeFixture() {
  const f = await fixture();
  await f.token.write.setTransferAgent([f.vesting.address, true]);
  await f.presale.write.startRound([5, parseEther("0.75")]);
  await networkHelpers.time.increaseTo(f.rounds[4].startTime);
  return f;
}

describe("Wallet-visible presale receipts and pending one-time release", () => {
  it("deploys pending escrow and its receipt through Ignition with omitted release dates and leaves the existing sale untouched", async () => {
    const f = await networkHelpers.loadFixture(unboundFixture);
    const deployed = await ignition.deploy(PresaleReceiptVestingModule, {parameters: {PresaleReceiptVestingModule: {
      token: f.token.address, admin: f.other.account.address, fifthRoundCap: f.cap,
      tgeTimestamp: f.tge,
    }}}) as {vesting: {address: Address}; receipt: {address: Address}};
    const vault = await viem.getContractAt("SugarPresaleVesting", deployed.vesting.address);
    const receipt = await viem.getContractAt("SugarPresaleReceipt", deployed.receipt.address);
    assert.equal(await vault.read.owner(), getAddress(f.other.account.address));
    assert.equal(await vault.read.vestingToken(), getAddress(f.token.address));
    assert.equal(await receipt.read.issuer(), getAddress(vault.address));
    assert.equal(await vault.read.presale(), zeroAddress);
    assert.equal(await f.presale.read.vesting(), zeroAddress);
    assert.equal(await f.presale.read.isRoundOpen(), false);
    assert.equal(await f.token.read.totalSupply(), parseEther("200005000"));
    assert.equal(await f.token.read.transferAgents([vault.address]), false);
    assert.equal(await vault.read.releaseScheduleConfigured(), false);
    assert.equal(await vault.read.cliffEndTimestamp(), 0n);
    assert.equal(await vault.read.vestingEndTimestamp(), 0n);
    await assert.rejects(vault.write.claim(), /Release schedule not set/);
  });

  it("requires owner-controlled reciprocal binding with matching cap before receipts can be issued", async () => {
    const f = await networkHelpers.loadFixture(unboundFixture);
    await assert.rejects(f.buyerVest.write.setPresale([f.presale.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vesting.write.setPresale([f.presale.address]), /Source escrow mismatch/);
    await assert.rejects(f.vesting.write.registerPurchase([f.buyer.account.address, 5, 1n]), /Only presale/);
    await assert.rejects(f.vesting.write.registerMigration([f.buyer.account.address, 1n]), /Only migration/);
    await f.presale.write.setVesting([f.vesting.address]);
    await f.vesting.write.setPresale([f.presale.address]);
    await assert.rejects(f.vesting.write.setPresale([f.presale.address]), /Sources already bound/);
    const g = await unboundFixture();
    const wrongCap = await viem.deployContract("SugarPresaleVesting", [g.token.address, g.owner.account.address, g.tge, g.cliff, g.end, 1n]);
    await g.presale.write.setVesting([wrongCap.address]);
    await assert.rejects(wrongCap.write.setPresale([g.presale.address]), /Fifth cap mismatch/);
  });

  it("creates an empty 18-decimal receipt whose only issuer is the escrow, without issuing more SUGAR", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    assert.equal(await f.receipt.read.name(), "Sugar Presale Receipt");
    assert.equal(await f.receipt.read.symbol(), "pSUGAR");
    assert.equal(await f.receipt.read.decimals(), 18);
    assert.equal(await f.receipt.read.issuer(), getAddress(f.vesting.address));
    assert.equal(await f.receipt.read.totalSupply(), 0n);
    assert.equal(await f.token.read.totalSupply(), parseEther("200005000"));
    assert.equal(await f.vesting.read.migration(), zeroAddress);
    assert.equal(await f.vesting.read.releaseScheduleConfigured(), false);
  });

  for (const currency of ["ETH", "USDT", "USDC"] as const) it(`issues matching funded wallet receipts for ${currency} purchases and accumulates repeat purchases`, async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    for (let i = 0; i < 2; i++) {
      if (currency === "ETH") await f.buyerSale.write.buyWithETH({value: parseEther("0.025")});
      else await f.buyerSale.write[currency === "USDT" ? "buyWithUSDT" : "buyWithUSDC"]([parseUnits("75", 6)]);
    }
    const amount = parseEther("200");
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), amount);
    assert.equal(await f.receipt.read.totalSupply(), amount);
    assert.equal(await f.vesting.read.allocations([f.buyer.account.address]), amount);
    assert.equal(await f.vesting.read.outstandingObligation(), amount);
    assert.equal(await f.token.read.balanceOf([f.vesting.address]), amount);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 0n);
    assert.equal(await f.token.read.totalSupply(), parseEther("200005000"));
    assert.equal(await f.vesting.read.releaseScheduleConfigured(), false);
    assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), 0n);
    await assert.rejects(f.buyerVest.write.claim(), /Release schedule not set/);
  });

  it("blocks receipt transfers, approvals, third-party burns and arbitrary issuance even after SUGAR trading is enabled", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    await f.token.write.enableTrading();
    await assert.rejects(f.buyerReceipt.write.transfer([f.other.account.address, 1n]), /not transferable/);
    await assert.rejects(f.buyerReceipt.write.transferFrom([f.buyer.account.address, f.other.account.address, 0n]), /not transferable/);
    await assert.rejects(f.buyerReceipt.read.approve([f.other.account.address, 1n]), /approvals disabled/);
    await assert.rejects(f.receipt.write.mint([f.other.account.address, 1n]), /Only escrow/);
    await assert.rejects(f.receipt.write.burn([f.buyer.account.address, 1n]), /Only escrow/);
    await assert.rejects(f.buyerReceipt.write.burn([f.buyer.account.address, 1n]), /Only escrow/);
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.receipt.read.balanceOf([f.other.account.address]), 0n);
  });

  it("lets only the owner set valid dates once and leaves the schedule pending after invalid attempts", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await assert.rejects(f.buyerVest.write.setReleaseSchedule([f.cliff, f.end]), /OwnableUnauthorizedAccount/);
    for (const dates of [[0n, 0n], [0n, f.end], [f.cliff, 0n], [f.tge - 1n, f.end], [f.cliff, f.cliff - 1n]] as const) {
      await assert.rejects(f.vesting.write.setReleaseSchedule(dates), /Invalid schedule/);
      assert.equal(await f.vesting.read.releaseScheduleConfigured(), false);
      assert.equal(await f.vesting.read.cliffEndTimestamp(), 0n);
      assert.equal(await f.vesting.read.vestingEndTimestamp(), 0n);
    }
    await f.vesting.write.setReleaseSchedule([f.tge, f.tge + 500n]);
    assert.equal(await f.vesting.read.cliffEndTimestamp(), f.tge);
    assert.equal(await f.vesting.read.vestingEndTimestamp(), f.tge + 500n);
    assert.equal(await f.vesting.read.tgeTimestamp(), f.tge);
    assert.equal(await f.vesting.read.releaseScheduleConfigured(), true);
    await assert.rejects(f.vesting.write.setReleaseSchedule([f.cliff, f.end]), /Release schedule already set/);
    await assert.rejects(f.vesting.write.setReleaseSchedule([0n, 0n]), /Release schedule already set/);
  });

  it("sets release after purchases, preserves purchased rights and prevents a new owner from changing configured dates", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.buyerSale.write.buyWithUSDT([parseUnits("75", 6)]);
    assert.equal(await f.vesting.read.releaseScheduleConfigured(), false);
    await f.vesting.write.setReleaseSchedule([f.cliff, f.end]);
    // New purchases remain available after configuration and share the same fixed schedule.
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("200"));
    assert.equal(await f.vesting.read.totalAllocated(), parseEther("200"));
    assert.equal(await f.vesting.read.totalClaimed(), 0n);
    await f.vesting.write.transferOwnership([f.other.account.address]);
    const newOwner = await viem.getContractAt("SugarPresaleVesting", f.vesting.address, {client: {wallet: f.other}});
    await assert.rejects(newOwner.write.setReleaseSchedule([f.tge, f.tge]), /Release schedule already set/);
    assert.equal(await newOwner.read.cliffEndTimestamp(), f.cliff);
    assert.equal(await newOwner.read.vestingEndTimestamp(), f.end);
  });

  it("keeps claims closed after sale end while pending and honors a later one-time schedule without losing receipts", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    await f.token.write.enableTrading();
    for (const time of [f.tge, f.end + 1000n]) {
      await networkHelpers.time.increaseTo(time);
      assert.equal(await f.vesting.read.vestedAmount([f.buyer.account.address]), 0n);
      assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), 0n);
      await assert.rejects(f.buyerVest.write.claim(), /Release schedule not set/);
      assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("100"));
      assert.equal(await f.vesting.read.totalClaimed(), 0n);
      assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 0n);
    }
    await assert.rejects(f.buyerSale.write.buyWithUSDC([1n]), /Round not open/);
    // Dates may have elapsed when configured; accrued release becomes claimable immediately.
    await f.vesting.write.setReleaseSchedule([f.cliff, f.end]);
    assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), parseEther("100"));
    await f.buyerVest.write.claim();
    assert.equal(await f.receipt.read.totalSupply(), 0n);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("100"));
    await assert.rejects(f.buyerVest.write.claim(), /Nothing to claim/);
  });

  it("treats nonzero constructor dates as a final schedule and rejects partially unset or reversed constructor dates", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    for (const [cliff, end] of [[0n, f.end], [f.cliff, 0n], [f.cliff, f.cliff - 1n]] as const) {
      await assert.rejects(viem.deployContract("SugarPresaleVesting", [f.token.address, f.owner.account.address, f.tge, cliff, end, f.cap]), /Invalid schedule/);
    }
    const vault = await viem.deployContract("SugarPresaleVesting", [f.token.address, f.owner.account.address, f.tge, f.cliff, f.end, f.cap]);
    assert.equal(await vault.read.releaseScheduleConfigured(), true);
    await assert.rejects(vault.write.setReleaseSchedule([f.tge, f.tge]), /Release schedule already set/);
  });

  it("burns only the claimable receipt balance through cliff, partial and final claims, while SUGAR circulation remains separate", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    await f.vesting.write.setReleaseSchedule([f.cliff, f.end]);
    await networkHelpers.time.increaseTo(f.tge);
    await assert.rejects(f.buyerVest.write.claim(), /Nothing to claim/);
    await networkHelpers.time.increaseTo(f.cliff);
    assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), 0n);
    await networkHelpers.time.setNextBlockTimestamp(f.cliff + 500n);
    await f.buyerVest.write.claim();
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("50"));
    assert.equal(await f.receipt.read.totalSupply(), await f.vesting.read.outstandingObligation());
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("50"));
    await assert.rejects(f.buyerToken.write.transfer([f.other.account.address, parseEther("10")]), /Trading is currently disabled/);
    await f.token.write.enableTrading();
    await f.buyerToken.write.transfer([f.other.account.address, parseEther("10")]);
    await assert.rejects(f.buyerReceipt.write.transfer([f.other.account.address, 1n]), /not transferable/);
    await networkHelpers.time.increaseTo(f.end);
    await f.buyerVest.write.claim();
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), 0n);
    assert.equal(await f.receipt.read.totalSupply(), 0n);
    assert.equal(await f.vesting.read.outstandingObligation(), 0n);
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("90"));
    await assert.rejects(f.buyerVest.write.claim(), /Nothing to claim/);
  });

  it("supports a configured full release exactly at sale end without a zero-duration division", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.vesting.write.setReleaseSchedule([f.tge, f.tge]);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    await networkHelpers.time.increaseTo(f.tge);
    await f.buyerVest.write.claim();
    assert.equal(await f.receipt.read.totalSupply(), 0n);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("100"));
    await assert.rejects(f.buyerSale.write.buyWithUSDC([1n]), /Round not open/);
  });

  it("rolls receipt burning and claim counters back if the SUGAR transfer fails", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    await f.vesting.write.setReleaseSchedule([f.cliff, f.end]);
    await networkHelpers.time.increaseTo(f.cliff + 500n);
    await f.token.write.pause();
    await assert.rejects(f.buyerVest.write.claim(), /EnforcedPause/);
    assert.equal(await f.receipt.read.balanceOf([f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.vesting.read.totalClaimed(), 0n);
    await f.token.write.unpause();
    await f.token.write.setTransferAgent([f.vesting.address, false]);
    await assert.rejects(f.buyerVest.write.claim(), /Trading is currently disabled/);
    assert.equal(await f.receipt.read.totalSupply(), parseEther("100"));
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), 0n);
  });

  it("rolls back payment and receipt issuance on failed purchases while release is pending and migration is absent", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    const before = await f.usdc.read.balanceOf([f.buyer.account.address]);
    await f.token.write.pause();
    await assert.rejects(f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]), /EnforcedPause/);
    assert.equal(await f.receipt.read.totalSupply(), 0n);
    assert.equal(await f.vesting.read.totalPurchased(), 0n);
    assert.equal(await f.vesting.read.releaseScheduleConfigured(), false);
    assert.equal(await f.usdc.read.balanceOf([f.buyer.account.address]), before);
    await f.vesting.write.setReleaseSchedule([f.tge, f.tge]);
    assert.equal(await f.vesting.read.migration(), zeroAddress);
  });
});
