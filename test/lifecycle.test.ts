import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {network} from "hardhat";
import {keccak256, parseEther, stringToHex} from "viem";
import {SWEET_PRESALE_ROUNDS} from "../config/sweetPresale.js";
import {beneficiaryPoints, type BenefitSample} from "../config/beneficiaryPoints.js";
import {buildQuarterlySettlement, verifyQuarterlySettlement} from "../config/quarterlySettlement.js";
import {formalProgram, emptySnapshot} from "./helpers/formalProgram.js";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const when = (s: string) => BigInt(Date.parse(s + "T00:00:00Z") / 1000);
const units = (amount: number) => parseEther(String(amount));

describe("Formal issuance through quarterly collection", () => {
  it("counts escrow, wallet and locked balances once across a withdrawal, then pays the verified quarter", async () => {
    const [admin, , community, dao, team, lp, privateSale, user, finance, publisher] =
      await viem.getWalletClients();
    const wallets = [community.account.address, dao.account.address, team.account.address,
      lp.account.address, privateSale.account.address] as const;
    const tge = when("2079-12-01");
    const cliff = when("2080-06-01"), end = when("2082-06-01");
    const {token: equity, vault, receipt, args, setup, usdc: cash} = await formalProgram(viem, wallets);
    const sale = await viem.deployContract("SugarPresale",
      [...args, emptySnapshot, setup, 600n, SWEET_PRESALE_ROUNDS]);
    const pool = await viem.deployContract("SugarOfficialLockPool", [equity.address]);
    const d = await viem.deployContract("QuarterlyDividendDistributor", [cash.address, equity.address,
      admin.account.address, finance.account.address, publisher.account.address]);
    const buyer = {account: user.account}, who = user.account.address;
    await vault.write.setPresale([sale.address]);
    await sale.write.finalizeHistory();
    await sale.write.startRound([5, SWEET_PRESALE_ROUNDS[4].price]);
    await cash.write.mint([who, 75_000000n]);
    await cash.write.approve([sale.address, 75_000000n], buyer);
    await sale.write.buyWithUSDC([75_000000n], buyer);
    assert.equal(await receipt.read.balanceOf([who]), units(100));
    assert.equal(await equity.read.totalSupply(), 0n);
    assert.equal(await vault.read.claimableAmount([who]), 0n);
    await sale.write.closeSale();
    assert.equal(await sale.read.isRoundOpen(), false);
    await h.time.setNextBlockTimestamp(tge);
    await equity.write.confirmTge();
    assert.equal(await equity.read.balanceOf([vault.address]), units(100));
    assert.equal(await equity.read.balanceOf([dao.account.address]), units(610_000_000 - 100));
    assert.deepEqual(await vault.read.roundSchedules([5]), [tge, cliff, end, true]);
    const opening = when("2082-03-29") + 1n;
    await d.write.scheduleOpening([opening]);
    await h.time.setNextBlockTimestamp((cliff + end) / 2n);
    await vault.write.claim(buyer);
    assert.equal(await receipt.read.balanceOf([who]), units(50));
    await equity.write.approve([pool.address, units(40)], buyer);
    await pool.write.lock([units(40)], buyer);
    assert.equal(await equity.read.balanceOf([who]), units(10));
    const starts = await d.read.firstDay(), ends = await d.read.nextEnd();
    assert.equal(starts, when("2082-03-30"));
    assert.equal(ends, when("2082-04-01"));
    assert.ok((await pool.read.positions([1n]))[3] < starts);
    const samples: BenefitSample[] = [];
    for (let i = 0; i < 8; i++) {
      if (i === 5) await pool.write.withdraw([1n], buyer);
      await h.time.increaseTo(starts + BigInt(i) * 21600n + 100n);
      const [beneficiary, amount,,, withdrawn] = await pool.read.positions([1n]);
      samples.push({timestamp: BigInt(await h.time.latest()), direct: await equity.read.balanceOf([who]),
        directEligible: true, allocated: await vault.read.allocations([who]), claimed: await vault.read.claimedAmounts([who]),
        receipt: await receipt.read.balanceOf([who]), positions: [{id: 1n, beneficiary, amount, withdrawn}]});
    }
    const excluded = [...wallets, receipt.address, sale.address, vault.address, pool.address, d.address];
    const points = beneficiaryPoints(who, excluded, starts, ends, samples);
    assert.equal(points.basePoints, units(200));
    assert.equal(points.rewardPoints, units(90 + 50));
    assert.throws(() => beneficiaryPoints(vault.address, excluded, starts, ends, samples), /Excluded/);
    assert.throws(() => beneficiaryPoints(who, excluded, starts, ends, samples.slice(1)), /Incomplete/);
    const modified = (changes: Partial<BenefitSample>) =>
      beneficiaryPoints(who, excluded, starts, ends, [{...samples[0], ...changes}, ...samples.slice(1)]);
    assert.throws(() => modified({receipt: units(100)}), /Inconsistent/);
    assert.throws(() => modified({positions: [...samples[0].positions, ...samples[0].positions]}), /duplicate/);
    assert.throws(() => modified({timestamp: samples[1].timestamp}), /repeated/);
    const client = await viem.getPublicClient();
    await h.time.increaseTo(ends);
    const asFinance = {account: finance.account};
    await cash.write.mint([finance.account.address, 1000_000000n]);
    await cash.write.transfer([d.address, 1000_000000n], asFinance);
    await d.write.recordTransfer([starts, 1000_000000n], asFinance);
    const input = {chainId: BigInt(client.chain.id), distributor: d.address, asset: cash.address, decimals: 6,
      tge: await d.read.tge(), opening, starts, ends, evidence: keccak256(stringToHex("local disclosure")),
      fundedCash: await d.read.cashHeld([starts])};
    const material = buildQuarterlySettlement(input, [points]);
    assert.ok(verifyQuarterlySettlement(input, [points], material));
    const {settlement, entries: [entry]} = material;
    assert.deepEqual([entry.base, entry.reward], [300_000000n, 700_000000n]);
    await d.write.approveSettlement([settlement], asFinance);
    await d.write.publish([settlement], {account: publisher.account});
    await d.write.claim([starts, entry.basePoints, entry.rewardPoints, entry.proof], buyer);
    assert.equal(await cash.read.balanceOf([who]), input.fundedCash);
    assert.equal(await d.read.outstanding(), 0n);
    await h.time.increaseTo(end);
    await vault.write.claim(buyer);
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await vault.read.outstandingObligation(), 0n);
    assert.equal(await equity.read.balanceOf([who]), units(100));
    assert.equal(await d.read.paid([starts, who]), input.fundedCash);
  });
});
