import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {getAddress, maxUint256, parseEther} from "viem";
import {SWEET_ROUND_CAP} from "../config/sweetPresale.js";
import {webProgram} from "./helpers/webProgram.js";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const [admin, other, customer, , , , dao] = await viem.getWalletClients();
const buyer = customer.account.address, treasury = dao.account.address;
const asBuyer = {account: customer.account}, asDao = {account: dao.account};
const sugar = (n: number) => parseEther(String(n));
const usd = 1_000_000n, price = parseEther("0.75");

async function prepared() {
  const f = await webProgram(viem);
  const rolling = await viem.deployContract("WebRollingPresale", [f.sale.address]);
  const receipt = await viem.getContractAt("SugarPresaleReceipt", await rolling.read.receiptToken());
  await f.token.write.approve([rolling.address, sugar(500)], asDao);
  for (const asset of [f.cash, f.usdt]) {
    await asset.write.mint([buyer, 100n * usd]);
    await asset.write.approve([rolling.address, maxUint256], asBuyer);
  }
  return {...f, rolling, newReceipt: receipt};
}

async function launched() {
  const f = await h.loadFixture(prepared);
  await f.sale.write.closeSale();
  await f.token.write.confirmTge();
  return {...f, tge: await f.token.read.tgeTimestamp()};
}

describe("Web rolling presale", () => {
  it("requires TGE even with treasury approval and reports the original fifth-round terms", async () => {
    const {sale, rolling, token, receipt, newReceipt, cash, usdt} = await h.loadFixture(prepared);
    assert.equal(await rolling.read.owner(), getAddress(admin.account.address));
    assert.equal(await rolling.read.treasury(), getAddress(treasury));
    assert.equal(await rolling.read.saleToken(), getAddress(token.address));
    assert.equal(await rolling.read.usdc(), getAddress(cash.address));
    assert.equal(await rolling.read.usdt(), getAddress(usdt.address));
    assert.equal(await rolling.read.currentRoundIndex(), 5);
    assert.equal(await rolling.read.enabled(), true);
    assert.equal(await rolling.read.isRoundOpen(), false);
    assert.equal(await rolling.read.available(), 0n);
    assert.notEqual(newReceipt.address, receipt.address);
    assert.equal(await newReceipt.read.issuer(), getAddress(rolling.address));
    await assert.rejects(rolling.write.buyWithUSDC([75n * usd], asBuyer));
    await sale.write.closeSale();
    await assert.rejects(rolling.write.buyWithUSDC([75n * usd], asBuyer));
    assert.equal(await cash.read.balanceOf([buyer]), 100n * usd);
    await token.write.confirmTge();
    assert.equal(await rolling.read.available(), sugar(500));
    assert.deepEqual(await rolling.read.rounds([5]), [price, sugar(100), SWEET_ROUND_CAP, true]);
    assert.deepEqual(await rolling.read.rounds([4]), await sale.read.rounds([4]));
    assert.equal(await sale.read.isRoundOpen(), false);
  });

  it("keeps two purchase clocks, receipt burns and treasury backing separate from the original buyer's escrow", async () => {
    const {rolling, sale, token, vault, receipt, newReceipt, cash, usdt, tge} = await h.loadFixture(launched);
    const first = tge + 30n, second = first + 240n;
    const original = await sale.read.rounds([5]);
    const priorBalance = await token.read.balanceOf([treasury]);
    async function checkEscrow(claimed: number) {
      assert.equal(await rolling.read.totalAllocated(), sugar(140));
      assert.equal(await rolling.read.allocations([buyer]), sugar(140));
      assert.equal(await rolling.read.totalClaimed(), sugar(claimed));
      assert.equal(await rolling.read.claimedAmounts([buyer]), sugar(claimed));
      assert.equal(await newReceipt.read.totalSupply(), sugar(140 - claimed));
      assert.equal(await newReceipt.read.balanceOf([buyer]), sugar(140 - claimed));
      assert.equal(await token.read.balanceOf([rolling.address]), sugar(140 - claimed));
      assert.equal(await token.read.balanceOf([treasury]), priorBalance - sugar(140));
      assert.equal(await receipt.read.balanceOf([buyer]), sugar(100));
      assert.equal(await token.read.balanceOf([vault.address]), sugar(100));
      assert.equal(await vault.read.totalClaimed(), 0n);
      assert.deepEqual(await sale.read.rounds([5]), original);
    }
    await h.time.setNextBlockTimestamp(first);
    await rolling.write.buyWithUSDC([75n * usd], asBuyer);
    await h.time.increaseTo(first + 120n);
    assert.equal(await rolling.read.claimable([buyer, 0n]), 0n);
    await h.time.setNextBlockTimestamp(second);
    await rolling.write.buyWithUSDT([30n * usd], asBuyer);
    assert.equal(await cash.read.balanceOf([treasury]), 75n * usd);
    assert.equal(await usdt.read.balanceOf([treasury]), 30n * usd);
    assert.equal(await rolling.read.purchaseCount([buyer]), 2n);
    assert.deepEqual(await rolling.read.purchases([buyer, 0n]), [sugar(100), 0n, first]);
    assert.deepEqual(await rolling.read.purchases([buyer, 1n]), [sugar(40), 0n, second]);
    assert.deepEqual(await rolling.read.rounds([5]), [price, sugar(240), SWEET_ROUND_CAP, true]);
    await checkEscrow(0);
    await assert.rejects(rolling.write.setEnabled([false], asBuyer));
    await rolling.write.setEnabled([false]);
    assert.equal(await rolling.read.isRoundOpen(), false);
    assert.equal(await rolling.read.available(), 0n);
    await assert.rejects(rolling.write.buyWithUSDC([usd], asBuyer));
    await assert.rejects(rolling.write.claim([0n], {account: other.account}));
    await assert.rejects(rolling.write.claim([2n], asBuyer));
    await assert.rejects(rolling.write.claim([1n], asBuyer));
    await h.time.setNextBlockTimestamp(first + 360n);
    await rolling.write.claim([0n], asBuyer);
    assert.deepEqual(await rolling.read.purchases([buyer, 0n]), [sugar(100), sugar(50), first]);
    assert.equal(await rolling.read.claimable([buyer, 1n]), 0n);
    await checkEscrow(50);
    await rolling.write.setEnabled([true]);
    assert.equal(await rolling.read.available(), sugar(360));
    await h.time.setNextBlockTimestamp(second + 360n);
    await rolling.write.claim([1n], asBuyer);
    await checkEscrow(70);
    await rolling.write.claim([0n], asBuyer);
    await assert.rejects(rolling.write.claim([0n], asBuyer));
    await h.time.setNextBlockTimestamp(second + 600n);
    await rolling.write.claim([1n], asBuyer);
    await checkEscrow(140);
    assert.equal(await token.read.balanceOf([buyer]), sugar(140));
    await vault.write.claim(asBuyer);
    assert.equal(await token.read.balanceOf([buyer]), sugar(240));
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await rolling.read.totalClaimed(), sugar(140));
  });

  it("limits orders to both treasury allowance and balance and rolls back an unpaid purchase", async () => {
    const {rolling, token, cash, newReceipt} = await h.loadFixture(launched);
    await token.write.approve([rolling.address, 0n], asDao);
    await assert.rejects(rolling.write.buyWithUSDC([usd], asBuyer));
    await token.write.approve([rolling.address, sugar(40)], asDao);
    assert.equal(await rolling.read.available(), sugar(40));
    await assert.rejects(rolling.write.buyWithUSDC([30n * usd + 1n], asBuyer));
    await token.write.transfer([other.account.address, await token.read.balanceOf([treasury]) - sugar(20)], asDao);
    assert.equal(await rolling.read.available(), sugar(20));
    await assert.rejects(rolling.write.buyWithUSDC([30n * usd], asBuyer));
    await assert.rejects(rolling.write.buyWithUSDC([0n], asBuyer));
    await cash.write.approve([rolling.address, 0n], asBuyer);
    await assert.rejects(rolling.write.buyWithUSDC([15n * usd], asBuyer));
    assert.equal(await rolling.read.purchaseCount([buyer]), 0n);
    assert.equal(await token.read.balanceOf([rolling.address]), 0n);
    assert.equal(await newReceipt.read.totalSupply(), 0n);
    assert.equal(await token.read.allowance([treasury, rolling.address]), sugar(40));
    assert.equal(await cash.read.balanceOf([buyer]), 100n * usd);
    await cash.write.approve([rolling.address, 15n * usd], asBuyer);
    await rolling.write.buyWithUSDC([15n * usd], asBuyer);
    assert.equal(await rolling.read.available(), 0n);
    assert.equal(await rolling.read.isRoundOpen(), false);
    assert.equal(await token.read.balanceOf([rolling.address]), sugar(20));
    await assert.rejects(newReceipt.write.mint([buyer, 1n], asBuyer));
    await assert.rejects(newReceipt.write.burn([buyer, 1n], asBuyer));
    await assert.rejects(newReceipt.write.transfer([other.account.address, 1n], asBuyer));
  });

  it("never reopens the 50M cap after claims, including the earlier 100 SUGAR", async () => {
    const {rolling, token, cash} = await h.loadFixture(launched);
    const remaining = SWEET_ROUND_CAP - sugar(100), cost = remaining * 750_000n / sugar(1);
    await token.write.approve([rolling.address, maxUint256], asDao);
    await cash.write.mint([buyer, cost]);
    assert.equal(await rolling.read.available(), remaining);
    await assert.rejects(rolling.write.buyWithUSDC([cost + 1n], asBuyer));
    await rolling.write.buyWithUSDC([cost], asBuyer);
    assert.deepEqual(await rolling.read.rounds([5]), [price, SWEET_ROUND_CAP, SWEET_ROUND_CAP, false]);
    await h.time.increase(600n);
    await rolling.write.claim([0n], asBuyer);
    assert.equal(await rolling.read.available(), 0n);
    await assert.rejects(rolling.write.buyWithUSDC([usd], asBuyer));
  });

  it("uses the original ETH quote, rejects a stale feed and bars treasury self-purchases", async () => {
    const {rolling, feed} = await h.loadFixture(launched);
    const value = parseEther("0.025");
    await assert.rejects(rolling.write.buyWithETH({...asDao, value}));
    await rolling.write.buyWithETH({...asBuyer, value});
    assert.equal(await rolling.read.allocations([buyer]), sugar(100));
    await feed.write.updateTimestamp([1n]);
    await assert.rejects(rolling.write.buyWithETH({...asBuyer, value}));
    assert.equal(await rolling.read.purchaseCount([buyer]), 1n);
  });
});
