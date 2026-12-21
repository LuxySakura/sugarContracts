import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {encodeFunctionData, numberToHex, parseEther, zeroAddress} from "viem";
import {SWEET_PRESALE_ROUNDS, SWEET_ROUND_CAP} from "../config/sweetPresale.js";
import {emptySnapshot} from "./helpers/formalProgram.js";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const [admin, registrar, customer, finance, publisher, community, dao, team, lp, privateSale] = await viem.getWalletClients();
const owner = admin.account.address, buyer = customer.account.address;
const asBuyer = {account: customer.account}, asFinance = {account: finance.account};

async function launched() {
  const token = await viem.deployContract("SugarFixedSupply", [owner, [community.account.address,
    dao.account.address, team.account.address, lp.account.address, privateSale.account.address], 9, 21]);
  const impl = await viem.deployContract("RehearsalScheduledVesting");
  const init = encodeFunctionData({abi: impl.abi, functionName: "initialize", args: [token.address, owner, 0n, SWEET_ROUND_CAP]});
  const proxy = await viem.deployContract("SugarVestingProxy", [impl.address, init]);
  const vault = await viem.getContractAt("RehearsalScheduledVesting", proxy.address);
  await token.write.bindPresaleVault([vault.address]);
  const usdt = await viem.deployContract("MockERC20", ["Test USDT", "USDT", 6]);
  const cash = await viem.deployContract("MockERC20", ["Test USDC", "USDC", 6]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const sale = await viem.deployContract("SugarPresale", [token.address, usdt.address, cash.address, feed.address,
    vault.address, emptySnapshot, {admin: owner, registrar: registrar.account.address, previousFifth: zeroAddress},
    600n, SWEET_PRESALE_ROUNDS]);
  const actors = [cash.address, token.address, owner, finance.account.address, publisher.account.address] as const;
  const d = await viem.deployContract("RehearsalDistributor", actors);
  await vault.write.setPresale([sale.address]);
  await sale.write.finalizeHistory();
  await sale.write.startRound([5, SWEET_PRESALE_ROUNDS[4].price]);
  await cash.write.mint([buyer, 75_000000n]);
  await cash.write.approve([sale.address, 75_000000n], asBuyer);
  await sale.write.buyWithUSDC([75_000000n], asBuyer);
  await assert.rejects(d.write.scheduleOpening([0n]), /Before TGE/);
  await assert.rejects(token.write.confirmTge(), /Close sale first/);
  await sale.write.closeSale();
  await token.write.confirmTge();
  return {cash, token, vault, d, actors, tge: await token.read.tgeTimestamp()};
}

describe("Isolated short-cycle rehearsal", () => {
  it("preserves escrow and receipt burns across the 30 + 60 second schedule, then enforces a 30 second lock", async () => {
    const {token, vault, tge} = await h.loadFixture(launched);
    const receipt = await viem.getContractAt("SugarPresaleReceipt", await vault.read.receiptToken());
    const pool = await viem.deployContract("RehearsalLockPool", [token.address]);
    const official = await viem.deployContract("SugarOfficialLockPool", [token.address]);
    assert.equal(await official.read.duration(), 180n * 86400n);
    assert.equal(await pool.read.duration(), 30n);
    for (let round = 1; round <= 5; round++) {
      assert.deepEqual(await vault.read.roundSchedules([round]), [tge, tge + 30n, tge + 90n, true]);
    }
    await assert.rejects(vault.read.setRoundSchedule([5, tge, tge, tge]), /Schedules follow TGE/);
    await h.time.increaseTo(tge + 30n);
    assert.equal(await vault.read.claimableAmount([buyer]), 0n);
    await h.time.setNextBlockTimestamp(tge + 60n);
    await vault.write.claim(asBuyer);
    assert.equal(await receipt.read.balanceOf([buyer]), parseEther("50"));
    assert.equal(await token.read.balanceOf([vault.address]), parseEther("50"));
    await token.write.approve([pool.address, parseEther("50")], asBuyer);
    await pool.write.lock([parseEther("50")], asBuyer);
    const [, , start, end] = await pool.read.positions([1n]);
    assert.equal(end - start, 30n);
    await assert.rejects(pool.write.withdraw([1n], asBuyer), /Lock has not expired/);
    await h.time.setNextBlockTimestamp(tge + 90n);
    await vault.write.claim(asBuyer);
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await vault.read.outstandingObligation(), 0n);
    await h.time.setNextBlockTimestamp(end);
    await pool.write.withdraw([1n], asBuyer);
    assert.equal(await token.read.balanceOf([buyer]), parseEther("100"));
  });

  it("compresses only the calendar, keeping deposit, publication and claim checks intact", async () => {
    const {cash, d, actors, tge} = await h.loadFixture(launched);
    const official = await viem.deployContract("QuarterlyDividendDistributor", actors);
    const starts = tge + 20n, ends = starts + 60n;
    await d.write.scheduleOpening([starts]);
    await official.write.scheduleOpening([starts]);
    assert.equal(await official.read.firstDay(), (starts + 86399n) / 86400n * 86400n);
    assert.ok(await official.read.nextEnd() > ends);
    assert.equal(await d.read.firstDay(), starts);
    assert.equal(await d.read.nextEnd(), ends);
    const s = {starts, ends, evidence: numberToHex(1, {size: 32}),
      pointsRoot: await d.read.leaf([starts, buyer, 1n, 1n]), fundedCash: 100_000000n,
      basePoints: 1n, rewardPoints: 1n, baseAllocated: 30_000000n, rewardAllocated: 70_000000n};
    await assert.rejects(d.write.approveSettlement([s], asFinance), /Invalid quarter/);
    await h.time.increaseTo(ends);
    await assert.rejects(d.write.approveSettlement([s], asFinance), /Deposit mismatch/);
    await cash.write.mint([finance.account.address, s.fundedCash]);
    await cash.write.approve([d.address, s.fundedCash], asFinance);
    await d.write.deposit([starts, s.fundedCash], asFinance);
    await d.write.approveSettlement([s], asFinance);
    await assert.rejects(d.write.publish([s], asFinance), /Settlement not approved/);
    await d.write.publish([s], {account: publisher.account});
    assert.equal(await d.read.nextEnd(), ends + 60n);
    await assert.rejects(d.write.claim([starts, 1n, 1n, []], asFinance), /Invalid proof/);
    await d.write.claim([starts, 1n, 1n, []], asBuyer);
    assert.equal(await cash.read.balanceOf([buyer]), s.fundedCash);
    assert.equal(await d.read.outstanding(), 0n);
    await assert.rejects(d.write.claim([starts, 1n, 1n, []], asBuyer), /Nothing due/);
  });
});
