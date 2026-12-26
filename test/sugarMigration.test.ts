import {describe, it} from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";
import {getAddress, maxUint256, parseEther, parseUnits, zeroAddress, type Address} from "viem";
import {PRESALE_ROUNDS} from "../config/presale.js";
import SugarV2Module from "../ignition/modules/SugarV2.js";
// @ts-expect-error CLI helpers are JavaScript modules shared with the live rehearsal.
import {readPresaleSnapshot} from "../scripts/exportPresaleSnapshot.mjs";
// @ts-expect-error CLI helpers are JavaScript modules shared with the live rehearsal.
import {readMigrationSnapshot, migrationEntries} from "../scripts/exportSugarMigrationSnapshot.mjs";
// @ts-expect-error Parameter generation also runs directly under Node's native TypeScript support.
import {buildSugarV2Parameters, newYorkMidnight, addCalendarMonths} from "../scripts/prepareSugarV2Parameters.mjs";

const {viem, networkHelpers, ignition} = await hre.network.connect();
const OLD = parseEther("200000000");
const FIFTH = parseEther("50000000");
const TOTAL = OLD + FIFTH;
type Round = {price: bigint; startTime: bigint; endTime: bigint};
type Configs = [Round, Round, Round, Round, Round];
type Snapshot = {source: Address; chainId: bigint; blockNumber: bigint; soldByRound: readonly [bigint, bigint, bigint, bigint]};

async function legacyFixture() {
  const [owner, buyer, other, ordinary] = await viem.getWalletClients();
  const pc = await viem.getPublicClient({cacheTime: 0});
  const old = await viem.deployContract("MockRestrictedSugarCoin", [owner.account.address]);
  // The shared stress-test mock starts with 1bn; match the real old token's 200m supply.
  await old.write.burn([parseEther("800000000")]);
  const usdt = await viem.deployContract("MockERC20", ["Test USDT", "USDT", 6]);
  const usdc = await viem.deployContract("MockERC20", ["Test USDC", "USDC", 6]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const previous = await viem.deployContract("Presale", [old.address, usdt.address, usdc.address, feed.address]);
  await old.write.grantRole([await old.read.TRANSFER_ROLE(), previous.address]);
  await old.write.transfer([previous.address, parseEther("1500")]);
  for (const wallet of [buyer, other, ordinary]) {
    await usdc.write.mint([wallet.account.address, parseUnits("50000000", 6)]);
    await usdt.write.mint([wallet.account.address, parseUnits("1000", 6)]);
  }
  const buyerOld = await viem.getContractAt("Presale", previous.address, {client: {wallet: buyer}});
  const otherOld = await viem.getContractAt("Presale", previous.address, {client: {wallet: other}});
  const buyerUsdc = await viem.getContractAt("MockERC20", usdc.address, {client: {wallet: buyer}});
  const otherUsdc = await viem.getContractAt("MockERC20", usdc.address, {client: {wallet: other}});
  await buyerUsdc.write.approve([previous.address, maxUint256]);
  await otherUsdc.write.approve([previous.address, maxUint256]);
  await previous.write.startRound([1, parseEther("0.08")]);
  await buyerOld.write.buyWithUSDC([parseUnits("80", 6)]);
  await previous.write.startRound([4, parseEther("0.72")]);
  await otherOld.write.buyWithUSDC([parseUnits("360", 6)]);
  await old.write.transfer([ordinary.account.address, parseEther("100")]);
  const blockNumber = await pc.getBlockNumber({cacheTime: 0});
  const snapshot: Snapshot = {source: previous.address, chainId: BigInt(await pc.getChainId()), blockNumber,
    soldByRound: [parseEther("1000"), 0n, 0n, parseEther("500")]};
  await previous.write.transferOwnership(["0x000000000000000000000000000000000000dEaD"]);
  const now = (await pc.getBlock()).timestamp;
  const rounds = PRESALE_ROUNDS.map(({price}, i) => ({price,
    startTime: now + 100n + BigInt(i) * 100n, endTime: now + 200n + BigInt(i) * 100n,
  })) as Configs;
  const tge = rounds[4].endTime, cliff = tge + 100n, end = cliff + 1000n;
  return {owner, buyer, other, ordinary, old, previous, usdt, usdc, feed, pc, snapshot, rounds, tge, cliff, end};
}

async function system(f: Awaited<ReturnType<typeof legacyFixture>>, fund = true, snapshot = f.snapshot) {
  const token = await viem.deployContract("SugarCoinV2", ["SugarCoin", "SUGAR", f.owner.account.address, FIFTH]);
  const vesting = await viem.deployContract("SugarPresaleVesting", [token.address, f.owner.account.address, f.tge, f.cliff, f.end, FIFTH]);
  const migration = await viem.deployContract("SugarMigration", [f.old.address, token.address, vesting.address, f.owner.account.address, OLD]);
  const presale = await viem.deployContract("PresaleV2", [token.address, f.usdt.address, f.usdc.address, f.feed.address,
    vesting.address, snapshot, f.owner.account.address, 3600n, f.rounds, FIFTH]);
  await migration.write.bindPresale([presale.address]);
  await vesting.write.setSources([presale.address, migration.address]);
  await token.write.setTransferAgent([migration.address, true]);
  await token.write.setTransferAgent([vesting.address, true]);
  if (fund) await token.write.transfer([migration.address, OLD]);
  await token.write.transfer([presale.address, FIFTH]);
  const convert = await viem.getContractAt("SugarMigration", migration.address, {client: {wallet: f.buyer}});
  const oldBuyer = await viem.getContractAt("MockRestrictedSugarCoin", f.old.address, {client: {wallet: f.buyer}});
  const buyerSale = await viem.getContractAt("PresaleV2", presale.address, {client: {wallet: f.buyer}});
  const buyerVest = await viem.getContractAt("SugarPresaleVesting", vesting.address, {client: {wallet: f.buyer}});
  await oldBuyer.write.approve([migration.address, maxUint256]);
  const stable = await viem.getContractAt("MockERC20", f.usdc.address, {client: {wallet: f.buyer}});
  await stable.write.approve([presale.address, maxUint256]);
  const entries = [
    {beneficiary: f.owner.account.address, amount: OLD - parseEther("1600"), presaleAmount: 0n},
    {beneficiary: f.buyer.account.address, amount: parseEther("1000"), presaleAmount: parseEther("1000")},
    {beneficiary: f.other.account.address, amount: parseEther("500"), presaleAmount: parseEther("500")},
    {beneficiary: f.ordinary.account.address, amount: parseEther("100"), presaleAmount: 0n},
  ];
  return {...f, token, vesting, migration, presale, convert, oldBuyer, buyerSale, buyerVest, entries};
}

async function fixture() { return system(await legacyFixture()); }
async function sealedFixture() {
  const f = await fixture();
  await f.migration.write.registerSnapshot([f.entries]);
  await f.migration.write.sealSnapshot();
  return f;
}
async function activeFixture() {
  const f = await sealedFixture();
  await f.presale.write.startRound([5, parseEther("0.75")]);
  await networkHelpers.time.increaseTo(f.rounds[4].startTime);
  await f.feed.write.updateAnswer([3000n * 10n ** 8n]);
  return f;
}

describe("New SUGAR issue, burn migration and presale vesting", () => {
  it("exports complete fixed-block holder quotas, distinguishes unsold reserves and rejects incomplete or duplicate inputs", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    const history = await readPresaleSnapshot(f.pc, f.previous.address, f.snapshot.blockNumber,
      {buyers: [f.buyer.account.address, f.other.account.address]});
    const holders = [f.owner.account.address, f.buyer.account.address, f.other.account.address, f.ordinary.account.address];
    const snapshot = await readMigrationSnapshot(f.pc, history, {holders});
    const entries = migrationEntries(snapshot);
    assert.equal(entries.reduce((s: bigint, e: {amount: bigint}) => s + e.amount, 0n), OLD);
    assert.equal(entries.find((e: {beneficiary: Address}) => e.beneficiary === getAddress(f.buyer.account.address)).presaleAmount, parseEther("1000"));
    assert.equal(entries.find((e: {beneficiary: Address}) => e.beneficiary === getAddress(f.owner.account.address)).presaleAmount, 0n);
    // Old token delivery is not a prior new-token claim; the export has no such offset.
    assert.equal(snapshot.records.every((e: object) => !("alreadyClaimed" in e)), true);
    await assert.rejects(readMigrationSnapshot(f.pc, history, {holders: holders.slice(1)}), /complete fixed-block supply/);
    assert.throws(() => migrationEntries({...snapshot, records: [...snapshot.records, snapshot.records[0]]}), /duplicate holder/);
    assert.throws(() => migrationEntries({...snapshot, historicalTotal: "1"}), /complete fixed-block supply/);
    const manualPresale = {records: [{beneficiary: f.ordinary.account.address, amountTokens: "40"}]};
    const mixed = await readMigrationSnapshot(f.pc, history, {holders, manualPresale});
    assert.equal(mixed.manualPresaleTotal, parseEther("40").toString());
    assert.equal(mixed.historicalTotal, parseEther("1540").toString());
    await assert.rejects(readMigrationSnapshot(f.pc, history, {holders, manualPresale: {records: [...manualPresale.records, ...manualPresale.records]}}), /duplicate manual/);
  });

  it("derives all production caps and New York calendar dates from one editable configuration", () => {
    const config = {admin: zeroAddress, legacyToken: zeroAddress, usdt: zeroAddress, usdc: zeroAddress,
      priceFeed: zeroAddress, legacySnapshot: {}, legacySupplyAtSnapshot: OLD.toString(),
      fifthRoundTokens: "75000000", fifthStartNewYork: "2026-06-21", fifthEndNewYork: "2027-02-28"};
    const result = buildSugarV2Parameters(config), p = result.parameters.SugarV2Module;
    assert.equal(p.fifthRoundCap, `${parseEther("75000000")}n`);
    assert.equal(result.summary.totalSupplyTokens, "275000000");
    assert.equal(p.rounds[4].endTime, p.tgeTimestamp);
    assert.equal(result.summary.cliffEndNewYork, "2027-08-28");
    assert.equal(result.summary.vestingEndNewYork, "2029-08-28");
    assert.equal(newYorkMidnight("2027-01-23"), 1800680400n);
    assert.equal(newYorkMidnight("2027-07-23"), 1816315200n);
    assert.equal(newYorkMidnight("2027-03-15") - newYorkMidnight("2027-03-14"), 23n * 3600n);
    assert.equal(newYorkMidnight("2027-11-08") - newYorkMidnight("2027-11-07"), 25n * 3600n);
    assert.equal(addCalendarMonths("2027-08-31", 6), "2028-02-29");
    for (const fifthRoundTokens of ["0", "-1", "1.0000000000000000001"]) assert.throws(() => buildSugarV2Parameters({...config, fifthRoundTokens}), /cap|Tokens/);
    assert.throws(() => newYorkMidnight("2027-02-30"), /Invalid calendar date/);
    assert.throws(() => buildSugarV2Parameters({...config, fifthEndNewYork: "2026-06-20"}), /dates/);
  });

  it("uses a non-default fifth cap consistently in issuance, prefunding, sale limits and vesting through Ignition", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture), fifthCap = parseEther("75000000");
    const deployed = await ignition.deploy(SugarV2Module, {parameters: {SugarV2Module: {
      legacyToken: f.old.address, legacySnapshot: {...f.snapshot, soldByRound: [...f.snapshot.soldByRound]},
      legacySupplyAtSnapshot: OLD, fifthRoundCap: fifthCap, usdt: f.usdt.address, usdc: f.usdc.address,
      priceFeed: f.feed.address, rounds: f.rounds, tgeTimestamp: f.tge, cliffEndTimestamp: f.cliff, vestingEndTimestamp: f.end,
    }}}) as {token: Awaited<ReturnType<typeof fixture>>["token"]; migration: Awaited<ReturnType<typeof fixture>>["migration"];
      vesting: Awaited<ReturnType<typeof fixture>>["vesting"]; presale: Awaited<ReturnType<typeof fixture>>["presale"]};
    assert.equal(await deployed.token.read.totalSupply(), OLD + fifthCap);
    assert.equal(await deployed.token.read.balanceOf([deployed.presale.address]), fifthCap);
    assert.equal((await deployed.presale.read.rounds([5]) as readonly [bigint, bigint, bigint, boolean])[2], fifthCap);
    assert.equal((await deployed.presale.read.rounds([1]) as readonly [bigint, bigint, bigint, boolean])[2], FIFTH);
    assert.equal(await deployed.vesting.read.FIFTH_CAP(), fifthCap);
    assert.equal(await deployed.presale.read.TOTAL_CAP(), OLD + fifthCap);
    await f.usdc.write.mint([f.buyer.account.address, parseUnits("10000000", 6)]);
    const stable = await viem.getContractAt("MockERC20", f.usdc.address, {client: {wallet: f.buyer}});
    await stable.write.approve([deployed.presale.address, maxUint256]);
    await deployed.presale.write.startRound([5, parseEther("0.75")]);
    await networkHelpers.time.increaseTo(f.rounds[4].startTime);
    const sale = await viem.getContractAt("PresaleV2", deployed.presale.address, {client: {wallet: f.buyer}});
    await sale.write.buyWithUSDC([parseUnits("56250000", 6)]);
    assert.equal(await deployed.vesting.read.totalPurchased(), fifthCap);
    await assert.rejects(sale.write.buyWithUSDC([1n]), /Round cap exceeded/);
    await assert.rejects(viem.deployContract("SugarCoinV2", ["S", "S", f.owner.account.address, 0n]), /Invalid fifth round cap/);
  });

  it("issues exactly 250m once and separates the 200m converter reserve from fifth-round inventory", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    assert.equal(await f.token.read.totalSupply(), TOTAL);
    assert.equal(await f.old.read.totalSupply(), OLD);
    assert.equal(await f.token.read.balanceOf([f.migration.address]), OLD);
    assert.equal(await f.token.read.balanceOf([f.presale.address]), FIFTH);
    assert.equal(await f.token.read.balanceOf([f.owner.account.address]), 0n);
    assert.equal(await f.token.read.tradingEnabled(), false);
    const abi = (await hre.artifacts.readArtifact("SugarCoinV2")).abi;
    const methods: string[] = abi.filter((entry) => entry.type === "function").map((entry) => entry.name);
    assert.equal(methods.includes("mint"), false);
    assert.equal(await f.migration.read.legacySnapshotBlock(), f.snapshot.blockNumber);
  });

  it("binds sources only once by their owner and rejects direct historical/purchase registrations", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await assert.rejects(f.convert.write.bindPresale([f.presale.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.migration.write.bindPresale([f.presale.address]), /Presale already bound/);
    await assert.rejects(f.buyerVest.write.setSources([f.presale.address, f.migration.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.vesting.write.setSources([f.presale.address, f.migration.address]), /Sources already bound/);
    await assert.rejects(f.vesting.write.registerMigration([f.buyer.account.address, 1n]), /Only migration/);
    await assert.rejects(f.vesting.write.registerPurchase([f.buyer.account.address, 5, 1n]), /Only presale/);
  });

  it("requires a complete sealed holder snapshot and verifies presale classification independently of total supply", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await assert.rejects(f.convert.write.migrate([1n]), /Seal snapshot first/);
    await assert.rejects(f.migration.write.sealSnapshot(), /Snapshot incomplete/);
    await assert.rejects(f.convert.write.registerSnapshot([f.entries]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.migration.write.registerSnapshot([[]]), /Empty snapshot/);
    await assert.rejects(f.migration.write.registerSnapshot([[{...f.entries[1], beneficiary: zeroAddress}]]), /Invalid allocation/);
    await assert.rejects(f.migration.write.registerSnapshot([[{...f.entries[1], amount: 0n}]]), /Invalid allocation/);
    await assert.rejects(f.migration.write.registerSnapshot([[{...f.entries[1], presaleAmount: parseEther("1001")}]]), /Invalid presale amount/);
    await assert.rejects(f.migration.write.registerSnapshot([[f.entries[1], f.entries[1]]]), /Holder already registered/);
    assert.equal(await f.migration.read.totalSnapshotRegistered(), 0n);
    await assert.rejects(f.migration.write.registerSnapshot([[{...f.entries[0], amount: OLD + 1n}]]), /Snapshot supply exceeded/);
    // All holder balances can add up while the historical classification is still incomplete.
    await f.migration.write.registerSnapshot([f.entries.map(entry => ({...entry, presaleAmount: 0n}))]);
    await assert.rejects(f.migration.write.sealSnapshot(), /Snapshot incomplete/);
  });

  it("rejects snapshot rewrites and duplicate records before and after sealing", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await f.migration.write.registerSnapshot([[f.entries[0]]]);
    await assert.rejects(f.migration.write.registerSnapshot([[f.entries[0]]]), /Holder already registered/);
    await f.migration.write.registerSnapshot([f.entries.slice(1)]);
    await f.migration.write.sealSnapshot();
    await assert.rejects(f.migration.write.registerSnapshot([[f.entries[1]]]), /Snapshot sealed/);
    await assert.rejects(f.migration.write.sealSnapshot(), /Snapshot sealed/);
  });

  it("seals manual presales later without delaying fifth-round sales or changing the old contract's sales statistics", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await f.presale.write.startRound([5, parseEther("0.75")]);
    await networkHelpers.time.increaseTo(f.rounds[4].startTime);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    assert.equal(await f.migration.read.snapshotSealed(), false);
    assert.equal(await f.vesting.read.totalPurchased(), parseEther("100"));
    const entries = f.entries.map(e => e.beneficiary === f.ordinary.account.address ? {...e, presaleAmount: parseEther("40")} : e);
    await f.migration.write.registerSnapshot([entries]);
    await f.migration.write.sealSnapshot();
    assert.equal(await f.migration.read.onchainHistoricalTotal(), parseEther("1500"));
    assert.equal(await f.migration.read.historicalCap(), parseEther("1540"));
    assert.equal(await f.vesting.read.historicalCap(), parseEther("1540"));
    assert.equal(await f.presale.read.legacyTokensSold(), parseEther("1500"));
    assert.equal(await f.presale.read.totalTokensSold(), parseEther("1600"));
    const old = await viem.getContractAt("MockRestrictedSugarCoin", f.old.address, {client: {wallet: f.ordinary}});
    const convert = await viem.getContractAt("SugarMigration", f.migration.address, {client: {wallet: f.ordinary}});
    await old.write.approve([f.migration.address, parseEther("100")]);
    await convert.write.migrate([parseEther("100")]);
    assert.equal(await f.vesting.read.historicalAllocations([f.ordinary.account.address]), parseEther("40"));
    assert.equal(await f.token.read.balanceOf([f.ordinary.account.address]), parseEther("60"));
  });

  it("burns ordinary holders' old coins 1:1 without old transfer roles and sends new coins to the same wallet", async () => {
    const f = await networkHelpers.loadFixture(sealedFixture);
    assert.equal(await f.old.read.tradingEnabled(), false);
    assert.equal(await f.old.read.hasRole([await f.old.read.TRANSFER_ROLE(), f.migration.address]), false);
    const old = await viem.getContractAt("MockRestrictedSugarCoin", f.old.address, {client: {wallet: f.ordinary}});
    const converter = await viem.getContractAt("SugarMigration", f.migration.address, {client: {wallet: f.ordinary}});
    await old.write.approve([f.migration.address, parseEther("100")]);
    await converter.write.migrate([parseEther("100")]);
    assert.equal(await f.old.read.balanceOf([f.ordinary.account.address]), 0n);
    assert.equal(await f.old.read.totalSupply(), OLD - parseEther("100"));
    assert.equal(await f.token.read.balanceOf([f.ordinary.account.address]), parseEther("100"));
    assert.equal(await f.vesting.read.allocations([f.ordinary.account.address]), 0n);
    assert.equal(await f.migration.read.totalMigratedToVesting(), 0n);
    const fresh = await viem.getContractAt("SugarCoinV2", f.token.address, {client: {wallet: f.ordinary}});
    await assert.rejects(fresh.write.transfer([f.buyer.account.address, 1n]), /Trading is currently disabled/);
  });

  it("locks historical presale conversions first, including partial migrations, without treating old delivery as a new claim", async () => {
    const f = await networkHelpers.loadFixture(sealedFixture);
    await f.convert.write.migrate([parseEther("600")]);
    await f.convert.write.migrate([parseEther("400")]);
    assert.equal(await f.old.read.balanceOf([f.buyer.account.address]), 0n);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 0n);
    assert.equal(await f.vesting.read.historicalAllocations([f.buyer.account.address]), parseEther("1000"));
    assert.equal(await f.vesting.read.claimedAmounts([f.buyer.account.address]), 0n);
    assert.equal(await f.migration.read.historicalMigrated([f.buyer.account.address]), parseEther("1000"));
    await assert.rejects(f.convert.write.migrate([1n]), /Snapshot quota exceeded/);
    assert.equal(await f.migration.read.totalMigrated(), parseEther("1000"));
  });

  it("does not let post-cutoff transfers create new migration quotas or bypass the historical lock", async () => {
    const f = await networkHelpers.loadFixture(sealedFixture);
    await f.old.write.transfer([f.buyer.account.address, 1n]);
    await f.convert.write.migrate([parseEther("1000")]);
    await assert.rejects(f.convert.write.migrate([1n]), /Snapshot quota exceeded/);
    assert.equal(await f.old.read.balanceOf([f.buyer.account.address]), 1n);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 0n);
  });

  it("splits a mixed holder's quota into historical locked rights and ordinary replacement coins", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    await f.old.write.transfer([f.buyer.account.address, parseEther("100")]);
    const entries = f.entries.map(entry => entry.beneficiary === f.buyer.account.address ? {...entry, amount: entry.amount + parseEther("100")}
      : entry.beneficiary === f.owner.account.address ? {...entry, amount: entry.amount - parseEther("100")} : entry);
    await f.migration.write.registerSnapshot([entries]);
    await f.migration.write.sealSnapshot();
    await f.convert.write.migrate([parseEther("1100")]);
    assert.equal(await f.vesting.read.allocations([f.buyer.account.address]), parseEther("1000"));
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.migration.read.totalMigrated(), parseEther("1100"));
  });

  it("requires old-token approval, positive amounts and actual balances, reverting all counters on failure", async () => {
    const f = await networkHelpers.loadFixture(sealedFixture);
    await f.oldBuyer.write.approve([f.migration.address, 0n]);
    await assert.rejects(f.convert.write.migrate([1n]), /ERC20InsufficientAllowance/);
    await assert.rejects(f.convert.write.migrate([0n]), /Amount must be positive/);
    await f.oldBuyer.write.approve([f.migration.address, maxUint256]);
    await f.oldBuyer.write.transfer([f.owner.account.address, 1n]);
    await assert.rejects(f.convert.write.migrate([parseEther("1000")]), /ERC20InsufficientBalance/);
    assert.equal(await f.migration.read.totalMigrated(), 0n);
    assert.equal(await f.old.read.totalSupply(), OLD);
    assert.equal(await f.vesting.read.totalAllocated(), 0n);
  });

  it("keeps old coins, supply and approvals intact if the new reserve is absent or either token is paused", async () => {
    const f = await networkHelpers.loadFixture(sealedFixture);
    await f.token.write.pause();
    await assert.rejects(f.convert.write.migrate([parseEther("1000")]), /EnforcedPause/);
    assert.equal(await f.old.read.totalSupply(), OLD);
    assert.equal(await f.old.read.balanceOf([f.buyer.account.address]), parseEther("1000"));
    assert.equal(await f.old.read.allowance([f.buyer.account.address, f.migration.address]), maxUint256);
    assert.equal(await f.migration.read.totalMigrated(), 0n);
    await f.token.write.unpause();
    await f.old.write.pause();
    await assert.rejects(f.convert.write.migrate([1n]), /EnforcedPause/);
    const g = await system(await legacyFixture(), false);
    await g.migration.write.registerSnapshot([g.entries]);
    await g.migration.write.sealSnapshot();
    await assert.rejects(g.convert.write.migrate([1n]), /Reserve not funded/);
    assert.equal(await g.old.read.totalSupply(), OLD);
  });

  for (const currency of ["ETH", "USDT", "USDC"] as const) it(`funds and registers fifth-round ${currency} purchases in the new asset`, async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    if (currency === "ETH") await f.buyerSale.write.buyWithETH({value: parseEther("0.025")});
    else {
      const stable = await viem.getContractAt("MockERC20", (currency === "USDT" ? f.usdt : f.usdc).address, {client: {wallet: f.buyer}});
      await stable.write.approve([f.presale.address, parseUnits("75", 6)]);
      await f.buyerSale.write[currency === "USDT" ? "buyWithUSDT" : "buyWithUSDC"]([parseUnits("75", 6)]);
    }
    assert.equal(await f.vesting.read.allocations([f.buyer.account.address]), parseEther("100"));
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 0n);
    assert.equal(await f.token.read.balanceOf([f.migration.address]), OLD);
    assert.equal(await f.old.read.totalSupply(), OLD);
    assert.equal(await f.presale.read.totalTokensSold(), parseEther("1600"));
  });

  it("combines historical conversion and fifth-round purchases through the same cliff and partial/final claims", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    const receipt = await viem.getContractAt("SugarPresaleReceipt", await f.vesting.read.receiptToken() as Address);
    await f.convert.write.migrate([parseEther("1000")]);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    assert.equal(await receipt.read.balanceOf([f.buyer.account.address]), parseEther("1100"));
    assert.equal(await receipt.read.totalSupply(), await f.vesting.read.outstandingObligation());
    await f.token.write.enableTrading();
    for (const time of [f.tge, f.cliff]) {
      await networkHelpers.time.increaseTo(time);
      assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), 0n);
      await assert.rejects(f.buyerVest.simulate.claim(), /Nothing to claim/);
    }
    await networkHelpers.time.setNextBlockTimestamp(f.cliff + 500n);
    await f.buyerVest.write.claim();
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("550"));
    assert.equal(await receipt.read.balanceOf([f.buyer.account.address]), parseEther("550"));
    await networkHelpers.time.setNextBlockTimestamp(f.end);
    await f.buyerVest.write.claim();
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("1100"));
    assert.equal(await f.vesting.read.outstandingObligation(), 0n);
    assert.equal(await receipt.read.totalSupply(), 0n);
    await assert.rejects(f.buyerVest.write.claim(), /Nothing to claim/);
  });

  it("preserves migration rights after TGE and full release without resetting or double-paying earlier new-token claims", async () => {
    const f = await networkHelpers.loadFixture(activeFixture);
    await f.buyerSale.write.buyWithUSDC([parseUnits("75", 6)]);
    await networkHelpers.time.setNextBlockTimestamp(f.cliff + 500n);
    await f.buyerVest.write.claim();
    await networkHelpers.time.increaseTo(f.end);
    await f.convert.write.migrate([parseEther("1000")]);
    assert.equal(await f.vesting.read.claimableAmount([f.buyer.account.address]), parseEther("1050"));
    await f.buyerVest.write.claim();
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), parseEther("1100"));
    const ordinaryOld = await viem.getContractAt("MockRestrictedSugarCoin", f.old.address, {client: {wallet: f.ordinary}});
    await ordinaryOld.write.approve([f.migration.address, parseEther("100")]);
    const ordinaryMigration = await viem.getContractAt("SugarMigration", f.migration.address, {client: {wallet: f.ordinary}});
    await ordinaryMigration.write.migrate([parseEther("100")]);
    assert.equal(await f.token.read.balanceOf([f.ordinary.account.address]), parseEther("100"));
    assert.equal(await f.vesting.read.allocations([f.ordinary.account.address]), 0n);
  });

  it("supports the full 200m burned migration plus 50m fifth round using exactly the new 250m supply", async () => {
    const f = await legacyFixture();
    const freshOld = await viem.deployContract("MockRestrictedSugarCoin", [f.owner.account.address]);
    await freshOld.write.burn([parseEther("800000000")]);
    await freshOld.write.transfer([f.buyer.account.address, OLD]);
    const block = await f.pc.getBlockNumber({cacheTime: 0});
    const g = await system({...f, old: freshOld}, true, {...f.snapshot, blockNumber: block, soldByRound: [FIFTH, FIFTH, FIFTH, FIFTH]});
    await g.migration.write.registerSnapshot([[{beneficiary: f.buyer.account.address, amount: OLD, presaleAmount: OLD}]]);
    await g.migration.write.sealSnapshot();
    await g.convert.write.migrate([OLD]);
    assert.equal(await freshOld.read.totalSupply(), 0n);
    assert.equal(await g.token.read.balanceOf([g.migration.address]), 0n);
    await g.presale.write.startRound([5, parseEther("0.75")]);
    await networkHelpers.time.increaseTo(f.rounds[4].startTime);
    await g.buyerSale.write.buyWithUSDC([parseUnits("37500000", 6)]);
    assert.equal(await g.token.read.balanceOf([g.vesting.address]), TOTAL);
    assert.equal(await g.vesting.read.totalAllocated(), TOTAL);
    assert.equal(await g.presale.read.totalTokensSold(), TOTAL);
    await networkHelpers.time.increaseTo(f.end);
    await g.buyerVest.write.claim();
    assert.equal(await g.token.read.balanceOf([f.buyer.account.address]), TOTAL);
    assert.equal(await g.token.read.totalSupply(), TOTAL);
    await assert.rejects(g.buyerVest.write.claim(), /Nothing to claim/);
    await assert.rejects(g.convert.write.migrate([1n]), /Snapshot quota exceeded/);
  });

  it("deploys and funds all four components through Ignition before handing ownership to the selected admin", async () => {
    const f = await networkHelpers.loadFixture(legacyFixture);
    const {token, migration, vesting, presale} = await ignition.deploy(SugarV2Module, {parameters: {SugarV2Module: {
      legacyToken: f.old.address, legacySnapshot: {...f.snapshot, soldByRound: [...f.snapshot.soldByRound]}, legacySupplyAtSnapshot: OLD,
      usdt: f.usdt.address, usdc: f.usdc.address, priceFeed: f.feed.address, rounds: f.rounds,
      tgeTimestamp: f.tge, cliffEndTimestamp: f.cliff, vestingEndTimestamp: f.end, admin: f.other.account.address,
    }}}) as {token: Awaited<ReturnType<typeof fixture>>["token"]; migration: Awaited<ReturnType<typeof fixture>>["migration"];
      vesting: Awaited<ReturnType<typeof fixture>>["vesting"]; presale: Awaited<ReturnType<typeof fixture>>["presale"]};
    for (const contract of [token, migration, vesting, presale]) assert.equal(await contract.read.owner(), getAddress(f.other.account.address));
    assert.equal(await token.read.balanceOf([migration.address]), OLD);
    assert.equal(await token.read.balanceOf([presale.address]), FIFTH);
    assert.equal(await token.read.balanceOf([f.owner.account.address]), 0n);
    assert.equal(await token.read.transferAgents([f.owner.account.address]), false);
    assert.equal(await vesting.read.migration(), getAddress(migration.address));
    assert.equal(await presale.read.isRoundOpen(), false);
  });
});
