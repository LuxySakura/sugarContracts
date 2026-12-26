import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {encodeAbiParameters, getAddress, getContractAddress, keccak256, numberToHex, parseEther, zeroAddress, zeroHash} from "viem";
import {formalProgram, readyToLaunch} from "./helpers/formalProgram.js";
import {SWEET_PRESALE_ROUNDS} from "../config/sweetPresale.js";

const {viem, networkHelpers} = await network.connect("hardhatMainnet");
const [admin, buyer, approver, community, treasury, team, liquidity, privateSale] = await viem.getWalletClients();
const wallets = [community.account.address, treasury.account.address, team.account.address,
  liquidity.account.address, privateSale.account.address] as const;
const client = await viem.getPublicClient({cacheTime: 0});
const utc = (date: string) => BigInt(Date.parse(date + "T06:30:00Z") / 1000);
const tge = utc("2079-08-31"), cliff = utc("2080-02-29"), end = utc("2082-02-28");
const units = (whole: number) => parseEther(String(whole));
const id = (i: number) => numberToHex(i, {size: 32});
const row = (i: number, amount: number, round = 1, offline = false) => ({
  businessId: id(i), paymentRef: id(i + 100), beneficiary: buyer.account.address, round, amount: units(amount), offline,
});
const rows = [row(1, 10), row(2, 5, 1, true), row(3, 7, 2, true), row(4, 2, 5, true)];
const keys = [1, 2, 5].map(round => ({round, beneficiary: buyer.account.address}));
const review = {account: approver.account};

async function fixture() {
  const f = await formalProgram(viem, wallets);
  const height = await client.getBlockNumber();
  const snapshot = {source: community.account.address, chainId: BigInt(client.chain.id), blockNumber: height,
    soldByRound: [units(10), 0n, 0n, 0n]} as const;
  const sale = await viem.deployContract("SugarPresale", [...f.args, snapshot, f.setup, 3600n, SWEET_PRESALE_ROUNDS]);
  await f.vault.write.setPresale([sale.address]);
  const adapter = await viem.deployContract("HistoricalPresaleAdapter", [admin.account.address, approver.account.address,
    f.vault.address, height, [units(15), units(7), 0n, 0n, units(2)]]);
  return {...f, sale, adapter, height};
}

async function sealed() {
  const f = await fixture();
  await f.adapter.write.registerRows([rows]);
  await f.adapter.write.sealSnapshot(review);
  await f.vault.write.setHistoricalSource([f.adapter.address]);
  return f;
}

describe("Formal SUGAR issuance and historical presale", () => {
  it("keeps supply zero until launch and rejects overlapping wallets or invalid private terms", async () => {
    const {token, vault} = await networkHelpers.loadFixture(fixture);
    assert.equal(await token.read.name(), "SUGAR Coin");
    assert.equal(await token.read.symbol(), "SUGAR");
    assert.equal(await token.read.decimals(), 18);
    assert.equal(await token.read.totalSupply(), 0n);
    assert.equal(await token.read.tgeTimestamp(), 0n);
    await assert.rejects(token.write.bindPresaleVault([vault.address]), /Invalid vault/);
    await assert.rejects(token.write.confirmTge(review), /AccessControlUnauthorizedAccount/);
    await assert.rejects(token.write.confirmTge(), /Close sale first/);
    await assert.rejects(viem.deployContract("SugarFixedSupply", [admin.account.address,
      [wallets[0], wallets[0], wallets[2], wallets[3], wallets[4]], 9, 21]), /Invalid wallet/);
    for (const [cliff, term] of [[8, 21], [12, 25]]) {
      await assert.rejects(viem.deployContract("SugarFixedSupply", [admin.account.address, wallets, cliff, term]), /Private terms/);
    }
  });

  it("preserves locked principal through burns and allowances and allocates all unsold tokens to DAO on TGE", async () => {
    const {token, vault} = await readyToLaunch(viem, wallets);
    await assert.rejects(token.write.transfer([buyer.account.address, 1n], {account: treasury.account}), /TGE pending/);
    await token.write.approve([buyer.account.address, 1n], {account: treasury.account});
    await assert.rejects(token.write.transferFrom([wallets[1], buyer.account.address, 1n], {account: buyer.account}), /TGE pending/);
    await networkHelpers.time.setNextBlockTimestamp(tge);
    await token.write.confirmTge();
    await assert.rejects(token.write.confirmTge(), /Launch unavailable/);
    assert.equal(await token.read.totalSupply(), units(2_000_000_000));
    assert.deepEqual(await token.read.grants([wallets[4]]), [units(40_000_000), utc("2080-05-31"), end]);
    assert.equal(await token.read.balanceOf([vault.address]), 0n);
    const balances = await Promise.all(wallets.map(w => token.read.balanceOf([w])));
    assert.deepEqual(balances, [850, 610, 360, 140, 40].map(n => units(n * 1_000_000)));
    assert.equal(await token.read.lockedGrant([wallets[3]]), 0n);
    await token.write.transfer([buyer.account.address, units(5)], {account: treasury.account});
    await token.write.burn([units(5)], {account: buyer.account});
    assert.equal(await token.read.totalSupply(), units(1_999_999_995));
    await assert.rejects(token.write.burn([1n], {account: team.account}), /Grant locked/);
    await token.write.approve([buyer.account.address, 1n], {account: team.account});
    await assert.rejects(token.write.transferFrom([wallets[2], buyer.account.address, 1n], {account: buyer.account}), /Grant locked/);
    const [, start, finish] = await token.read.grants([wallets[2]]);
    assert.deepEqual([start, finish], [utc("2080-08-31"), utc("2083-08-31")]);
    await networkHelpers.time.increaseTo((start + finish) / 2n);
    assert.equal(await token.read.lockedGrant([wallets[2]]), units(180_000_000));
    await token.write.transfer([buyer.account.address, units(180_000_000)], {account: team.account});
    await networkHelpers.time.increaseTo(finish);
    assert.equal(await token.read.lockedGrant([wallets[0]]), 0n);
    await token.write.transfer([buyer.account.address, units(180_000_000)], {account: team.account});
  });

  it("reuses a dedicated SugarVesting list for community grants without releasing more than the group schedule", async () => {
    await networkHelpers.loadFixture(fixture);
    const total = units(850_000_000);
    const root = keccak256(keccak256(encodeAbiParameters([{type: "address"}, {type: "uint256"}],
      [buyer.account.address, total])));
    const nonce = await client.getTransactionCount({address: admin.account.address});
    const futureToken = getContractAddress({from: admin.account.address, nonce: BigInt(nonce + 1)});
    const finish = utc("2083-08-31");
    const vest = await viem.deployContract("SugarVesting", [futureToken, admin.account.address, root,
      total, tge, 0n, finish - tge, 0n]);
    const {token} = await readyToLaunch(viem, [vest.address, wallets[1], wallets[2], wallets[3], wallets[4]]);
    assert.equal(getAddress(token.address), futureToken);
    await networkHelpers.time.setNextBlockTimestamp(tge);
    await token.write.confirmTge();
    assert.equal(await token.read.balanceOf([vest.address]), total);
    await networkHelpers.time.setNextBlockTimestamp((tge + finish) / 2n);
    await vest.write.claim([total, []], {account: buyer.account});
    assert.equal(await token.read.balanceOf([buyer.account.address]), total / 2n);
    assert.equal(await token.read.lockedGrant([vest.address]), await vest.read.outstandingObligation());
    await networkHelpers.time.setNextBlockTimestamp(finish);
    await vest.write.claim([total, []], {account: buyer.account});
    assert.equal(await token.read.balanceOf([buyer.account.address]), total);
    assert.equal(await vest.read.outstandingObligation(), 0n);
  });

  it("validates five round caps, reviewers, recipient and duplicate evidence atomically", async () => {
    const {adapter, vault, height, sale} = await networkHelpers.loadFixture(fixture);
    await assert.rejects(viem.deployContract("HistoricalPresaleAdapter", [admin.account.address,
      admin.account.address, vault.address, height, [1n, 0n, 0n, 0n, 0n]]), /Separate reviewers/);
    await assert.rejects(viem.deployContract("HistoricalPresaleAdapter", [admin.account.address,
      approver.account.address, vault.address, height, [0n, 0n, 0n, 0n, units(50_000_001)]]), /Round cap exceeded/);
    await assert.rejects(adapter.write.registerRows([rows], review), /Registration unavailable/);
    await assert.rejects(adapter.write.registerRows([[row(1, 10, 6)]]), /Invalid entitlement/);
    await assert.rejects(adapter.write.registerRows([[{...rows[0], beneficiary: zeroAddress}]]), /Invalid entitlement/);
    await assert.rejects(adapter.write.registerRows([[{...rows[0], paymentRef: zeroHash}]]), /Missing payment evidence/);
    await assert.rejects(adapter.write.registerRows([[rows[0], {...rows[1], businessId: id(1)}]]), /Duplicate evidence/);
    assert.equal(await adapter.read.businessRecorded([id(1)]), false);
    await adapter.write.registerRows([[rows[0]]]);
    await assert.rejects(adapter.write.registerRows([[{...rows[1], paymentRef: rows[0].paymentRef}]]), /Duplicate evidence/);
    await assert.rejects(adapter.write.registerRows([[row(2, 6)]]), /Snapshot quota exceeded/);
    await assert.rejects(adapter.write.sealSnapshot(), /Approval unavailable/);
    await assert.rejects(adapter.write.sealSnapshot(review), /Incomplete round/);
    await assert.rejects(adapter.write.loadBatch([keys]), /Inactive snapshot/);
    await assert.rejects(sale.write.finalizeHistory(), /Missing historical buyers/);
    await assert.rejects(vault.write.setHistoricalSource([adapter.address]), /Unsealed snapshot/);
  });

  it("loads mixed payments once per beneficiary and round, with atomic retries and no legacy burn", async () => {
    const {adapter, vault, receipt, token, sale} = await networkHelpers.loadFixture(sealed);
    await assert.rejects(adapter.write.registerRows([rows]), /Registration unavailable/);
    await assert.rejects(adapter.write.loadBatch([[keys[0], {...keys[1], round: 4}]]), /Unknown credit/);
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await adapter.read.outstanding(), units(24));
    await adapter.write.loadBatch([[keys[0], keys[0]]], review);
    assert.equal(await receipt.read.totalSupply(), units(15));
    await assert.rejects(sale.write.finalizeHistory(), /Load all buyers first/);
    await assert.rejects(sale.write.startRound([5, SWEET_PRESALE_ROUNDS[4].price]), /Finalize history/);
    await adapter.write.loadBatch([keys]);
    await sale.write.finalizeHistory();
    await adapter.write.loadBatch([keys]);
    assert.equal(await receipt.read.balanceOf([buyer.account.address]), units(24));
    assert.equal(await vault.read.totalAllocated(), units(24));
    assert.equal(await vault.read.roundAllocations([1, buyer.account.address]), units(15));
    assert.equal(await vault.read.roundAllocations([5, buyer.account.address]), units(2));
    assert.equal(await sale.read.totalTokensSold(), units(24));
    assert.equal(await adapter.read.outstanding(), 0n);
    assert.equal(await token.read.totalSupply(), 0n);
    assert.equal(await vault.read.claimableAmount([buyer.account.address]), 0n);
    await assert.rejects(vault.write.registerHistorical([buyer.account.address, 1, units(10)]), /Only historical/);
  });

  it("reconciles the 250M reserve, issues five calendars once and serves partial and final website claims", async () => {
    const {adapter, vault, sale, receipt, token} = await networkHelpers.loadFixture(sealed);
    const schedule = await viem.deployContract("SugarPresaleSchedule", [tge]);
    assert.equal(await schedule.read.releaseStart(), cliff);
    assert.equal(await schedule.read.releaseEnd(), end);
    await adapter.write.loadBatch([keys]);
    await sale.write.finalizeHistory();
    await sale.write.closeSale();
    await assert.rejects(schedule.read.callsFor([vault.address]), /Undated program/);
    await networkHelpers.time.setNextBlockTimestamp(tge);
    await token.write.confirmTge();
    assert.equal(await schedule.read.matches([vault.address]), true);
    assert.equal(await token.read.balanceOf([treasury.account.address]), units(610_000_000 - 24));
    assert.equal(await token.read.balanceOf([vault.address]), units(24));
    assert.equal(await receipt.read.totalSupply(), await vault.read.outstandingObligation());
    await networkHelpers.time.increaseTo(cliff);
    assert.equal(await vault.read.claimableAmount([buyer.account.address]), 0n);
    await networkHelpers.time.setNextBlockTimestamp((cliff + end) / 2n);
    await vault.write.claimRound([1], {account: buyer.account});
    assert.equal(await token.read.balanceOf([buyer.account.address]), parseEther("7.5"));
    assert.equal(await receipt.read.totalSupply(), await vault.read.outstandingObligation());
    await networkHelpers.time.setNextBlockTimestamp(end);
    await vault.write.claim({account: buyer.account});
    assert.equal(await token.read.balanceOf([buyer.account.address]), units(24));
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await token.read.balanceOf([vault.address]), 0n);
    await assert.rejects(vault.write.claim({account: buyer.account}), /Nothing to claim/);
  });

  it("locks fungible LP receipts for twelve months from deposit and releases once to the fixed recipient", async () => {
    await networkHelpers.loadFixture(fixture);
    const lp = await viem.deployContract("MockERC20", ["Pool", "LP", 18]);
    const lock = await viem.deployContract("SugarLiquidityLock", [lp.address, treasury.account.address]);
    await lp.write.mint([admin.account.address, units(10)]);
    await lp.write.approve([lock.address, units(10)]);
    await assert.rejects(lock.write.lock([1n], {account: buyer.account}), /Unavailable deposit/);
    await networkHelpers.time.setNextBlockTimestamp(cliff);
    await lock.write.lock([units(10)]);
    assert.equal(await lock.read.unlockAt(), utc("2081-02-28"));
    await assert.rejects(lock.write.lock([1n]), /Unavailable deposit/);
    await assert.rejects(lock.write.release(), /Unavailable liquidity/);
    await networkHelpers.time.setNextBlockTimestamp(utc("2081-02-28"));
    await lock.write.release({account: buyer.account});
    assert.equal(await lp.read.balanceOf([treasury.account.address]), units(10));
    await assert.rejects(lock.write.release(), /Unavailable liquidity/);
  });
});
