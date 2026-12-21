import {readyToLaunch} from "./helpers/formalProgram.js";
import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {concatHex, encodeAbiParameters, keccak256, maxUint256, parseAbiParameters, parseUnits, stringToHex, zeroHash,
  type Address, type Hex} from "viem";

const {viem, networkHelpers: {time, loadFixture}} = await network.connect("hardhatMainnet");
const [admin, finance, publisher, alice, bob, community, treasury, team, liquidity, privateSale] =
  await viem.getWalletClients();
const groups = [community.account.address, treasury.account.address, team.account.address,
  liquidity.account.address, privateSale.account.address] as const;
const client = await viem.getPublicClient({cacheTime: 0});
const funder = {account: finance.account};
const signer = {account: publisher.account};
const a = alice.account.address, b = bob.account.address;
const usd = (amount: string) => parseUnits(amount, 6);
const id = (name: string) => keccak256(stringToHex(name));
const utc = (year: number, month: number, day = 1) => BigInt(Date.UTC(year, month - 1, day) / 1000);
const day = 86400n;

// Build the root independently of the contract. One leaf per distinct beneficiary.
function pointsLeaf(distributor: Address, asset: Address, start: bigint, wallet: Address, base: bigint, reward: bigint) {
  const fields = parseAbiParameters("uint256,address,address,bytes32,uint64,address,uint256,uint256");
  return keccak256(keccak256(encodeAbiParameters(fields, [BigInt(client.chain.id), distributor, asset,
    id("SWEET_RWA_QUARTERLY_V1"), start, wallet, base, reward])));
}

async function fixture() {
  const cash = await viem.deployContract("MockERC20", ["Mock USD", "USD", 6]);
  const now = (await client.getBlock()).timestamp;
  const year = (Math.floor(new Date(Number(now) * 1000).getUTCFullYear() / 4) + 1) * 4;
  const tge = utc(year, 1) - 60n;
  const {token: equity} = await readyToLaunch(viem, groups);
  const distributor = await viem.deployContract("QuarterlyDividendDistributor",
    [cash.address, equity.address, admin.account.address, finance.account.address, publisher.account.address]);
  await cash.write.mint([finance.account.address, usd("10000")]);
  return {cash, equity, distributor, year, tge};
}

async function closedQuarter() {
  const f = await loadFixture(fixture);
  const {distributor, cash, year, tge} = f;
  await time.setNextBlockTimestamp(tge);
  await f.equity.write.confirmTge();
  await distributor.write.scheduleOpening([0n]);
  const starts = utc(year, 1), ends = utc(year, 4);
  const leafA = pointsLeaf(distributor.address, cash.address, starts, a, 1n, 1n);
  const leafB = pointsLeaf(distributor.address, cash.address, starts, b, 2n, 2n);
  const pointsRoot = keccak256(concatHex([leafA, leafB].sort()));
  const s = {starts, ends, evidence: id("statement"), pointsRoot,
    fundedCash: usd("1000"), basePoints: 3n, rewardPoints: 3n, baseAllocated: usd("300"), rewardAllocated: usd("699.99")};
  await time.increaseTo(ends);
  return {...f, s, leafA, leafB};
}

async function published() {
  const f = await loadFixture(closedQuarter);
  await f.cash.write.approve([f.distributor.address, maxUint256], funder);
  await f.distributor.write.deposit([f.s.starts, f.s.fundedCash], funder);
  await f.distributor.write.approveSettlement([f.s], funder);
  await f.distributor.write.publish([f.s], signer);
  return f;
}

describe("Official SUGAR distribution", () => {
  it("holds each deposit for 180 full days until the beneficiary actually withdraws", async () => {
    const {equity, tge} = await loadFixture(fixture);
    const pool = await viem.deployContract("SugarOfficialLockPool", [equity.address]);
    assert.equal(await pool.read.duration(), 180n * day);
    await time.setNextBlockTimestamp(tge);
    await equity.write.confirmTge();
    await equity.write.transfer([a, 20n], {account: treasury.account});
    await equity.write.approve([pool.address, 20n], {account: alice.account});
    await pool.write.lock([15n], {account: alice.account});
    const [, , start, end] = await pool.read.positions([1n]);
    assert.equal(end - start, 180n * day);
    await time.setNextBlockTimestamp(end - 1n);
    await assert.rejects(pool.write.withdraw([1n], {account: alice.account}), /Lock has not expired/);
    await time.increaseTo(end + day);
    assert.equal((await pool.read.positions([1n]))[4], false);
    await assert.rejects(pool.write.withdraw([1n], {account: bob.account}), /Unavailable position/);
    await pool.write.withdraw([1n], {account: alice.account});
    assert.equal(await equity.read.balanceOf([a]), 20n);
    await assert.rejects(pool.write.withdraw([1n], {account: alice.account}), /Unavailable position/);
  });

  it("enforces TGE and first whole UTC day, then closes consecutive calendar quarters even for no cash or no points", async () => {
    const {distributor: d, tge, year, cash, equity} = await loadFixture(fixture);
    assert.equal(await d.read.tge(), 0n);
    assert.equal(await d.read.nextEnd(), 0n);
    await assert.rejects(d.write.scheduleOpening([tge]), /Before TGE/);
    await time.setNextBlockTimestamp(tge);
    await equity.write.confirmTge();
    await assert.rejects(d.write.scheduleOpening([tge - 1n]), /in past/);
    await assert.rejects(d.write.scheduleOpening([0n], funder), /Opening unavailable/);
    const opening = utc(year, 2, 28) + 7n;
    await d.write.scheduleOpening([opening]);
    await assert.rejects(d.write.scheduleOpening([opening]), /Opening unavailable/);
    assert.equal(await d.read.firstDay(), utc(year, 2, 28) + day);
    let starts = await d.read.firstDay();
    for (const month of [4, 7, 10, 13, 16]) {
      const ends = utc(year, month);
      assert.equal(await d.read.nextStart(), starts);
      assert.equal(await d.read.nextEnd(), ends);
      const fundedCash = month === 4 ? 0n : usd("100");
      const s = {starts, ends, evidence: id("zero-" + month), pointsRoot: zeroHash, fundedCash, basePoints: 0n, rewardPoints: 0n, baseAllocated: 0n, rewardAllocated: 0n};
      await assert.rejects(d.write.approveSettlement([s], funder), /Invalid quarter/);
      await time.increaseTo(ends);
      if (fundedCash > 0n) {
        await cash.write.approve([d.address, fundedCash], funder);
        await d.write.deposit([starts, fundedCash], funder);
      }
      await d.write.approveSettlement([s], funder);
      await d.write.publish([s], signer);
      assert.deepEqual(await d.read.unallocated([starts]), [fundedCash * 3n / 10n, fundedCash * 7n / 10n]);
      assert.equal(await d.read.outstanding(), 0n);
      await assert.rejects(d.write.claim([starts, 0n, 0n, []]), /Invalid points/);
      starts = ends;
    }
  });

  it("does not skip a midnight start, even when a century year has no leap day", async () => {
    const {distributor: d, tge, equity} = await loadFixture(fixture);
    await time.setNextBlockTimestamp(tge);
    await equity.write.confirmTge();
    const midnight = utc(2100, 2, 28);
    await d.write.scheduleOpening([midnight]);
    assert.equal(await d.read.firstDay(), midnight);
    assert.equal(await d.read.nextEnd(), utc(2100, 4));
  });

  it("requires actual period deposits, separates direct transfers and invalidates approvals on a top-up", async () => {
    const {cash, distributor: d, s} = await loadFixture(closedQuarter);
    await assert.rejects(d.write.approveSettlement([s], signer), /Finance required/);
    for (const bad of [{starts: s.starts + 1n}, {starts: s.starts + day}, {ends: s.ends - day}]) {
      await assert.rejects(d.write.approveSettlement([{...s, ...bad}], funder), /Invalid quarter/);
    }
    await assert.rejects(d.write.approveSettlement([s], funder), /Deposit mismatch/);
    await assert.rejects(d.read.disclosure([s.starts]), /Unpublished quarter/);
    await assert.rejects(d.write.recordTransfer([s.starts, 1n], funder), /No unassigned funding/);
    await assert.rejects(d.write.deposit([s.starts, 1n], signer), /Finance required/);
    await assert.rejects(d.write.deposit([s.starts, 1n], funder), /ERC20InsufficientAllowance/);
    assert.equal(await d.read.cashHeld([s.starts]), 0n);
    await cash.write.transfer([d.address, usd("600")], funder);
    await d.write.recordTransfer([s.starts, usd("600")], funder);
    await assert.rejects(d.write.recordTransfer([s.starts, 1n], funder), /No unassigned funding/);
    const partial = {...s, fundedCash: usd("600"), baseAllocated: usd("180"), rewardAllocated: usd("420")};
    await d.write.approveSettlement([partial], funder);
    await cash.write.approve([d.address, maxUint256], funder);
    await d.write.deposit([s.starts, usd("400")], funder);
    await assert.rejects(d.write.publish([partial], signer), /Settlement not approved/);
    await assert.rejects(d.write.approveSettlement([partial], funder), /Deposit mismatch/);
    await assert.rejects(d.write.approveSettlement([{...s, evidence: zeroHash}], funder), /evidence/);
    await assert.rejects(d.write.approveSettlement([{...s, baseAllocated: usd("500")}], funder), /Pool budget/);
    await assert.rejects(d.write.approveSettlement([{...s, rewardAllocated: usd("699.999")}], funder), /Fractional cent/);
    await assert.rejects(d.write.approveSettlement([{...s, rewardPoints: 0n}], funder), /Empty pool/);
    await assert.rejects(d.write.approveSettlement([{...s, pointsRoot: zeroHash}], funder), /Invalid point totals/);
    await d.write.approveSettlement([s], funder);
    await assert.rejects(d.write.publish([s], funder), /Settlement not approved/);
    await assert.rejects(d.write.publish([{...s, pointsRoot: id("other")}], signer), /Settlement not approved/);
    assert.equal(await d.read.accounted(), usd("1000"));
    assert.equal(await d.read.outstanding(), 0n);
    assert.equal(await d.read.nextStart(), s.starts);
    await d.write.publish([s], signer);
    await assert.rejects(d.write.publish([s], signer), /Settlement not approved/);
    await assert.rejects(d.write.approveSettlement([s], funder), /Invalid quarter/);
    const next = {...s, starts: s.ends, ends: await d.read.nextEnd()};
    await time.increaseTo(next.ends);
    await assert.rejects(d.write.approveSettlement([next], funder), /reused evidence/);
  });

  it("pays the 1:2 example at cent precision for each pool and retains only funded unpaid cash", async () => {
    const {cash, distributor: d, s, leafA, leafB} = await loadFixture(published);
    assert.equal(await d.read.leaf([s.starts, a, 1n, 1n]), leafA);
    assert.equal(await d.read.cent(), 10_000n);
    assert.deepEqual(await d.read.unallocated([s.starts]), [0n, usd("0.01")]);
    assert.equal(await cash.read.balanceOf([d.address]), usd("1000"));
    await assert.rejects(d.write.returnRemainder([s.starts], signer), /Return unavailable/);
    await d.write.returnRemainder([s.starts], funder);
    await assert.rejects(d.write.returnRemainder([s.starts], funder), /No remainder/);
    assert.equal(await d.read.cashHeld([s.starts]), usd("999.99"));
    await assert.rejects(d.write.claim([s.starts, 1n, 1n, [leafB]], {account: bob.account}), /Invalid proof/);
    await assert.rejects(d.write.claim([s.starts, 2n, 1n, [leafB]], {account: alice.account}), /Invalid proof/);
    await d.write.claim([s.starts, 1n, 1n, [leafB]], {account: alice.account});
    await assert.rejects(d.write.claim([s.starts, 1n, 1n, [leafB]], {account: alice.account}), /Nothing due/);
    assert.equal(await cash.read.balanceOf([a]), usd("333.33"));
    assert.equal(await d.read.outstanding(), usd("666.66"));
    const [publishedTerms,, totalPaid, unpaid, held, remainder] = await d.read.disclosure([s.starts]);
    assert.equal(publishedTerms.evidence, s.evidence);
    assert.equal(publishedTerms.fundedCash, usd("1000"));
    assert.deepEqual([totalPaid, unpaid, held, remainder], [usd("333.33"), usd("666.66"), usd("666.66"), 0n]);
    await d.write.claim([s.starts, 2n, 2n, [leafA]], {account: bob.account});
    assert.equal(await cash.read.balanceOf([b]), usd("666.66"));
    assert.equal(await d.read.outstanding(), 0n);
  });

  it("does not recycle the empty reward budget or pay a later period with an earlier proof", async () => {
    const {cash, distributor: d, s, leafB} = await loadFixture(published);
    const starts = s.ends, ends = await d.read.nextEnd();
    const single = {...s, starts, ends, pointsRoot: await d.read.leaf([starts, a, 7n, 0n]), evidence: id("second"),
      fundedCash: usd("1.01"), basePoints: 7n, rewardPoints: 0n, baseAllocated: usd("0.30"), rewardAllocated: 0n};
    await time.increaseTo(ends);
    await assert.rejects(d.write.recordTransfer([starts, 1n], funder), /No unassigned funding/);
    await d.write.deposit([starts, single.fundedCash], funder);
    await d.write.approveSettlement([single], funder);
    await d.write.publish([single], signer);
    assert.deepEqual(await d.read.unallocated([starts]), [usd("0.003"), usd("0.707")]);
    await assert.rejects(d.write.claim([starts, 1n, 0n, [leafB]], {account: alice.account}), /Invalid proof/);
    await d.write.claim([starts, 7n, 0n, []], {account: alice.account});
    assert.equal(await d.read.outstanding(), usd("999.99"));
    await d.write.claim([s.starts, 1n, 1n, [leafB]], {account: alice.account});
    assert.equal(await cash.read.balanceOf([a]), usd("333.63"));
  });

  it("adjusts unpaid reserves only with the fixed funder and tracks overpayments across cumulative corrections", async () => {
    const {cash, distributor: d, s, leafA, leafB} = await loadFixture(published);
    const change = (beneficiary: Address, revision: bigint, base: string, reward: string) =>
      ({starts: s.starts, beneficiary, revision, revised: {base: usd(base), reward: usd(reward)}, reason: id("review-" + revision)});
    const revise = async (c: ReturnType<typeof change>, points: bigint, sibling: Hex) => {
      await d.write.approveCorrection([c], funder);
      await d.write.correct([c, points, points, [sibling]], signer);
      const held = await d.read.cashHeld([s.starts]);
      assert.equal(await cash.read.balanceOf([d.address]), held);
      assert.equal(await d.read.accounted(), held);
      const ledger = await d.read.ledgers([s.starts]);
      assert.equal(await d.read.outstanding(), ledger[2] + ledger[3]);
      assert.ok(held >= ledger[2] + ledger[3]);
    };
    const reduceB = change(b, 1n, "100", "400");
    const before = await cash.read.balanceOf([finance.account.address]);
    await revise(reduceB, 2n, leafA);
    assert.equal(await cash.read.balanceOf([finance.account.address]), before);
    await d.write.returnRemainder([s.starts], funder);
    assert.equal(await cash.read.balanceOf([finance.account.address]), before + usd("166.67"));
    await assert.rejects(d.write.approveCorrection([reduceB], funder), /Wrong revision/);
    await d.write.claim([s.starts, 2n, 2n, [leafA]], {account: bob.account});
    assert.equal(await d.read.paid([s.starts, b]), usd("500"));
    const reduceA = change(a, 1n, "70", "180");
    await assert.rejects(d.write.approveCorrection([reduceA], signer), /Finance required/);
    await d.write.approveCorrection([reduceA], funder);
    await assert.rejects(d.write.correct([reduceA, 1n, 1n, [leafA]], signer), /Invalid proof/);
    await d.write.claim([s.starts, 1n, 1n, [leafB]], {account: alice.account});
    await assert.rejects(d.write.correct([reduceA, 1n, 1n, [leafB]], signer), /Correction not approved/);
    await revise(reduceA, 1n, leafB);
    assert.equal((await d.read.ledgers([s.starts]))[4], usd("83.33"));
    assert.equal((await d.read.disclosure([s.starts]))[2], usd("833.33"));
    assert.equal(await d.read.outstanding(), 0n);
    await assert.rejects(d.write.claim([s.starts, 1n, 1n, [leafB]], {account: alice.account}), /Nothing due/);
    await assert.rejects(revise(change(a, 2n, "201", "200"), 1n, leafB), /Pool budget/);
    await assert.rejects(revise(change(a, 2n, "150", "200"), 1n, leafB), /Fund correction first/);
    await d.write.deposit([s.starts, usd("16.67")], funder);
    await revise(change(a, 2n, "150", "200"), 1n, leafB);
    assert.equal((await d.read.ledgers([s.starts]))[4], 0n);
    assert.equal(await d.read.outstanding(), usd("16.67"));
    await d.write.claim([s.starts, 1n, 1n, [leafB]], {account: alice.account});
    assert.equal(await d.read.paid([s.starts, a]), usd("350"));
    const after = await d.read.disclosure([s.starts]);
    assert.deepEqual(after.slice(2), [usd("850"), 0n, 0n, 0n]);
    assert.equal(after[0].fundedCash, usd("1000"));
    assert.equal(await cash.read.balanceOf([a]), usd("350"));
    assert.equal(await d.read.outstanding(), 0n);
    assert.deepEqual(await d.read.unallocated([s.starts]), [usd("50"), usd("100")]);
    assert.equal((await d.read.periods([s.starts])).pointsRoot, s.pointsRoot);
    await assert.rejects(d.write.claim([s.starts, 1n, 1n, [leafB]], {account: alice.account}), /Nothing due/);
  });
});
