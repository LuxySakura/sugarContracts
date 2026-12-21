import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {keccak256, parseUnits, stringToHex, zeroHash} from "viem";

const {viem, networkHelpers} = await network.connect("hardhatMainnet");
const [admin, supply, publisher, ops, treasury, buyer, other] = await viem.getWalletClients();
const client = await viem.getPublicClient({cacheTime: 0});
const now = async () => (await client.getBlock()).timestamp;
const ref = (label: string) => keccak256(stringToHex(label));
const cash = (n: number) => parseUnits(String(n), 6);
const day = 86400n;
const me = {account: buyer.account};
const operator = {account: ops.account};
const finance = {account: treasury.account};
const reporter = {account: supply.account};
const pricing = {account: publisher.account};

async function fixture() {
  const usd = await viem.deployContract("MockERC20", ["Local USD", "USD", 6]);
  const pool = await viem.deployContract("CommoditySupplyPool", [
    admin.account.address, ref("IC45"), ref("Santos"), 10n * day,
  ]);
  await pool.write.grantRole([await pool.read.SUPPLY_ROLE(), supply.account.address]);
  await pool.write.grantRole([await pool.read.PAUSER_ROLE(), ops.account.address]);
  async function series(name: string, kg: bigint, step: bigint, grade = "IC45", priced = true) {
    const token = await viem.deployContract("SugarGoodsToken", [name, name, admin.account.address, kg, grade]);
    const sale = await viem.deployContract("CommodityController", [
      admin.account.address, pool.address, token.address, usd.address, treasury.account.address,
      ref(name + " terms v1"), step, 2n * day,
    ]);
    await token.write.bindController([sale.address]);
    await pool.write.registerSeries([sale.address]);
    await sale.write.grantRole([await sale.read.PRICE_ROLE(), publisher.account.address]);
    await sale.write.grantRole([await sale.read.OPERATIONS_ROLE(), ops.account.address]);
    await sale.write.grantRole([await sale.read.GRANT_ROLE(), ops.account.address]);
    if (priced) {
      const at = (await now()) + 1n;
      await networkHelpers.time.setNextBlockTimestamp(at);
      await sale.write.publishQuote([at, at + 90n * day, cash(480), cash(20), ref(name + " reference")], pricing);
    }
    await usd.write.approve([sale.address, cash(10_000)], me);
    await token.write.approve([sale.address, 100n], me);
    return {token, sale};
  }
  const a = await series("Tonne", 1000n, 1n);
  const b = await series("Quarter", 250n, 4n);
  const measuredAt = await now();
  const report = {
    measuredAt, expires: measuredAt + 100n * day, supplyThrough: measuredAt + 110n * day,
    warehouseBps: 8000, supplyBps: 5000, warehouseKg: 100_000n, inventoryKg: 8_000n,
    netOutputKg: 16_000n, externalObligationsKg: 1750n, deliveredAtMeasurement: 0n, evidence: ref("audit 1"),
  };
  await pool.write.publishReport([report], reporter);
  await usd.write.mint([buyer.account.address, cash(10_000)]);
  return {pool, usd, a, b, report, series};
}

async function pickedUp() {
  const state = await fixture();
  const {a: {sale}, pool, report} = state;
  await pool.write.publishReport([{...report, supplyBps: 10_000, inventoryKg: 10_000n, netOutputKg: 0n,
    externalObligationsKg: 0n, expires: (await now()) + day, evidence: ref("limited supply")}], reporter);
  await sale.write.buy([10n, 1n, 2n, cash(5000)], me);
  await sale.write.requestPickup([10n, ref("application")], me);
  return {...state, first: await sale.read.order([1n])};
}

describe("Commodity series and obligations", () => {
  it("separates supply, pricing, operations and pause authority and rejects invalid reports", async () => {
    const {pool, report, series, a} = await networkHelpers.loadFixture(fixture);
    await assert.rejects(series("Wrong grade", 1000n, 1n, "VHP"), /Invalid series/);
    await assert.rejects(pool.write.registerSeries([a.sale.address]), /Invalid series/);
    await assert.rejects(pool.write.publishReport([report], pricing), /AccessControlUnauthorizedAccount/);
    await assert.rejects(a.sale.write.publishQuote([await now(), report.expires, 1n, 0n, ref("x")], operator),
      /AccessControlUnauthorizedAccount/);
    await assert.rejects(a.sale.write.grantGoods([buyer.account.address, 1n, 1n, ref("gift")], me),
      /AccessControlUnauthorizedAccount/);
    await assert.rejects(pool.write.reserve([1n, 1n, zeroHash], me), /Inactive series/);
    await assert.rejects(pool.write.settle([1n, ref("fake"), true], operator), /Invalid settlement/);
    await assert.rejects(pool.write.publishReport([{...report, supplyBps: 10001}], reporter), /Invalid report/);
    await assert.rejects(pool.write.publishReport([{...report, supplyThrough: report.expires}], reporter), /Invalid report/);
    await assert.rejects(pool.write.publishReport([report], reporter), /duplicate evidence/);
    await pool.write.suspendSeries([a.sale.address, true], operator);
    await assert.rejects(a.sale.write.buy([1n, 1n, 1n, cash(500)], me), /Inactive series/);
    await assert.rejects(pool.write.suspendSeries([a.sale.address, false], operator), /AccessControlUnauthorizedAccount/);
    await pool.write.suspendSeries([a.sale.address, false]);
    await pool.write.pause(operator);
    await assert.rejects(a.sale.write.grantGoods([buyer.account.address, 1n, 1n, ref("gift")], operator), /EnforcedPause/);
    await pool.write.unpause();
    assert.equal(await a.sale.read.availableUnits(), 10n);
  });

  it("charges the same kg allowance for different series, gifts and outstanding legacy rights", async () => {
    const {pool, usd, a, b, report} = await networkHelpers.loadFixture(fixture);
    // min(80,000, 0.5*(8,000+16,000)) - 1,750. Sale step is four quarter-ton units.
    assert.equal(await pool.read.availableKg(), 10_250n);
    assert.equal(await a.sale.read.availableUnits(), 10n);
    assert.equal(await b.sale.read.availableUnits(), 40n);
    await assert.rejects(b.sale.write.buy([3n, 1n, 1n, cash(1500)], me), /Invalid step/);
    await assert.rejects(a.sale.write.buy([6n, 1n, 1n, cash(2999)], me), /Cost exceeds limit/);
    await a.sale.write.buy([6n, 1n, 1n, cash(3000)], me);
    assert.equal(await usd.read.balanceOf([treasury.account.address]), cash(3000));
    assert.equal(await b.sale.read.availableUnits(), 16n);
    await b.sale.write.grantGoods([other.account.address, 8n, 1n, ref("gift")], operator);
    await assert.rejects(a.sale.write.grantGoods([other.account.address, 1n, 1n, ref("gift")], operator),
      /duplicate evidence/);
    await assert.rejects(a.sale.write.buy([3n, 1n, 1n, cash(1500)], me), /Insufficient supply/);
    await pool.write.publishReport([{...report, warehouseKg: 10_000n, warehouseBps: 9000,
      externalObligationsKg: 0n, evidence: ref("warehouse limit")}], reporter);
    await assert.rejects(a.sale.write.buy([1n, 1n, 1n, cash(500)], me), /Insufficient supply/);
    await a.sale.write.buy([1n, 1n, 2n, cash(500)], me);
    assert.equal(await pool.read.outstandingKg(), 9000n);
    assert.equal(await pool.read.availableKg(), 0n);
    assert.equal(await pool.read.seriesOutstandingKg([b.sale.address]), 2000n);
    assert.equal(await b.token.read.balanceOf([other.account.address]), 8n);
  });

  it("shows supply separately and refuses stale data or an extension of the same market reading", async () => {
    const {series} = await networkHelpers.loadFixture(fixture);
    const {sale} = await series("Unpriced", 1000n, 1n, "IC45", false);
    assert.equal(await sale.read.capacityUnits(), 10n);
    assert.equal(await sale.read.availableUnits(), 0n);
    await assert.rejects(sale.write.buy([1n, 0n, 1n, cash(500)], me), /Stale quote/);
    const at = await now();
    const price = [cash(500), 0n, ref("market")] as const;
    await assert.rejects(sale.write.publishQuote([at - 90n * day, at + day, ...price], pricing), /Invalid quote/);
    await assert.rejects(sale.write.publishQuote([at, at + 90n * day + 1n, ...price], pricing), /Invalid quote/);
    await sale.write.publishQuote([at, at + 2n * day, ...price], pricing);
    await sale.write.publishQuote([at, at + day, ...price], pricing);
    await assert.rejects(sale.write.publishQuote([at, at + 2n * day, ...price], pricing), /Source expiry extended/);
    assert.equal(await sale.read.availableUnits(), 10n);
    await networkHelpers.time.increaseTo(at + day);
    assert.equal(await sale.read.capacityUnits(), 10n);
    assert.equal(await sale.read.availableUnits(), 0n);
    await assert.rejects(sale.write.publishQuote([at, at + 2n * day, ...price], pricing), /Source expiry extended/);
    await sale.write.publishQuote([await now(), at + 2n * day, ...price], pricing);
    assert.equal(await sale.read.availableUnits(), 10n);
  });

  it("bounds source age and 90-day quotes without repricing transferable rights", async () => {
    const {a: {sale, token}, pool} = await networkHelpers.loadFixture(fixture);
    const account = buyer.account.address;
    const [, published, expires] = await sale.read.quote();
    assert.equal(expires - published, 90n * day);
    await sale.write.buy([1n, 1n, 1n, cash(500)], me);
    // Failed gas estimation does not mine a block. Test the latest mined
    // timestamp directly at each exclusive boundary.
    await networkHelpers.time.increaseTo(expires - 1n);
    await sale.simulate.buy([1n, 1n, 1n, cash(500)], {account});
    await networkHelpers.time.increaseTo(expires);
    await assert.rejects(sale.simulate.buy([1n, 1n, 1n, cash(500)], {account}), /Stale quote/);
    assert.equal(await sale.read.availableUnits(), 0n);
    assert.equal(await sale.read.capacityUnits(), 9n);
    const at = await now();
    assert.equal(at, expires);
    await assert.rejects(sale.write.publishQuote([at, at, cash(800), 0n, ref("stale")], pricing), /Invalid quote/);
    await sale.write.publishQuote([at, at + day, cash(800), 0n, ref("new price")], pricing);
    await assert.rejects(sale.write.buy([1n, 1n, 1n, cash(800)], me), /Stale quote/);
    await networkHelpers.time.increaseTo(at + day - 1n);
    await sale.simulate.buy([1n, 2n, 1n, cash(800)], {account});
    await networkHelpers.time.increaseTo(at + day);
    await assert.rejects(sale.simulate.buy([1n, 2n, 1n, cash(800)], {account}), /Stale quote/);
    await token.write.transfer([other.account.address, 1n], me);
    await token.write.approve([sale.address, 1n], {account: other.account});
    await sale.write.requestPickup([1n, ref("transferee")], {account: other.account});
    assert.equal(await pool.read.outstandingKg(), 1000n);
    assert.equal((await sale.read.order([1n])).units, 1n);
    assert.equal(await sale.read.terms(), ref("Tonne terms v1"));
  });

  it("retains 7 overdue tonnes after acceptance of 3, and reconciles late proof against new reports", async () => {
    const {a: {sale, token}, first, pool, report} = await networkHelpers.loadFixture(pickedUp);
    assert.equal(first.reviewDue, first.appliedAt + 2n * day);
    assert.equal(first.due, first.appliedAt + 10n * day);
    assert.equal(first.delivered, 0n);
    assert.equal(await token.read.balanceOf([sale.address]), 10n);
    await assert.rejects(sale.write.proposeDelivery([1n, 3n, ref("A")], operator), /Review required/);
    await sale.write.approvePickup([1n, ref("review")], operator);
    await sale.write.proposeDelivery([1n, 3n, ref("A")], operator);
    await assert.rejects(sale.write.acceptProposal([1n, 1n], operator), /Invalid acceptance/);
    assert.equal(await pool.read.outstandingKg(), 10_000n);
    await sale.write.acceptProposal([1n, 1n], me);
    assert.equal(await pool.read.availableKg(), 0n);
    assert.equal(await pool.read.outstandingKg(), 7000n);
    await assert.rejects(sale.write.acceptProposal([1n, 1n], me), /Invalid acceptance/);
    await assert.rejects(sale.write.proposeDelivery([1n, 1n, ref("A")], operator), /Duplicate evidence/);
    await assert.rejects(sale.write.proposeDelivery([1n, 8n, ref("B")], operator), /Invalid units/);
    await networkHelpers.time.increaseTo(first.due + 1n);
    assert.equal(await sale.read.overdue([1n]), true);
    assert.equal(await token.read.balanceOf([sale.address]), 7n);
    await assert.rejects(sale.write.buy([1n, 1n, 2n, cash(500)], me), /Insufficient supply/);
    await pool.write.pause(operator);
    await sale.write.proposeDelivery([1n, 2n, ref("B")], operator);
    await sale.write.acceptProposal([1n, 2n], me);
    assert.equal(await pool.read.outstandingKg(), 5000n);
    assert.equal(await pool.read.deliveredKg(), 5000n);
    await pool.write.unpause();
    const refreshed = {...report, measuredAt: await now(), evidence: ref("refreshed")};
    await assert.rejects(pool.write.publishReport([refreshed], reporter), /Stale delivery basis/);
    await pool.write.publishReport([{...refreshed, deliveredAtMeasurement: 5000n}], reporter);
    assert.equal(await pool.read.availableKg(), 5250n);
    await sale.write.proposeDelivery([1n, 5n, ref("C")], operator);
    await sale.write.acceptProposal([1n, 3n], me);
    assert.equal((await sale.read.order([1n])).status, 3);
    assert.equal(await sale.read.overdue([1n]), false);
    assert.equal(await pool.read.outstandingKg(), 0n);
    assert.equal(await token.read.totalSupply(), 0n);
  });

  it("keeps the original deadline, rejects changed proposals and only extends by mutual consent", async () => {
    const {a: {sale}, first, pool} = await networkHelpers.loadFixture(pickedUp);
    await networkHelpers.time.increaseTo(first.due + 1n);
    await sale.write.approvePickup([1n, ref("late review")], operator);
    assert.equal(await sale.read.overdue([1n]), true);
    await sale.write.proposeExtension([1n, first.due + day, ref("proposal 1")], operator);
    await sale.write.dispute([1n, ref("quality dispute")], me);
    await sale.write.proposeExtension([1n, first.due + 2n * day, ref("proposal 2")], operator);
    await assert.rejects(sale.write.acceptProposal([1n, 1n], me), /Invalid acceptance/);
    assert.equal((await sale.read.order([1n])).due, first.due);
    await sale.write.acceptProposal([1n, 2n], me);
    const updated = await sale.read.order([1n]);
    assert.equal(updated.originalDue, first.due);
    assert.equal(updated.due, first.due + 2n * day);
    assert.equal(await sale.read.overdue([1n]), false);
    assert.equal(await pool.read.outstandingKg(), 10_000n);
    await assert.rejects(sale.write.proposeExtension([1n, updated.due, ref("unchanged")], operator), /Invalid deadline/);
  });

  it("settles a partial refund atomically with treasury payment and returns only the remaining rights", async () => {
    const {a: {sale, token}, first, usd, pool} = await networkHelpers.loadFixture(pickedUp);
    await sale.write.approvePickup([1n, ref("review")], operator);
    await sale.write.proposeDelivery([1n, 3n, ref("A")], operator);
    await sale.write.acceptProposal([1n, 1n], me);
    await assert.rejects(sale.write.offerRefund([1n, 2n, cash(1000), ref("refund")], operator), /Invalid refund/);
    await sale.write.offerRefund([1n, 2n, cash(1000), ref("refund")], finance);
    await assert.rejects(sale.write.acceptProposal([1n, 2n], me), /ERC20InsufficientAllowance/);
    assert.equal((await sale.read.order([1n])).refunded, 0n);
    assert.equal(await pool.read.outstandingKg(), 7000n);
    assert.equal(await pool.read.usedEvidence([ref("refund")]), false);
    await usd.write.approve([sale.address, cash(1000)], finance);
    await sale.write.acceptProposal([1n, 2n], me);
    assert.equal(await usd.read.balanceOf([buyer.account.address]), cash(6000));
    assert.equal(await usd.read.balanceOf([treasury.account.address]), cash(4000));
    assert.equal(await pool.read.availableKg(), 2000n);
    assert.equal(await pool.read.deliveredKg(), 3000n);
    await assert.rejects(sale.write.cancelPickup([1n], me), /Cannot cancel/);
    await sale.write.proposeCancellation([1n, ref("cancel")], operator);
    await sale.write.acceptProposal([1n, 3n], me);
    assert.equal(await token.read.balanceOf([buyer.account.address]), 5n);
    assert.equal(await token.read.totalSupply(), 5n);
    assert.equal(await pool.read.outstandingKg(), 5000n);
    assert.equal(await pool.read.availableKg(), 2000n);
    const cancelled = await sale.read.order([1n]);
    assert.equal(cancelled.status, 4);
    assert.equal(cancelled.originalDue, first.due);
    assert.equal(cancelled.refunded, 2n);
    assert.equal(cancelled.delivered, 3n);
  });

  it("lets only the requester withdraw before review, without freeing the underlying supply", async () => {
    const {a: {sale, token}, pool} = await networkHelpers.loadFixture(pickedUp);
    await assert.rejects(sale.write.cancelPickup([1n], operator), /Cannot cancel/);
    await sale.write.cancelPickup([1n], me);
    assert.equal(await token.read.balanceOf([buyer.account.address]), 10n);
    assert.equal(await pool.read.outstandingKg(), 10_000n);
    assert.equal(await pool.read.availableKg(), 0n);
    await assert.rejects(sale.write.requestPickup([10n, ref("application")], me), /Invalid application/);
  });
});
