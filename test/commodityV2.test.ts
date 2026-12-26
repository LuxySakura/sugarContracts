import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {keccak256, parseEther, stringToHex, zeroAddress} from "viem";

const {viem, networkHelpers} = await network.connect("hardhatOp");
const [admin, buyer, treasury, holder] = await viem.getWalletClients();
const client = await viem.getPublicClient({cacheTime: 0});
const me = {account: buyer.account};
const finance = {account: treasury.account};
const ref = (s: string) => keccak256(stringToHex(s));
const price = parseEther("500");
const cost = 500_000_000n;

async function fixture() {
  const usdc = await viem.deployContract("MockERC20", ["USD Coin", "USDC", 6]);
  const usdt = await viem.deployContract("MockERC20", ["Tether", "USDT", 6]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 2000_00000000n]);
  const oracle = await viem.deployContract("SugarPriceOracle", [
    admin.account.address, admin.account.address, feed.address, price, 86400n, 7200n,
  ]);
  const pool = await viem.deployContract("CommoditySupplyPool", [
    admin.account.address, ref("IC45"), ref("warehouse"), 86400n,
  ]);
  await pool.write.grantRole([await pool.read.SUPPLY_ROLE(), admin.account.address]);
  async function series(kg: bigint) {
    const token = await viem.deployContract("SugarGoodsToken", ["Sugar", "G"+kg, admin.account.address, kg, "IC45"]);
    const sale = await viem.deployContract("CommodityControllerV2", [
      admin.account.address, pool.address, token.address, usdc.address, usdt.address, oracle.address,
      treasury.account.address, ref("terms"), 1000n/kg, 3600n,
    ]);
    await token.write.bindController([sale.address]);
    await pool.write.registerSeries([sale.address]);
    for (const stable of [usdc, usdt]) await stable.write.approve([sale.address, 10n*cost], me);
    return {token, sale};
  }
  for (const stable of [usdc, usdt]) await stable.write.mint([buyer.account.address, 10n*cost]);
  const a = await series(1000n), b = await series(250n);
  const measuredAt = (await client.getBlock()).timestamp;
  const report = {measuredAt, expires:measuredAt+150000n, supplyThrough:measuredAt+250000n,
    warehouseBps:10000, supplyBps:10000, warehouseKg:3000n, inventoryKg:3000n, netOutputKg:0n,
    externalObligationsKg:0n, deliveredAtMeasurement:0n, evidence:ref("supply")};
  await pool.write.publishReport([report]);
  return {oracle, feed, pool, usdc, usdt, a, b, report, deadline:measuredAt+170000n};
}

describe("SugarSwap oracle sales", () => {
  it("reserves across series and currencies, refunds ETH change and never oversells", async () => {
    const {pool, usdc, usdt, a, b, deadline} = await networkHelpers.loadFixture(fixture);
    assert.deepEqual(await b.sale.read.previewPurchase([4n, usdt.address]), [price,price,cost,0n]);
    await a.sale.write.buyWithUSDC([1n, price, 1n, cost, deadline], me);
    await b.sale.write.buyWithUSDT([4n, price, 1n, cost, deadline], me);
    const before = await client.getBalance({address:treasury.account.address});
    await a.sale.write.buyWithETH([1n, price, 1n, deadline], {...me, value:parseEther("0.3")});
    assert.equal(await client.getBalance({address:treasury.account.address}) - before, parseEther("0.25"));
    assert.equal(await client.getBalance({address:a.sale.address}), 0n);
    for (const token of [usdc,usdt]) assert.equal(await token.read.balanceOf([treasury.account.address]), cost);
    assert.equal(await a.token.read.totalSupply(), 2n);
    assert.equal(await b.token.read.totalSupply(), 4n);
    assert.equal(await pool.read.outstandingKg(), 3000n);
    await assert.rejects(b.sale.write.buyWithUSDC([4n, price, 1n, cost, deadline], me), /Insufficient supply/);
  });

  it("rejects stale terms, disabled payments and inexact funding atomically", async () => {
    const {pool, usdc, usdt, oracle, b:{sale}, deadline} = await networkHelpers.loadFixture(fixture);
    await assert.rejects(sale.write.buyWithUSDC([1n,price,1n,cost,deadline],me), /Invalid step/);
    await assert.rejects(sale.write.buyWithUSDC([4n,price,1n,cost,1n],me), /Purchase expired/);
    await assert.rejects(sale.write.buyWithUSDC([4n,price,2n,cost,deadline],me), /Insufficient supply/);
    await assert.rejects(sale.write.buyWithETH([4n,price,1n,deadline],{...me,value:1n}), /Cost exceeds/);
    await usdc.write.approve([sale.address,0n],me);
    await assert.rejects(sale.write.buyWithUSDC([4n,price,1n,cost,deadline],me), /InsufficientAllowance/);
    await sale.write.setPaymentPaused([usdt.address,true]);
    await assert.rejects(sale.write.buyWithUSDT([4n,price,1n,cost,deadline],me), /Payment unavailable/);
    await oracle.write.updateSugarUsdPrice([price-1n]);
    await assert.rejects(sale.write.buyWithUSDC([4n,price,1n,cost,deadline],me), /Price changed/);
    await oracle.write.updateSugarUsdPrice([price+1n]);
    assert.equal((await sale.read.previewPurchase([4n,usdc.address]))[2],cost+1n);
    await assert.rejects(sale.write.buyWithUSDC([4n,price+1n,1n,cost,deadline],me), /Cost exceeds/);
    assert.equal(await pool.read.outstandingKg(),0n);
  });

  it("isolates stale ETH, rejects stale sugar and refunds a transferred USDT purchase in USDC", async () => {
    const {pool, usdt, usdc, a:{sale,token}, deadline} = await networkHelpers.loadFixture(fixture);
    await networkHelpers.time.increase(7201);
    await assert.rejects(sale.read.previewPurchase([1n,zeroAddress]),/Native price stale/);
    await sale.write.buyWithUSDT([1n,price,1n,cost,deadline],me);
    await token.write.transfer([holder.account.address,1n],me);
    await token.write.approve([sale.address,1n],{account:holder.account});
    await sale.write.requestPickup([1n,ref("pickup")],{account:holder.account});
    await networkHelpers.time.increase(86400);
    assert.equal(await sale.read.availableUnits(),0n);
    await assert.rejects(sale.write.buyWithUSDT([1n,price,1n,cost,deadline],me),/Sugar price stale/);
    await usdc.write.mint([treasury.account.address,cost]);
    await usdc.write.approve([sale.address,cost],finance);
    await sale.write.offerRefund([1n,1n,cost,ref("refund")],finance);
    await sale.write.acceptProposal([1n,1n],{account:holder.account});
    assert.equal(await usdc.read.balanceOf([holder.account.address]),cost);
    assert.equal(await usdt.read.balanceOf([treasury.account.address]),cost);
    assert.equal(await pool.read.outstandingKg(),0n);
    assert.equal(await token.read.totalSupply(),0n);
  });
});
