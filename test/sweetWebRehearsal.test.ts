import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {numberToHex, parseEther} from "viem";
import {webProgram} from "./helpers/webProgram.js";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const [, , customer, finance, publisher] = await viem.getWalletClients();
const buyer = customer.account.address, asBuyer = {account: customer.account}, asFinance = {account: finance.account};
const minute = 60n;

async function launched() {
  const {token, vault, receipt, sale, cash, d} = await webProgram(viem);
  assert.equal(await receipt.read.balanceOf([buyer]), parseEther("100"));
  assert.equal(await token.read.totalSupply(), 0n);
  await assert.rejects(d.write.scheduleOpening([0n]), /Before TGE/);
  await sale.write.closeSale();
  await token.write.confirmTge();
  return {token, vault, receipt, cash, d, tge: await token.read.tgeTimestamp()};
}

describe("Web rehearsal in minutes", () => {
  it("unlocks 0%, 50% and 100% at minutes 2, 6 and 10 and enforces a separate three-minute stake", async () => {
    const {token, vault, receipt, tge} = await h.loadFixture(launched);
    const pool = await viem.deployContract("WebLockPool", [token.address]);
    assert.equal(await vault.read.CLIFF_SECONDS(), 2n * minute);
    assert.equal(await vault.read.RELEASE_SECONDS(), 8n * minute);
    assert.equal(await pool.read.duration(), 3n * minute);
    for (let round = 1; round <= 5; round++) {
      assert.deepEqual(await vault.read.roundSchedules([round]), [tge, tge + 2n * minute, tge + 10n * minute, true]);
    }
    await h.time.increaseTo(tge + 2n * minute);
    assert.equal(await vault.read.claimableAmount([buyer]), 0n);
    await h.time.setNextBlockTimestamp(tge + 6n * minute);
    await vault.write.claim(asBuyer);
    assert.equal(await receipt.read.balanceOf([buyer]), parseEther("50"));
    assert.equal(await token.read.balanceOf([buyer]), parseEther("50"));
    await token.write.approve([pool.address, parseEther("40")], asBuyer);
    await pool.write.lock([parseEther("40")], asBuyer);
    const [, , start, end] = await pool.read.positions([1n]);
    assert.equal(end - start, 3n * minute);
    await h.time.setNextBlockTimestamp(end - 1n);
    await assert.rejects(pool.write.withdraw([1n], asBuyer), /Lock has not expired/);
    await h.time.setNextBlockTimestamp(end);
    await pool.write.withdraw([1n], asBuyer);
    assert.equal(await token.read.balanceOf([buyer]), parseEther("50"));
    await h.time.setNextBlockTimestamp(tge + 10n * minute);
    await vault.write.claim(asBuyer);
    assert.equal(await token.read.balanceOf([buyer]), parseEther("100"));
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await vault.read.outstandingObligation(), 0n);
  });

  it("publishes consecutive four-minute intervals and preserves both funded claims", async () => {
    const {cash, d, tge} = await h.loadFixture(launched);
    const first = tge + 10n, width = 4n * minute, fundedCash = 100_000000n;
    await d.write.scheduleOpening([first]);
    assert.equal(await d.read.firstDay(), first);
    assert.equal(await d.read.PERIOD_SECONDS(), width);
    await cash.write.mint([finance.account.address, 2n * fundedCash]);
    await cash.write.approve([d.address, 2n * fundedCash], asFinance);
    for (const starts of [first, first + width]) {
      const ends = starts + width;
      assert.equal(await d.read.nextStart(), starts);
      assert.equal(await d.read.nextEnd(), ends);
      const s = {starts, ends, fundedCash, evidence: numberToHex(starts, {size: 32}),
        pointsRoot: await d.read.leaf([starts, buyer, 1n, 1n]), basePoints: 1n, rewardPoints: 1n,
        baseAllocated: 30_000000n, rewardAllocated: 70_000000n};
      await d.write.deposit([starts, fundedCash], asFinance);
      await assert.rejects(d.write.approveSettlement([s], asFinance), /Invalid quarter/);
      await h.time.increaseTo(ends);
      await d.write.approveSettlement([s], asFinance);
      await d.write.publish([s], {account: publisher.account});
    }
    assert.equal(await d.read.outstanding(), 2n * fundedCash);
    for (const starts of [first + width, first]) await d.write.claim([starts, 1n, 1n, []], asBuyer);
    assert.equal(await cash.read.balanceOf([buyer]), 2n * fundedCash);
    assert.equal(await d.read.outstanding(), 0n);
  });
});
