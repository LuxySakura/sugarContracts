import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {encodeAbiParameters, keccak256, parseAbiParameters, parseUnits, stringToHex, type Address} from "viem";
import profile from "../config/rwa-test-profile.v1.json" with {type: "json"};

const id = (name: string) => keccak256(stringToHex(name));
const {viem, networkHelpers} = await network.connect();
const [admin, a, b] = await viem.getWalletClients();
const client = await viem.getPublicClient();
const word = (n: number) => BigInt(n);
const sugar = (n: string) => parseUnits(n, profile.token.decimals);
const cash = (n: string) => parseUnits(n, profile.cash.decimals);
const ledger = id(profile.ledger.batch);

function utcMonths(input: string, months: number) {
  const date = new Date(input);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const max = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, max));
  return BigInt(date.getTime() / 1000);
}

async function fixture() {
  const token = await viem.deployContract("SugarEquityToken", [
    profile.token.name, profile.token.symbol, admin.account.address, sugar(profile.token.total),
  ]);
  const vest = await viem.deployContract("PresaleAllocationVesting", [token.address, admin.account.address, admin.account.address]);
  const lock = await viem.deployContract("SugarLockPool", [token.address, word(profile.lock.durationSeconds)]);
  const usd = await viem.deployContract("MockERC20", [profile.cash.name, profile.cash.symbol, profile.cash.decimals]);
  const dividend = await viem.deployContract("DividendDistributor", [usd.address, admin.account.address, admin.account.address]);
  const goods = await viem.deployContract("SugarGoodsToken", [
    profile.goods.name, profile.goods.symbol, admin.account.address, word(profile.goods.kilogramsPerUnit), profile.goods.grade,
  ]);
  const price = await viem.deployContract("TestGoodsPriceSource", [admin.account.address, admin.account.address]);
  const sales = await viem.deployContract("GoodsController", [
    goods.address, usd.address, price.address, admin.account.address, admin.account.address, admin.account.address,
    word(profile.goods.pickupSeconds),
  ]);
  await goods.write.bindController([sales.address]);
  return {token, vest, lock, usd, dividend, goods, price, sales};
}

describe("Sugar RWA", () => {
  it("A02–A04 imports the company ledger once, freezes a funded batch and releases at the original calendar dates", async () => {
    const {vest, token} = await networkHelpers.loadFixture(fixture);
    const receipt = await viem.deployContract("MockERC20", ["Old receipt", "oldPSUGAR", 18]);
    const [rowA, rowB] = profile.ledger.rows.map(row => id(row.id));
    const [amountA, amountB] = profile.ledger.rows.map(row => sugar(row.amount) + 1n);
    const total = amountA + amountB;
    const wallets = [a.account.address, b.account.address];
    await vest.write.importAllocations([ledger, [rowA, rowB], wallets, [amountA, amountB]]);
    await vest.write.importAllocations([ledger, [rowA, rowB], wallets, [amountA, amountB]]);
    assert.equal((await vest.read.batches([ledger]))[0], total);
    await assert.rejects(vest.write.importAllocations([id("other-batch"), [rowA], [b.account.address], [amountA]]), /Allocation conflict/);
    await receipt.write.mint([a.account.address, amountA]);
    await receipt.write.transfer([b.account.address, amountA], {account: a.account});
    assert.equal((await vest.read.allocations([rowB]))[2], amountB);
    const year = new Date(Number((await client.getBlock()).timestamp) * 1000).getUTCFullYear() + 1;
    const start = profile.ledger.localStart.replace(/^\d{4}/, String(year));
    const starts = utcMonths(start, 0);
    const cliff = utcMonths(start, profile.ledger.cliffMonths);
    const end = utcMonths(start, profile.ledger.cliffMonths + profile.ledger.releaseMonths);
    assert.equal(new Date(Number(cliff) * 1000).getUTCMonth(), 1);
    assert.equal(new Date(Number(end) * 1000).getUTCDate(), 31);
    await assert.rejects(vest.write.activate([ledger, total, starts, cliff, end]), /Insufficient reserve/);
    await token.write.transfer([vest.address, total]);
    await vest.write.activate([ledger, total, starts, cliff, end]);
    await assert.rejects(vest.write.importAllocations([ledger, [id("late")], [a.account.address], [1n]]), /frozen allocation/);
    assert.equal(await vest.read.vested([rowA, cliff - 1n]), 0n);
    assert.equal(await vest.read.vested([rowA, cliff]), 0n);
    assert.equal(await vest.read.vested([rowA, cliff + 1n]), amountA / (end - cliff));
    assert.equal(await vest.read.vested([rowA, end]), amountA);
    await assert.rejects(vest.write.claim([rowA], {account: b.account}), /Wrong beneficiary/);
    await networkHelpers.time.setNextBlockTimestamp(cliff + (end - cliff) / 2n);
    await vest.write.claim([rowA], {account: a.account});
    assert.equal(await token.read.balanceOf([a.account.address]), amountA / 2n);
    await networkHelpers.time.setNextBlockTimestamp(end);
    await vest.write.claim([rowA], {account: a.account});
    assert.equal(await token.read.balanceOf([a.account.address]), amountA);
    assert.equal(await vest.read.outstanding(), amountB);
    assert.equal(await token.read.balanceOf([vest.address]), amountB);
    await assert.rejects(vest.write.claim([rowA], {account: a.account}), /Nothing to claim/);
  });

  it("A05 locks real balances and only permits withdrawal at maturity", async () => {
    const {lock, token} = await networkHelpers.loadFixture(fixture);
    const amount = sugar(profile.lock.demoAmount);
    await token.write.transfer([a.account.address, amount]);
    await token.write.approve([lock.address, amount], {account: a.account});
    await lock.write.lock([amount], {account: a.account});
    assert.equal(await token.read.balanceOf([lock.address]), amount);
    await assert.rejects(lock.write.withdraw([1n], {account: a.account}), /Lock has not expired/);
    await networkHelpers.time.setNextBlockTimestamp((await lock.read.positions([1n]))[3]);
    await lock.write.withdraw([1n], {account: a.account});
    assert.equal(await token.read.balanceOf([a.account.address]), amount);
    await assert.rejects(lock.write.withdraw([1n], {account: a.account}), /Unavailable position/);
  });

  it("A09 atomically funds a published result and rejects repeated, cross-period and cross-user proofs", async () => {
    const {usd, dividend} = await networkHelpers.loadFixture(fixture);
    const wallet = (address: Address, period: string) => keccak256(keccak256(encodeAbiParameters(
      parseAbiParameters("uint256,address,bytes32,address,uint256,uint256"),
      [BigInt(client.chain.id), dividend.address, id(period), address, cash("499"), cash("497")],
    )));
    const ends = (await client.getBlock()).timestamp;
    const period = (name: string) => ({
      starts: ends - word(profile.dividend.durationSeconds), ends, root: wallet(a.account.address, name),
      baseBps: profile.dividend.baseBps, declaredCash: cash(profile.dividend.cash),
      baseRemaining: cash("499"), rewardRemaining: cash("497"),
    });
    const amounts = [cash("499"), cash("497"), []] as const;
    await assert.rejects(dividend.write.claim([id("one"), ...amounts], {account: a.account}), /Unavailable claim/);
    await assert.rejects(dividend.write.publish([id("one"), period("one")]), /reverted/);
    await usd.write.mint([admin.account.address, cash("1992")]);
    await usd.write.approve([dividend.address, cash("1992")]);
    await dividend.write.publish([id("one"), period("one")]);
    await dividend.write.publish([id("two"), {...period("two"), root: period("one").root}]);
    await assert.rejects(dividend.write.claim([id("two"), ...amounts], {account: a.account}), /Invalid proof/);
    await assert.rejects(dividend.write.claim([id("one"), ...amounts], {account: b.account}), /Invalid proof/);
    await dividend.write.claim([id("one"), ...amounts], {account: a.account});
    assert.equal(await usd.read.balanceOf([a.account.address]), cash("996"));
    assert.equal(await dividend.read.outstanding(), cash("996"));
    await assert.rejects(dividend.write.claim([id("one"), ...amounts], {account: a.account}), /Unavailable claim/);
  });

  it("A10–A13 enforces complete capacity, immutable product units and idempotent partial delivery", async () => {
    const {usd, goods, price, sales} = await networkHelpers.loadFixture(fixture);
    const report = profile.goods;
    const expiry = (await client.getBlock()).timestamp + 120n;
    await price.write.publishQuote([1n, expiry, cash(report.price), 0n]);
    await sales.write.publishResources([1n, expiry, expiry + word(report.pickupSeconds), 100n, 8000, 60n, 5n]);
    assert.equal(await sales.read.available(), 55n);
    const units = word(report.orderUnits), cost = units * cash(report.price);
    await usd.write.mint([b.account.address, cost]);
    await usd.write.approve([sales.address, cost], {account: b.account});
    await assert.rejects(sales.write.buy([56n, 1n, 1n, cost], {account: b.account}), /Insufficient resources/);
    await sales.write.buy([units, 1n, 1n, cost], {account: b.account});
    await price.write.publishQuote([2n, expiry, cash("600"), 0n]);
    assert.equal(await goods.read.balanceOf([b.account.address]), units);
    assert.equal(await goods.read.kilogramsPerUnit(), word(report.kilogramsPerUnit));
    await assert.rejects(sales.write.buy([1n, 1n, 1n, cost], {account: b.account}), /stale quote/);
    await assert.rejects(goods.write.transfer([sales.address, units], {account: b.account}), /Use pickup request/);
    await goods.write.approve([sales.address, units], {account: b.account});
    await sales.write.requestPickup([units], {account: b.account});
    await assert.rejects(sales.write.cancelPickup([1n], {account: a.account}), /Wrong buyer/);
    await sales.write.approvePickup([1n]);
    await sales.write.recordDelivery([1n, id("delivery-A"), word(report.deliveryUnits)]);
    assert.equal(await sales.read.outstanding(), units - word(report.deliveryUnits));
    assert.equal(await sales.read.available(), 45n);
    assert.equal(await goods.read.balanceOf([sales.address]), 7n);
    await assert.rejects(sales.write.recordDelivery([1n, id("delivery-A"), 3n]), /Duplicate delivery/);
    await networkHelpers.time.increaseTo(expiry);
    assert.equal(await sales.read.available(), 0n);
    assert.equal(await sales.read.outstanding(), 7n);
    await assert.rejects(sales.write.buy([1n, 2n, 1n, cost], {account: b.account}), /stale quote/);
    await sales.write.cancelPickup([1n]);
    assert.equal(await goods.read.balanceOf([b.account.address]), 7n);
    assert.equal(await sales.read.outstanding(), 7n);
  });
});
