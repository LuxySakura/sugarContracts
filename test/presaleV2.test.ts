import {describe, it} from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";
import {getAddress, maxUint256, parseEther, parseUnits, zeroAddress, type Address} from "viem";
import {PRESALE_ROUNDS, PRESALE_VESTING} from "../config/presale.js";
import PresaleV2Module from "../ignition/modules/PresaleV2.js";

const {viem, networkHelpers, ignition} = await hre.network.connect();
const CAP = parseEther("50000000");
const TOTAL = CAP * 5n;
type RoundConfig = {price: bigint; startTime: bigint; endTime: bigint};
type Configs = [RoundConfig, RoundConfig, RoundConfig, RoundConfig, RoundConfig];
type RoundInfo = readonly [bigint, bigint, bigint, boolean];
type Snapshot = {source: Address; chainId: bigint; blockNumber: bigint; soldByRound: readonly [bigint, bigint, bigint, bigint]};
const EMPTY_SNAPSHOT: Snapshot = {source: zeroAddress, chainId: 0n, blockNumber: 0n, soldByRound: [0n, 0n, 0n, 0n]};

async function deployFixture() {
  const [owner, buyer, outsider] = await viem.getWalletClients();
  const publicClient = await viem.getPublicClient();
  const sugar = await viem.deployContract("MockRestrictedSugarCoin", [owner.account.address]);
  const usdt = await viem.deployContract("MockERC20", ["Tether", "USDT", 6]);
  const usdc = await viem.deployContract("MockERC20", ["USD Coin", "USDC", 6]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const now = (await publicClient.getBlock()).timestamp;
  const configs = PRESALE_ROUNDS.map(({price}, i) => ({
    price, startTime: now + 1000n + BigInt(i) * 1000n, endTime: now + 2000n + BigInt(i) * 1000n,
  })) as Configs;
  const tge = configs[4].endTime;
  const cliff = tge + 6000n;
  const end = cliff + 24000n;
  const vesting = await viem.deployContract("PresaleVesting", [sugar.address, owner.account.address, tge, cliff, end]);
  const deploy = (snapshot: Snapshot = EMPTY_SNAPSHOT, config = configs, oracle = feed.address, escrow = vesting.address) =>
    viem.deployContract("PresaleV2", [
      sugar.address, usdt.address, usdc.address, oracle, escrow, snapshot, owner.account.address, 3600n, config, CAP,
    ]);
  const presale = await deploy();
  await vesting.write.setPresale([presale.address]);
  const role = await sugar.read.TRANSFER_ROLE();
  // Only the escrow needs the legacy token's transfer role, for both directions.
  await sugar.write.grantRole([role, vesting.address]);
  const presaleBuyer = await viem.getContractAt("PresaleV2", presale.address, {client: {wallet: buyer}});
  const vestingBuyer = await viem.getContractAt("PresaleVesting", vesting.address, {client: {wallet: buyer}});
  for (const token of [usdt, usdc]) {
    await token.write.mint([buyer.account.address, parseUnits("200000000", 6)]);
    const payer = await viem.getContractAt("MockERC20", token.address, {client: {wallet: buyer}});
    await payer.write.approve([presale.address, maxUint256]);
  }
  return {owner, buyer, outsider, publicClient, sugar, usdt, usdc, feed, configs, tge, cliff, end,
    vesting, presale, presaleBuyer, vestingBuyer, role, deploy};
}

async function activeFixture() {
  const f = await deployFixture();
  await f.sugar.write.transfer([f.presale.address, TOTAL]);
  await f.presale.write.startRound([5, parseEther("0.75")]);
  await networkHelpers.time.increaseTo(f.configs[4].startTime);
  await f.feed.write.updateAnswer([3000n * 10n ** 8n]);
  return f;
}

async function legacyFixture() {
  const f = await deployFixture();
  const legacy = await viem.deployContract("Presale", [f.sugar.address, f.usdt.address, f.usdc.address, f.feed.address]);
  await f.sugar.write.grantRole([f.role, legacy.address]);
  await f.sugar.write.transfer([legacy.address, parseEther("10000")]);
  const oldBuyer = await viem.getContractAt("Presale", legacy.address, {client: {wallet: f.buyer}});
  const oldOutsider = await viem.getContractAt("Presale", legacy.address, {client: {wallet: f.outsider}});
  const usdcBuyer = await viem.getContractAt("MockERC20", f.usdc.address, {client: {wallet: f.buyer}});
  const usdcOutsider = await viem.getContractAt("MockERC20", f.usdc.address, {client: {wallet: f.outsider}});
  await usdcBuyer.write.approve([legacy.address, maxUint256]);
  await f.usdc.write.mint([f.outsider.account.address, parseUnits("1000", 6)]);
  await usdcOutsider.write.approve([legacy.address, maxUint256]);
  await legacy.write.startRound([1, parseEther("0.08")]);
  await oldBuyer.write.buyWithUSDC([parseUnits("80", 6)]); // 1000 SUGAR in the original wallet.
  await legacy.write.startRound([4, parseEther("0.72")]);
  await oldOutsider.write.buyWithUSDC([parseUnits("360", 6)]); // 500 SUGAR.
  const snapshot: Snapshot = {source: legacy.address, chainId: BigInt(await f.publicClient.getChainId()),
    blockNumber: await f.publicClient.getBlockNumber({cacheTime: 0}), soldByRound: [parseEther("1000"), 0n, 0n, parseEther("500")]};
  // The new administrator cannot manage the still-active old sale.
  await legacy.write.transferOwnership([f.outsider.account.address]);
  const vesting = await viem.deployContract("PresaleVesting", [f.sugar.address, f.owner.account.address, f.tge, f.cliff, f.end]);
  const presale = await f.deploy(snapshot, f.configs, f.feed.address, vesting.address);
  await vesting.write.setPresale([presale.address]);
  await f.sugar.write.grantRole([f.role, vesting.address]);
  await f.sugar.write.transfer([presale.address, CAP]);
  await usdcBuyer.write.approve([presale.address, maxUint256]);
  const presaleBuyer = await viem.getContractAt("PresaleV2", presale.address, {client: {wallet: f.buyer}});
  const vestingBuyer = await viem.getContractAt("PresaleVesting", vesting.address, {client: {wallet: f.buyer}});
  const sugarBuyer = await viem.getContractAt("MockRestrictedSugarCoin", f.sugar.address, {client: {wallet: f.buyer}});
  const sugarOutsider = await viem.getContractAt("MockRestrictedSugarCoin", f.sugar.address, {client: {wallet: f.outsider}});
  return {...f, legacy, oldBuyer, snapshot, presale, vesting, presaleBuyer, vestingBuyer, sugarBuyer, sugarOutsider};
}

async function activeLegacyFixture() {
  const f = await legacyFixture();
  await f.presale.write.startRound([5, parseEther("0.75")]);
  await networkHelpers.time.increaseTo(f.configs[4].startTime);
  await f.feed.write.updateAnswer([3000n * 10n ** 8n]);
  return f;
}

async function sealSnapshot(f: Awaited<ReturnType<typeof legacyFixture>>, claimed = parseEther("200"), otherClaimed = 0n) {
  await f.vesting.write.registerLegacySnapshot([[
    {beneficiary: f.buyer.account.address, amount: parseEther("1000"), alreadyClaimed: claimed},
    {beneficiary: f.outsider.account.address, amount: parseEther("500"), alreadyClaimed: otherClaimed},
  ]]);
  await f.vesting.write.sealLegacySnapshot();
}

describe("Independent round five and fixed-snapshot unified vesting", () => {
  it("matches the established New York calendar across DST and calendar-month vesting", () => {
    assert.equal(PRESALE_ROUNDS[4].startTime, 1782014400n);
    assert.equal(PRESALE_ROUNDS[4].endTime, 1800680400n);
    const ny = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    });
    assert.match(ny.format(new Date(Number(PRESALE_ROUNDS[4].startTime) * 1000)), /2026-06-21.*00/);
    assert.match(ny.format(new Date(Number(PRESALE_VESTING.tgeTimestamp) * 1000)), /2027-01-23.*00/);
    assert.match(ny.format(new Date(Number(PRESALE_VESTING.cliffEndTimestamp) * 1000)), /2027-07-23.*00/);
    assert.match(ny.format(new Date(Number(PRESALE_VESTING.vestingEndTimestamp) * 1000)), /2029-07-23.*00/);
  });

  it("initializes five inactive rounds of 50m and a total limit of 250m", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    assert.equal(await f.presale.read.TOTAL_CAP(), TOTAL);
    assert.equal(await f.presale.read.MAX_ROUNDS(), 5);
    for (let i = 1; i <= 5; i++) {
      assert.deepEqual(await f.presale.read.rounds([i]), [f.configs[i - 1].price, 0n, CAP, false]);
      assert.deepEqual(await f.presale.read.roundWindows([i]), [f.configs[i - 1].startTime, f.configs[i - 1].endTime]);
    }
  });

  it("rejects invalid fifth price, zero prices, invalid windows, overlaps and TGE mismatch", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    for (const [index, patch, error] of [
      [4, {price: parseEther("0.74")}, /Invalid fifth round price/],
      [0, {price: 0n}, /Invalid round config/],
      [0, {endTime: f.configs[0].startTime}, /Invalid round config/],
      [1, {startTime: f.configs[0].startTime}, /Overlapping rounds/],
      [4, {endTime: f.tge + 1n}, /TGE must follow sale/],
    ] as const) {
      const config = f.configs.map((r, i) => i === index ? {...r, ...patch} : {...r}) as Configs;
      await assert.rejects(f.deploy(EMPTY_SNAPSHOT, config), error);
    }
  });

  it("rejects wrong stablecoin decimals and invalid oracle configuration", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    const wrongToken = await viem.deployContract("MockERC20", ["Wrong", "BAD", 18]);
    const args = [f.sugar.address, wrongToken.address, f.usdc.address, f.feed.address, f.vesting.address,
      EMPTY_SNAPSHOT, f.owner.account.address, 3600n, f.configs, CAP] as const;
    await assert.rejects(viem.deployContract("PresaleV2", [...args]), /Stablecoins must use 6 decimals/);
    const feed = await viem.deployContract("MockV3Aggregator", [19, 3000n]);
    await assert.rejects(f.deploy(EMPTY_SNAPSHOT, f.configs, feed.address), /Unsupported feed decimals/);
    await assert.rejects(viem.deployContract("PresaleV2", [
      f.sugar.address, f.usdt.address, f.usdc.address, f.feed.address, f.vesting.address,
      EMPTY_SNAPSHOT, f.owner.account.address, 0n, f.configs, CAP,
    ]), /Invalid price age/);
  });

  it("rejects an escrow for a different token and invalid vesting schedules", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    const escrow = await viem.deployContract("PresaleVesting", [f.usdc.address, f.owner.account.address, f.tge, f.cliff, f.end]);
    await assert.rejects(f.deploy(EMPTY_SNAPSHOT, f.configs, f.feed.address, escrow.address), /Vesting token mismatch/);
    for (const [tge, cliff, end] of [[0n, 1n, 2n], [2n, 2n, 3n], [1n, 3n, 3n]]) {
      await assert.rejects(viem.deployContract("PresaleVesting", [f.sugar.address, f.owner.account.address, tge, cliff, end]), /Invalid schedule/);
    }
  });

  it("requires administrator, bound escrow, full round inventory, and the fixed price to activate", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    await assert.rejects(f.presaleBuyer.write.startRound([5, parseEther("0.75")]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.presaleBuyer.write.pauseRound(), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.presale.write.startRound([0, 1n]), /Invalid round/);
    await assert.rejects(f.presale.write.startRound([6, 1n]), /Invalid round/);
    await assert.rejects(f.presale.write.startRound([5, parseEther("0.72")]), /Price is fixed/);
    await assert.rejects(f.presale.write.startRound([5, parseEther("0.75")]), /Fund round inventory first/);
    const unbound = await viem.deployContract("PresaleVesting", [f.sugar.address, f.owner.account.address, f.tge, f.cliff, f.end]);
    const presale = await f.deploy(EMPTY_SNAPSHOT, f.configs, f.feed.address, unbound.address);
    await assert.rejects(presale.write.startRound([5, parseEther("0.75")]), /Bind vesting first/);
  });

  it("allows one binding by escrow owner and allocations only by its bound presale", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    await assert.rejects(f.vestingBuyer.write.setPresale([f.presale.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vesting.write.setPresale([f.presale.address]), /Presale already bound/);
    await assert.rejects(f.vesting.write.registerPurchase([f.buyer.account.address, 5, 1n]), /Only presale/);
    await assert.rejects(f.vestingBuyer.write.registerPurchase([f.buyer.account.address, 5, 1n]), /Only presale/);
  });

  it("checks escrow funding and prevents new allocations at TGE", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    await networkHelpers.impersonateAccount(f.presale.address);
    await networkHelpers.setBalance(f.presale.address, parseEther("1"));
    const caller = await viem.getWalletClient(f.presale.address);
    const escrow = await viem.getContractAt("PresaleVesting", f.vesting.address, {client: {wallet: caller}});
    await assert.rejects(escrow.write.registerPurchase([f.buyer.account.address, 5, 1n]), /Allocation not funded/);
    await assert.rejects(escrow.write.registerPurchase([zeroAddress, 5, 1n]), /Invalid allocation/);
    await assert.rejects(escrow.write.registerPurchase([f.buyer.account.address, 0, 1n]), /Invalid round/);
    await assert.rejects(escrow.write.registerPurchase([f.buyer.account.address, 6, 1n]), /Invalid round/);
    await networkHelpers.time.increaseTo(f.tge);
    await assert.rejects(escrow.write.registerPurchase([f.buyer.account.address, 5, 1n]), /Allocations closed/);
  });

  for (const currency of ["USDT", "USDC", "ETH"] as const) {
    it(`accepts ${currency}, keeps buyer tokens escrowed, and records cost and allocation`, async () => {
      const f = await networkHelpers.loadFixture(activeFixture);
      const amount = currency === "ETH" ? parseEther("0.025") : parseUnits("75", 6);
      const tx = currency === "ETH"
        ? await f.presaleBuyer.write.buyWithETH({value: amount})
        : currency === "USDT"
          ? await f.presaleBuyer.write.buyWithUSDT([amount])
          : await f.presaleBuyer.write.buyWithUSDC([amount]);
      await f.publicClient.waitForTransactionReceipt({hash: tx});
      assert.equal(await f.sugar.read.balanceOf([f.buyer.account.address]), 0n);
      assert.equal(await f.sugar.read.balanceOf([f.vesting.address]), parseEther("100"));
      assert.equal(await f.vesting.read.allocations([f.buyer.account.address]), parseEther("100"));
      assert.equal(await f.presale.read.purchasedTokens([f.buyer.account.address]), parseEther("100"));
      assert.equal(await f.presale.read.totalTokensSold(), parseEther("100"));
      assert.equal((await f.presale.read.rounds([5]) as RoundInfo)[1], parseEther("100"));
      const events = await f.presale.getEvents.TokensPurchased({}, {fromBlock: 0n});
      const args = events.at(-1)?.args as {currency: string; cost: bigint};
      assert.equal(args.currency, currency);
      assert.equal(args.cost, amount);
      if (currency === "ETH") assert.equal(await f.publicClient.getBalance({address: f.presale.address}), amount);
      else assert.equal(await (currency === "USDT" ? f.usdt : f.usdc).read.balanceOf([f.presale.address]), amount);
    });
  }

  it("adds repeated purchases to one funded allocation and rounds down fractional tokens", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.presaleBuyer.write.buyWithUSDT([parseUnits("1", 6)]);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("1", 6)]);
    const expected = 2n * (parseEther("1") * 4n / 3n);
    assert.equal(await f.vesting.read.allocations([f.buyer.account.address]), expected);
    assert.equal(await f.vesting.read.totalAllocated(), expected);
    assert.equal(await f.sugar.read.balanceOf([f.vesting.address]), expected);
  });

  it("rejects zero payments, dust ETH and stablecoin payments lacking allowance atomically", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await assert.rejects(f.presaleBuyer.write.buyWithETH({value: 0n}), /Send ETH/);
    await f.feed.write.updateAnswer([1n]);
    await assert.rejects(f.presaleBuyer.write.buyWithETH({value: 1n}), /Token amount is zero/);
    for (const method of ["buyWithUSDT", "buyWithUSDC"] as const) {
      await assert.rejects(f.presaleBuyer.write[method]([0n]), /Amount must be > 0/);
    }
    const outsider = await viem.getContractAt("PresaleV2", f.presale.address, {client: {wallet: f.outsider}});
    await assert.rejects(outsider.write.buyWithUSDC([parseUnits("75", 6)]), /ERC20InsufficientAllowance/);
    assert.equal(await f.presale.read.totalTokensSold(), 0n);
    assert.equal(await f.vesting.read.totalAllocated(), 0n);
  });

  it("blocks every currency before start, includes start, excludes end, and handles pause/resume", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    await f.sugar.write.transfer([f.presale.address, TOTAL]);
    await f.presale.write.startRound([5, parseEther("0.75")]);
    assert.equal(await f.presale.read.getTokensAmountPerETH(), 0n);
    for (const buy of [
      () => f.presaleBuyer.write.buyWithUSDT([1n]),
      () => f.presaleBuyer.write.buyWithUSDC([1n]),
      () => f.presaleBuyer.write.buyWithETH({value: 1n}),
    ]) await assert.rejects(buy(), /Round not open/);
    await networkHelpers.time.setNextBlockTimestamp(f.configs[4].startTime);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("0.75", 6)]);
    assert.equal((await f.publicClient.getBlock()).timestamp, f.configs[4].startTime);
    await f.presale.write.pauseRound();
    await assert.rejects(f.presaleBuyer.write.buyWithUSDC([1n]), /Round not open/);
    await f.presale.write.startRound([5, parseEther("0.75")]);
    await networkHelpers.time.increaseTo(f.configs[4].endTime - 2n);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("0.75", 6)]);
    assert.equal((await f.publicClient.getBlock()).timestamp, f.configs[4].endTime - 1n);
    await networkHelpers.time.increaseTo(f.configs[4].endTime);
    for (const buy of [
      () => f.presaleBuyer.write.buyWithUSDT([1n]),
      () => f.presaleBuyer.write.buyWithUSDC([1n]),
      () => f.presaleBuyer.write.buyWithETH({value: 1n}),
    ]) await assert.rejects(buy(), /Round not open/);
    assert.equal(await f.presale.read.getTokensAmountPerETH(), 0n);
    await assert.rejects(f.presale.write.startRound([5, parseEther("0.75")]), /Round ended/);
  });

  it("sells only the fifth 50m, rejects all historical rounds even without history, and cannot replenish sold capacity", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    for (let round = 1; round <= 4; round++) await assert.rejects(f.presale.write.startRound([round, f.configs[round - 1].price]), /Historical round/);
    await assert.rejects(f.presaleBuyer.write.buyWithUSDC([parseUnits("37500000", 6) + 1n]), /Round cap exceeded/);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("37500000", 6)]);
    await f.presale.write.pauseRound();
    await f.presale.write.startRound([5, parseEther("0.75")]);
    await assert.rejects(f.presaleBuyer.write.buyWithUSDC([1n]), /Round cap exceeded/);
    assert.equal(await f.presale.read.totalTokensSold(), CAP);
    assert.equal(await f.vesting.read.totalAllocated(), CAP);
  });

  it("validates ETH price and timestamp while stablecoin purchases remain independent of the feed", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    assert.equal(await f.presale.read.getLatestETHPrice(), parseEther("3000"));
    assert.equal(await f.presale.read.getTokensAmountPerETH(), parseEther("4000"));
    for (const price of [0n, -1n]) {
      await f.feed.write.updateAnswer([price]);
      await assert.rejects(f.presaleBuyer.write.buyWithETH({value: 1n}), /Invalid ETH price/);
    }
    await f.feed.write.updateAnswer([3000n * 10n ** 8n]);
    for (const timestamp of [0n, f.end]) {
      await f.feed.write.updateTimestamp([timestamp]);
      await assert.rejects(f.presale.read.getLatestETHPrice(), /Invalid oracle timestamp/);
    }
    const now = (await f.publicClient.getBlock()).timestamp;
    await f.feed.write.updateTimestamp([now - 3601n]);
    await assert.rejects(f.presaleBuyer.write.buyWithETH({value: 1n}), /ETH price stale/);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    assert.equal(await f.presale.read.totalTokensSold(), parseEther("100"));
  });

  it("normalizes an 18-decimal ETH/USD feed without the old hardcoded scale", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    const feed = await viem.deployContract("MockV3Aggregator", [18, parseEther("3000")]);
    const presale = await f.deploy(EMPTY_SNAPSHOT, f.configs, feed.address);
    assert.equal(await presale.read.getLatestETHPrice(), parseEther("3000"));
  });

  it("rolls back payment, counters and escrow allocations if token transfer permissions are missing", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.sugar.write.revokeRole([f.role, f.vesting.address]);
    const balanceBefore = await f.usdc.read.balanceOf([f.buyer.account.address]);
    await assert.rejects(f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]), /Trading is currently disabled/);
    await assert.rejects(f.presaleBuyer.write.buyWithETH({value: parseEther("0.025")}), /Trading is currently disabled/);
    assert.equal(await f.usdc.read.balanceOf([f.buyer.account.address]), balanceBefore);
    assert.equal(await f.usdc.read.balanceOf([f.presale.address]), 0n);
    assert.equal(await f.publicClient.getBalance({address: f.presale.address}), 0n);
    assert.equal(await f.presale.read.totalTokensSold(), 0n);
    assert.equal(await f.presale.read.purchasedTokens([f.buyer.account.address]), 0n);
    assert.equal(await f.vesting.read.totalAllocated(), 0n);
  });

  it("withdraws collected payments to owner and cannot withdraw active inventory or escrowed tokens", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    await f.presaleBuyer.write.buyWithETH({value: parseEther("0.025")});
    await assert.rejects(f.presaleBuyer.write.withdrawFunds([f.usdc.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.presale.write.withdrawFunds([f.sugar.address]), /Pause round/);
    const ownerBalance = await f.usdc.read.balanceOf([f.owner.account.address]) as bigint;
    await f.presale.write.withdrawFunds([f.usdc.address]);
    assert.equal(await f.usdc.read.balanceOf([f.owner.account.address]), ownerBalance + parseUnits("75", 6));
    await f.presale.write.withdrawFunds([zeroAddress]);
    assert.equal(await f.publicClient.getBalance({address: f.presale.address}), 0n);
    const events = await f.presale.getEvents.FundsWithdrawn({}, {fromBlock: 0n});
    assert.equal((events.at(-1)?.args as {amount: bigint}).amount, parseEther("0.025"));
    await f.presale.write.pauseRound();
    await f.presale.write.withdrawFunds([f.sugar.address]);
    assert.equal(await f.sugar.read.balanceOf([f.vesting.address]), parseEther("200"));
    await assert.rejects(f.presale.write.startRound([5, parseEther("0.75")]), /Fund round inventory first/);
  });

  it("locks through TGE and cliff even after global token trading is enabled", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    await f.sugar.write.enableTrading();
    for (const timestamp of [f.tge, f.cliff - 1n, f.cliff]) {
      await networkHelpers.time.increaseTo(timestamp);
      assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), 0n);
      await assert.rejects(f.vestingBuyer.simulate.claim(), /Nothing to claim/);
    }
    assert.equal(await f.sugar.read.balanceOf([f.buyer.account.address]), 0n);
  });

  it("releases linearly after cliff, tracks partial claims, and releases every remaining wei at end", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    const halfway = f.cliff + (f.end - f.cliff) / 2n;
    await networkHelpers.time.setNextBlockTimestamp(halfway);
    await f.vestingBuyer.write.claim();
    assert.equal(await f.sugar.read.balanceOf([f.buyer.account.address]), parseEther("50"));
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), parseEther("50"));
    assert.equal(await f.vesting.read.totalClaimed(), parseEther("50"));
    assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), 0n);
    const sugarBuyer = await viem.getContractAt("MockRestrictedSugarCoin", f.sugar.address, {client: {wallet: f.buyer}});
    await assert.rejects(sugarBuyer.write.transfer([f.outsider.account.address, 1n]), /Trading is currently disabled/);
    await networkHelpers.time.setNextBlockTimestamp(f.end);
    await f.vestingBuyer.write.claim();
    assert.equal(await f.sugar.read.balanceOf([f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.vesting.read.totalClaimed(), parseEther("100"));
    assert.equal(await f.sugar.read.balanceOf([f.vesting.address]), 0n);
    await assert.rejects(f.vestingBuyer.write.claim(), /Nothing to claim/);
  });

  it("keeps claim accounting unchanged if the token is paused and cannot release another buyer's allocation", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    await networkHelpers.time.increaseTo(f.end);
    await assert.rejects(f.vesting.write.claim(), /Nothing to claim/);
    await f.sugar.write.pause();
    await assert.rejects(f.vestingBuyer.write.claim(), /EnforcedPause/);
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), 0n);
    assert.equal(await f.vesting.read.totalClaimed(), 0n);
  });

  it("deploys while the old owner is unavailable and leaves the old active round untouched", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    assert.equal(await f.legacy.read.owner(), getAddress(f.outsider.account.address));
    await assert.rejects(f.legacy.write.pauseRound(), /OwnableUnauthorizedAccount/);
    assert.equal((await f.legacy.read.rounds([4]) as RoundInfo)[3], true);
    assert.equal(await f.presale.read.currentRoundIndex(), 5);
    assert.equal(await f.presale.read.legacyTokensSold(), parseEther("1500"));
    assert.equal(await f.vesting.read.legacySnapshotBlock(), f.snapshot.blockNumber);
    assert.equal(await f.vesting.read.legacySnapshotChainId(), f.snapshot.chainId);
    assert.equal(await f.vesting.read.previousPresale(), getAddress(f.legacy.address));
  });

  it("exports complete buyer records at the selected block and leaves prior settlements for explicit review", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    const {readPresaleSnapshot, snapshotEntries} = await import(new URL("../scripts/exportPresaleSnapshot.mjs", import.meta.url).href);
    await f.oldBuyer.write.buyWithUSDC([parseUnits("0.72", 6)]);
    const snapshot = await readPresaleSnapshot(f.publicClient, f.legacy.address, f.snapshot.blockNumber, {fromBlock: 0n, chunkSize: 10000});
    assert.equal(snapshot.totalTokensSold, parseEther("1500").toString());
    assert.equal(snapshot.records.length, 2);
    assert.equal(snapshot.rounds[3].isActive, true);
    assert.equal(snapshot.records.find((record: {beneficiary: string}) => record.beneficiary === getAddress(f.buyer.account.address)).amount, parseEther("1000").toString());
    assert.throws(() => snapshotEntries(snapshot), /Review alreadyClaimed/);
    await assert.rejects(readPresaleSnapshot(f.publicClient, f.legacy.address, f.snapshot.blockNumber, {buyers: [f.buyer.account.address]}), /complete fixed-block/);
    for (const record of snapshot.records) record.alreadyClaimed = "0";
    assert.equal(snapshotEntries(snapshot).length, 2);
    assert.throws(() => snapshotEntries({...snapshot, records: [snapshot.records[0], snapshot.records[0]]}), /Duplicate snapshot buyer/);
  });

  it("validates snapshot provenance, per-round caps, and empty snapshots without calling the source address", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    for (const [patch, error] of [
      [{chainId: 8453n}, /Snapshot chain mismatch/],
      [{blockNumber: 0n}, /Invalid snapshot block/],
      [{blockNumber: 999999999n}, /Invalid snapshot block/],
      [{soldByRound: [CAP + 1n, 0n, 0n, 0n]}, /Invalid legacy round/],
      [{source: zeroAddress}, /Invalid empty snapshot/],
    ] as const) await assert.rejects(f.deploy({...f.snapshot, ...patch}), error);
    await assert.rejects(f.deploy({...EMPTY_SNAPSHOT, soldByRound: [1n, 0n, 0n, 0n]}), /Invalid empty snapshot/);
    // A source address is provenance, not an oracle or a callable dependency.
    const detached = await f.deploy({...f.snapshot, source: f.outsider.account.address});
    assert.equal(await detached.read.legacyTokensSold(), parseEther("1500"));
  });

  it("rejects unsealed/incomplete snapshots and duplicate or invalid snapshot registration atomically", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    const entry = {beneficiary: f.buyer.account.address, amount: parseEther("1000"), alreadyClaimed: 0n};
    await assert.rejects(f.vesting.write.importLegacyAllocations([[entry.beneficiary]]), /Seal snapshot first/);
    await assert.rejects(f.vestingBuyer.write.migrateLegacyTokens(), /Seal snapshot first/);
    await assert.rejects(f.vestingBuyer.write.registerLegacySnapshot([[entry]]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vestingBuyer.write.sealLegacySnapshot(), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vesting.write.sealLegacySnapshot(), /Snapshot incomplete/);
    await assert.rejects(f.vesting.write.registerLegacySnapshot([[]]), /Empty import/);
    await assert.rejects(f.vesting.write.registerLegacySnapshot([[{...entry, beneficiary: zeroAddress}]]), /Invalid beneficiary/);
    for (const patch of [{amount: 0n}, {alreadyClaimed: parseEther("1001")}]) {
      await assert.rejects(f.vesting.write.registerLegacySnapshot([[{...entry, ...patch}]]), /Invalid legacy allocation/);
    }
    await assert.rejects(f.vesting.write.registerLegacySnapshot([[entry, entry]]), /Snapshot already registered/);
    assert.equal(await f.vesting.read.totalSnapshotRegistered(), 0n);
    await f.vesting.write.registerLegacySnapshot([[entry]]);
    await assert.rejects(f.vesting.write.registerLegacySnapshot([[entry]]), /Snapshot already registered/);
    await assert.rejects(f.vesting.write.registerLegacySnapshot([[{...entry, beneficiary: f.outsider.account.address}]]), /Legacy cap exceeded/);
    assert.equal(await f.vesting.read.totalSnapshotRegistered(), parseEther("1000"));
    await f.vesting.write.registerLegacySnapshot([[{...entry, beneficiary: f.outsider.account.address, amount: parseEther("500")}]]);
    await f.vesting.write.sealLegacySnapshot();
    await assert.rejects(f.vesting.write.registerLegacySnapshot([[entry]]), /Snapshot sealed/);
    await assert.rejects(f.vesting.write.sealLegacySnapshot(), /Snapshot sealed/);
  });

  it("freezes buyer amounts and prior claims despite post-cutoff old purchases and keeps new-only buyers out", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    await f.oldBuyer.write.buyWithUSDC([parseUnits("0.72", 6)]);
    const oldOwner = await viem.getContractAt("Presale", f.legacy.address, {client: {wallet: f.owner}});
    await f.usdc.write.approve([f.legacy.address, parseUnits("0.72", 6)]);
    await f.usdc.write.mint([f.owner.account.address, parseUnits("0.72", 6)]);
    await oldOwner.write.buyWithUSDC([parseUnits("0.72", 6)]);
    assert.equal(await f.legacy.read.totalTokensSold(), parseEther("1502"));
    await sealSnapshot(f);
    await f.sugarBuyer.write.transfer([f.vesting.address, parseEther("800")]);
    await f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]);
    assert.equal(await f.vesting.read.allocations([f.buyer.account.address]), parseEther("1000"));
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), parseEther("200"));
    assert.equal(await f.presale.read.totalTokensSold(), parseEther("1500"));
    await assert.rejects(f.vesting.write.importLegacyAllocations([[f.owner.account.address]]), /Not in snapshot/);
    await assert.rejects(f.vesting.write.migrateLegacyTokens(), /Not in snapshot/);
  });

  it("imports funded history in batches and prevents reset or double allocation across admin and wallet paths", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    await sealSnapshot(f);
    await f.sugarBuyer.write.transfer([f.vesting.address, parseEther("800")]);
    await f.sugarOutsider.write.transfer([f.vesting.address, parseEther("500")]);
    await assert.rejects(f.vestingBuyer.write.importLegacyAllocations([[f.buyer.account.address]]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vesting.write.importLegacyAllocations([[]]), /Empty import/);
    await assert.rejects(f.vesting.write.importLegacyAllocations([[zeroAddress]]), /Invalid beneficiary/);
    await assert.rejects(f.vesting.write.importLegacyAllocations([[f.buyer.account.address, f.buyer.account.address]]), /Legacy allocation already imported/);
    assert.equal(await f.vesting.read.totalAllocated(), 0n);
    await f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]);
    await f.vesting.write.importLegacyAllocations([[f.outsider.account.address]]);
    await assert.rejects(f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]), /Legacy allocation already imported/);
    await assert.rejects(f.vestingBuyer.write.migrateLegacyTokens(), /Legacy allocation already imported/);
    assert.equal(await f.vesting.read.totalLegacyAllocated(), parseEther("1500"));
    assert.equal(await f.vesting.read.totalClaimed(), parseEther("200"));
    assert.equal(await f.vesting.read.outstandingObligation(), parseEther("1300"));
    assert.equal(await f.presale.read.totalTokensSold(), parseEther("1500"));
  });

  it("requires separate historical backing and rolls back the entire import batch if underfunded", async () => {
    const f = await networkHelpers.loadFixture(activeLegacyFixture);
    await sealSnapshot(f);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    await assert.rejects(f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]), /Allocation not funded/);
    await f.sugarBuyer.write.transfer([f.vesting.address, parseEther("800")]);
    await assert.rejects(f.vesting.write.importLegacyAllocations([[f.buyer.account.address, f.outsider.account.address]]), /Allocation not funded/);
    assert.equal(await f.vesting.read.legacyImported([f.buyer.account.address]), false);
    assert.equal(await f.vesting.read.totalAllocated(), parseEther("100"));
    await f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]);
    assert.equal(await f.vesting.read.outstandingObligation(), parseEther("900"));
    assert.equal(await f.presale.read.totalTokensSold(), parseEther("1600"));
  });

  it("migrates only a wallet's sealed remaining amount atomically and blocks administrative replay", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    await sealSnapshot(f);
    await assert.rejects(f.vestingBuyer.write.migrateLegacyTokens(), /ERC20InsufficientAllowance/);
    assert.equal(await f.vesting.read.legacyImported([f.buyer.account.address]), false);
    await f.sugarBuyer.write.approve([f.vesting.address, parseEther("800")]);
    await f.vestingBuyer.write.migrateLegacyTokens();
    assert.equal(await f.sugar.read.balanceOf([f.buyer.account.address]), parseEther("200"));
    assert.equal(await f.vesting.read.allocations([f.buyer.account.address]), parseEther("1000"));
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), parseEther("200"));
    assert.equal(await f.vesting.read.outstandingObligation(), parseEther("800"));
    await assert.rejects(f.vestingBuyer.write.migrateLegacyTokens(), /Legacy allocation already imported/);
    await assert.rejects(f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]), /Legacy allocation already imported/);
  });

  it("rolls back wallet migration with insufficient tokens and accepts fully settled records without extra funding", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    await sealSnapshot(f, 0n, parseEther("500"));
    await f.sugarBuyer.write.transfer([f.owner.account.address, 1n]);
    await f.sugarBuyer.write.approve([f.vesting.address, parseEther("1000")]);
    await assert.rejects(f.vestingBuyer.write.migrateLegacyTokens(), /ERC20InsufficientBalance/);
    assert.equal(await f.vesting.read.legacyImported([f.buyer.account.address]), false);
    await f.vesting.write.importLegacyAllocations([[f.outsider.account.address]]);
    assert.equal(await f.vesting.read.totalClaimed(), parseEther("500"));
    assert.equal(await f.vesting.read.outstandingObligation(), 0n);
  });

  it("closes imports only after every sealed record is settled, and empty histories are already sealed/closed", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    await sealSnapshot(f, parseEther("1000"), parseEther("500"));
    await assert.rejects(f.vestingBuyer.write.closeLegacyImport(), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vesting.write.closeLegacyImport(), /Legacy import incomplete/);
    await f.vesting.write.importLegacyAllocations([[f.buyer.account.address, f.outsider.account.address]]);
    await f.vesting.write.closeLegacyImport();
    for (const call of [() => f.vesting.write.importLegacyAllocations([[]]), () => f.vestingBuyer.write.migrateLegacyTokens(), () => f.vesting.write.closeLegacyImport()]) {
      await assert.rejects(call(), /Legacy import closed/);
    }
    const standalone = await networkHelpers.loadFixture(deployFixture);
    assert.equal(await standalone.vesting.read.legacySnapshotSealed(), true);
    assert.equal(await standalone.vesting.read.legacyImportClosed(), true);
  });

  it("closes registration, sealing and allocation at TGE without changing fifth-round allocations", async () => {
    const f = await networkHelpers.loadFixture(activeLegacyFixture);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    await networkHelpers.time.increaseTo(f.tge);
    await assert.rejects(f.vesting.write.registerLegacySnapshot([[{beneficiary: f.buyer.account.address, amount: 1n, alreadyClaimed: 0n}]]), /Allocations closed/);
    await assert.rejects(f.vesting.write.sealLegacySnapshot(), /Allocations closed/);
    const g = await networkHelpers.loadFixture(activeLegacyFixture);
    await sealSnapshot(g);
    await networkHelpers.time.increaseTo(g.tge);
    await assert.rejects(g.vesting.write.importLegacyAllocations([[g.buyer.account.address]]), /Allocations closed/);
    await assert.rejects(g.vestingBuyer.write.migrateLegacyTokens(), /Allocations closed/);
  });

  it("combines partial old settlements and new purchases through one linear claim without offsetting new rights", async () => {
    const f = await networkHelpers.loadFixture(activeLegacyFixture);
    await sealSnapshot(f);
    await f.sugarBuyer.write.transfer([f.vesting.address, parseEther("800")]);
    await f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]);
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    await networkHelpers.time.setNextBlockTimestamp(f.cliff + (f.end - f.cliff) / 2n);
    await f.vestingBuyer.write.claim();
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), parseEther("550"));
    assert.equal(await f.vesting.read.legacyClaimedAmounts([f.buyer.account.address]), parseEther("500"));
    assert.equal(await f.vesting.read.outstandingObligation(), parseEther("550"));
    await assert.rejects(f.vestingBuyer.simulate.claim(), /Nothing to claim/);
    await networkHelpers.time.setNextBlockTimestamp(f.end);
    await f.vestingBuyer.write.claim();
    assert.equal(await f.vesting.read.totalClaimed(), parseEther("1100"));
    assert.equal(await f.sugar.read.balanceOf([f.buyer.account.address]), parseEther("1100"));
    assert.equal(await f.vesting.read.outstandingObligation(), 0n);
    await assert.rejects(f.vestingBuyer.write.claim(), /Nothing to claim/);
  });

  it("preserves new release for buyers whose history was fully settled before import", async () => {
    const f = await networkHelpers.loadFixture(activeLegacyFixture);
    await sealSnapshot(f, parseEther("1000"));
    await f.presaleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    await f.vesting.write.importLegacyAllocations([[f.buyer.account.address]]);
    await networkHelpers.time.setNextBlockTimestamp(f.cliff + (f.end - f.cliff) / 2n);
    await f.vestingBuyer.write.claim();
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), parseEther("1050"));
    await networkHelpers.time.setNextBlockTimestamp(f.end);
    await f.vestingBuyer.write.claim();
    assert.equal(await f.vesting.read.totalClaimed(), parseEther("1100"));
    assert.equal(await f.vesting.read.outstandingObligation(), 0n);
  });

  it("holds and releases the full 200m historical plus 50m fifth-round cap without double claims", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    const block = await f.publicClient.getBlockNumber({cacheTime: 0});
    const snapshot: Snapshot = {source: f.outsider.account.address, chainId: BigInt(await f.publicClient.getChainId()), blockNumber: block, soldByRound: [CAP, CAP, CAP, CAP]};
    const escrow = await viem.deployContract("PresaleVesting", [f.sugar.address, f.owner.account.address, f.tge, f.cliff, f.end]);
    const presale = await f.deploy(snapshot, f.configs, f.feed.address, escrow.address);
    await escrow.write.setPresale([presale.address]);
    await f.sugar.write.grantRole([f.role, escrow.address]);
    await f.sugar.write.transfer([escrow.address, CAP * 4n]);
    await escrow.write.registerLegacySnapshot([[{beneficiary: f.buyer.account.address, amount: CAP * 4n, alreadyClaimed: 0n}]]);
    await escrow.write.sealLegacySnapshot();
    await escrow.write.importLegacyAllocations([[f.buyer.account.address]]);
    await escrow.write.closeLegacyImport();
    await f.sugar.write.transfer([presale.address, CAP]);
    await presale.write.startRound([5, parseEther("0.75")]);
    const stableBuyer = await viem.getContractAt("MockERC20", f.usdc.address, {client: {wallet: f.buyer}});
    await stableBuyer.write.approve([presale.address, maxUint256]);
    await networkHelpers.time.increaseTo(f.configs[4].startTime);
    const buyerSale = await viem.getContractAt("PresaleV2", presale.address, {client: {wallet: f.buyer}});
    await buyerSale.write.buyWithUSDC([parseUnits("37500000", 6)]);
    assert.equal(await presale.read.totalTokensSold(), TOTAL);
    assert.equal(await escrow.read.totalAllocated(), TOTAL);
    await assert.rejects(buyerSale.write.buyWithUSDC([1n]), /Round cap exceeded/);
    const buyerEscrow = await viem.getContractAt("PresaleVesting", escrow.address, {client: {wallet: f.buyer}});
    await networkHelpers.time.setNextBlockTimestamp(f.end);
    await buyerEscrow.write.claim();
    assert.equal(await f.sugar.read.balanceOf([f.buyer.account.address]), TOTAL);
    assert.equal(await escrow.read.outstandingObligation(), 0n);
    await assert.rejects(buyerEscrow.write.claim(), /Nothing to claim/);
  });

  it("binds only matching escrow/token and deploys through Ignition to a separate admin with sales disabled", async () => {
    const f = await networkHelpers.loadFixture(deployFixture);
    const other = await viem.deployContract("PresaleVesting", [f.sugar.address, f.owner.account.address, f.tge, f.cliff, f.end]);
    await assert.rejects(other.write.setPresale([f.presale.address]), /Presale escrow mismatch/);
    const wrongToken = await viem.deployContract("PresaleVesting", [f.usdc.address, f.owner.account.address, f.tge, f.cliff, f.end]);
    await assert.rejects(wrongToken.write.setPresale([f.presale.address]), /Presale token mismatch/);
    const {presale, vesting} = await ignition.deploy(PresaleV2Module, {parameters: {PresaleV2Module: {
      saleToken: f.sugar.address, usdt: f.usdt.address, usdc: f.usdc.address, priceFeed: f.feed.address,
      admin: f.outsider.account.address, rounds: f.configs, tgeTimestamp: f.tge,
      cliffEndTimestamp: f.cliff, vestingEndTimestamp: f.end,
    }}}) as {presale: typeof f.presale; vesting: typeof f.vesting};
    assert.equal(await presale.read.owner(), getAddress(f.outsider.account.address));
    assert.equal(await vesting.read.owner(), getAddress(f.outsider.account.address));
    assert.equal(await vesting.read.presale(), getAddress(presale.address));
    assert.equal(await presale.read.currentRoundIndex(), 5);
    assert.equal(await presale.read.isRoundOpen(), false);
  });
});
