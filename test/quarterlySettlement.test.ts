import {readyToLaunch} from "./helpers/formalProgram.js";
import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {beneficiaryPoints, webRehearsalPoints, type WebBenefitSample} from "../config/beneficiaryPoints.js";
import {getAddress, keccak256, maxUint256, parseUnits, stringToHex, zeroAddress, zeroHash} from "viem";
import {buildQuarterlySettlement, buildWebRehearsalSettlement, verifyQuarterlySettlement, type QuarterlyInput, type WalletPoints}
  from "../config/quarterlySettlement.js";

const {viem, networkHelpers} = await network.connect("hardhatMainnet");
const [admin, finance, publisher, alice, bob, carol, community, treasury, team, liquidity, privateSale] =
  await viem.getWalletClients();
const beneficiaries = [alice, bob, carol];
const usd = (n: string) => parseUnits(n, 6);
const utc = (date: string) => BigInt(Date.parse(date) / 1000);
const input: QuarterlyInput = {
  chainId: 31337n, distributor: admin.account.address, asset: finance.account.address, decimals: 6,
  tge: utc("2084-02-27T17:00:00Z"), opening: utc("2084-02-28T08:23:01Z"),
  starts: utc("2084-02-29T00:00:00Z"), ends: utc("2084-04-01T00:00:00Z"),
  evidence: keccak256(stringToHex("quarterly-cash-statement")), fundedCash: usd("1000"),
};
const points = 10n ** 18n + 1n;
const rows: WalletPoints[] = [
  {beneficiary: alice.account.address, basePoints: points, rewardPoints: points},
  {beneficiary: bob.account.address, basePoints: 2n * points, rewardPoints: 2n * points},
  {beneficiary: carol.account.address, basePoints: 3n * points, rewardPoints: 0n},
];

describe("Quarterly settlement materials", () => {
  it("takes independent minima across four distinct minute slots", () => {
    const beneficiary = alice.account.address;
    const samples = [[50n, 20n], [30n, 10n], [0n, 25n], [60n, 0n]].map(([direct, locked], i) => ({
      timestamp: input.opening + BigInt(i * 60 + 30), direct, directEligible: true,
      allocated: 100n, claimed: 80n, receipt: 20n,
      positions: locked ? [{id: 1n, amount: locked, beneficiary, withdrawn: false}] : [],
    }));
    const score = () => webRehearsalPoints(beneficiary, [], input.opening, samples);
    assert.deepEqual(score(), {beneficiary: getAddress(beneficiary), basePoints: 45n, rewardPoints: 20n});
    samples[1].timestamp = samples[0].timestamp;
    assert.throws(score, /repeated sample/);
    samples.pop();
    assert.throws(score, /Incomplete/);
  });

  it("checks original and rolling receipts independently before taking the two web minima", () => {
    const beneficiary = alice.account.address;
    const samples = [
      [0n, 0n, 0n, 5n], [40n, 50n, 0n, 40n], [60n, 50n, 20n, 10n], [60n, 50n, 30n, 100n],
    ].map(([claimed, added, taken, direct], i) => ({
      timestamp: input.opening + BigInt(i) * 60n, direct, directEligible: true,
      allocated: 100n, claimed, receipt: 100n - claimed,
      rolling: {allocated: added, claimed: taken, receipt: added - taken},
      positions: i === 2 ? [{id: 1n, beneficiary, amount: 10n, withdrawn: false}] : [],
    }));
    const score = (period: readonly WebBenefitSample[]) => webRehearsalPoints(beneficiary, [], input.opening, period);
    // Base 105/150/90/160, reward 100/110/80/60. The minima occur in different slots.
    assert.deepEqual(score(samples), {beneficiary: getAddress(beneficiary), basePoints: 90n, rewardPoints: 60n});
    assert.throws(() => score([{...samples[0], rolling: undefined}, ...samples.slice(1)]), /Incomplete rolling/);
    const last = samples[3];
    for (const [receipt, rollingReceipt] of [[41n, 20n], [40n, 19n], [41n, 19n]]) {
      const bad = {...last, receipt, rolling: {...last.rolling, receipt: rollingReceipt}};
      assert.throws(() => score([...samples.slice(0, 3), bad]), /Inconsistent receipt/);
    }
    const utcSlots = samples.map((s, i) => ({...s, timestamp: input.starts + BigInt(i) * 21600n}));
    assert.deepEqual(beneficiaryPoints(beneficiary, [], input.starts, input.starts + 86400n, utcSlots),
      {beneficiary: getAddress(beneficiary), basePoints: 60n, rewardPoints: 40n});
  });

  it("generates canonical proofs and pays the original full-precision points on the local distributor", async () => {
    const wallets = [community.account.address, treasury.account.address, team.account.address,
      liquidity.account.address, privateSale.account.address] as const;
    const {token: sugar} = await readyToLaunch(viem, wallets);
    const cash = await viem.deployContract("MockERC20", ["Local payment", "USD", input.decimals]);
    const d = await viem.deployContract("QuarterlyDividendDistributor", [cash.address, sugar.address,
      admin.account.address, finance.account.address, publisher.account.address]);
    await networkHelpers.time.setNextBlockTimestamp(input.tge);
    await sugar.write.confirmTge();
    await d.write.scheduleOpening([input.opening]);
    assert.equal(await d.read.firstDay(), input.starts);
    assert.equal(await d.read.nextEnd(), input.ends);
    const client = await viem.getPublicClient();
    const terms = {...input, chainId: BigInt(client.chain.id),
      distributor: d.address, asset: cash.address};
    const result = buildQuarterlySettlement(terms, rows);
    assert.deepEqual(result, buildQuarterlySettlement(terms, [...rows].reverse()));
    assert.ok(verifyQuarterlySettlement(terms, rows, result));
    const {settlement, entries} = result;
    assert.equal(settlement.baseAllocated, usd("300"));
    assert.equal(settlement.rewardAllocated, usd("699.99"));
    assert.deepEqual(entries.map(row => row.proof.length).sort(), [1, 2, 2]);
    await networkHelpers.time.increaseTo(terms.ends);
    const funding = settlement.fundedCash;
    await cash.write.mint([finance.account.address, funding]);
    await cash.write.approve([d.address, funding], {account: finance.account});
    await d.write.deposit([input.starts, funding], {account: finance.account});
    await d.write.approveSettlement([settlement], {account: finance.account});
    await d.write.publish([settlement], {account: publisher.account});
    for (const row of entries) {
      const {account} = beneficiaries.find(w => getAddress(w.account.address) === row.beneficiary)!;
      await d.write.claim([terms.starts, row.basePoints, row.rewardPoints, row.proof], {account});
      assert.equal(await d.read.paid([terms.starts, account.address]), row.base + row.reward);
    }
    assert.equal(await d.read.outstanding(), 0n);
    assert.deepEqual(await d.read.unallocated([terms.starts]), [0n, usd("0.01")]);
  });

  it("rounds each pool independently and verifies empty roots, empty rewards and zero cash", () => {
    const equal = rows.slice(0, 2).map(row => ({...row, basePoints: 1n, rewardPoints: 1n}));
    for (const decimals of [2, 6, 18]) {
      const cent = 10n ** BigInt(decimals - 2);
      const small = {...input, decimals, fundedCash: 10n * cent};
      const result = buildQuarterlySettlement(small, equal);
      assert.ok(verifyQuarterlySettlement(small, equal, result));
      assert.equal(result.settlement.baseAllocated, 2n * cent);
      assert.equal(result.settlement.rewardAllocated, 6n * cent);
    }
    const empty = buildQuarterlySettlement(input, []);
    assert.equal(empty.settlement.pointsRoot, zeroHash);
    assert.ok(verifyQuarterlySettlement(input, [], empty));
    const direct = rows.slice(2);
    const single = buildQuarterlySettlement(input, direct);
    assert.deepEqual(single.entries[0].proof, []);
    assert.equal(single.settlement.rewardAllocated, 0n);
    assert.ok(verifyQuarterlySettlement(input, direct, single));
    const zero = {...input, fundedCash: 0n};
    const noCash = buildQuarterlySettlement(zero, rows);
    assert.equal(noCash.settlement.baseAllocated + noCash.settlement.rewardAllocated, 0n);
    assert.notEqual(noCash.settlement.pointsRoot, zeroHash);
    assert.ok(verifyQuarterlySettlement(zero, rows, noCash));
  });

  it("pays two independent proofs on the local four-minute WebDistributor", async () => {
    const {token, usdc} = await readyToLaunch(viem, [community.account.address, treasury.account.address,
      team.account.address, liquidity.account.address, privateSale.account.address]);
    const d = await viem.deployContract("WebDistributor", [usdc.address, token.address,
      admin.account.address, finance.account.address, publisher.account.address]);
    await token.write.confirmTge();
    await d.write.scheduleOpening([0n]);
    const opening = await d.read.firstDay();
    const terms = {...input, tge: await token.read.tgeTimestamp(), opening, starts: opening,
      ends: await d.read.nextEnd(), distributor: d.address, asset: usdc.address};
    const {settlement, entries} = buildWebRehearsalSettlement(terms, rows.slice(0, 2));
    assert.equal(terms.ends, opening + 240n);
    assert.equal(entries.length, 2);
    await networkHelpers.time.increaseTo(terms.ends);
    const payer = {account: finance.account};
    await usdc.write.mint([finance.account.address, terms.fundedCash]);
    await usdc.write.approve([d.address, terms.fundedCash], payer);
    await d.write.deposit([opening, terms.fundedCash], payer);
    await d.write.approveSettlement([settlement], payer);
    await d.write.publish([settlement], {account: publisher.account});
    for (const row of entries) {
      const {account} = beneficiaries.find(w => getAddress(w.account.address) === row.beneficiary)!;
      await d.write.claim([opening, row.basePoints, row.rewardPoints, row.proof], {account});
      assert.equal(await usdc.read.balanceOf([account.address]), row.base + row.reward);
    }
    assert.equal(await d.read.outstanding(), 0n);
  });

  it("isolates web periods by network and opening while retaining the formal settlement checks", () => {
    const starts = input.opening + 240n;
    const web = {...input, chainId: 84532n, starts, ends: starts + 240n};
    const result = buildWebRehearsalSettlement(web, rows);
    assert.throws(() => buildQuarterlySettlement(web, rows), /UTC start/);
    assert.throws(() => verifyQuarterlySettlement(web, rows, result), /UTC start/);
    for (const chainId of [8453n, 1n]) {
      assert.throws(() => buildWebRehearsalSettlement({...web, chainId}, rows), /network only/);
    }
    for (const bad of [{tge: 0n}, {tge: web.opening + 1n}, {opening: starts + 240n},
      {starts: starts + 1n, ends: web.ends + 1n}, {ends: web.ends - 1n}, {ends: web.ends + 1n}]) {
      assert.throws(() => buildWebRehearsalSettlement({...web, ...bad}, rows), /Invalid web rehearsal period/);
    }
    assert.throws(() => buildWebRehearsalSettlement({...web, asset: web.distributor}, rows), /payment domain/);
    assert.throws(() => buildWebRehearsalSettlement(web, [rows[0], rows[0]]), /Duplicate beneficiary/);
  });

  it("rejects invalid precision, timing, duplicate accounts, impossible point totals and cash caps", () => {
    const duplicate = {...rows[0], beneficiary: getAddress(rows[0].beneficiary)};
    assert.throws(() => buildQuarterlySettlement(input, [...rows, duplicate]), /Duplicate beneficiary/);
    for (const bad of [{beneficiary: zeroAddress}, {beneficiary: input.distributor}, {basePoints: -1n}, {rewardPoints: points + 1n},
      {basePoints: 1.5 as unknown as bigint}, {basePoints: maxUint256}]) {
      assert.throws(() => buildQuarterlySettlement(input, [{...rows[0], ...bad}, rows[1]]));
    }
    for (const bad of [{decimals: 1}, {decimals: 19}, {decimals: 6.5}, {evidence: zeroHash},
      {fundedCash: -1n}, {asset: input.distributor},
      {opening: input.tge - 1n}, {starts: input.starts - 1n}, {starts: input.starts + 86400n}, {ends: input.ends + 1n}]) {
      assert.throws(() => buildQuarterlySettlement({...input, ...bad}, rows));
    }
  });

  it("independently detects substituted statements, roots, funding, duplicate proofs and balanced wallet tampering", () => {
    const result = buildQuarterlySettlement(input, rows);
    const {settlement: s, entries: [first, second, third]} = result;
    for (const bad of [{pointsRoot: zeroHash}, {evidence: zeroHash}, {basePoints: s.basePoints - 1n},
      {rewardPoints: 0n}, {fundedCash: s.fundedCash + 1n}, {baseAllocated: s.baseAllocated - usd("0.01")},
      {rewardAllocated: s.rewardAllocated + usd("0.01")}]) {
      assert.throws(() => verifyQuarterlySettlement(input, rows, {...result, settlement: {...s, ...bad}}));
    }
    for (const entries of [[first, second], [first, first, third], [{...first, proof: [zeroHash]}, second, third],
      [{...first, basePoints: 0n}, second, third], [{...first, base: first.base + 1n}, second, third],
      [{...first, base: first.base + usd("0.01")}, {...second, base: second.base - usd("0.01")}, third]]) {
      assert.throws(() => verifyQuarterlySettlement(input, rows, {...result, entries}));
    }
    for (const alternate of [{asset: publisher.account.address}, {chainId: input.chainId + 1n}]) {
      assert.throws(() => verifyQuarterlySettlement({...input, ...alternate}, rows, result), /pointsRoot/);
    }
  });
});
