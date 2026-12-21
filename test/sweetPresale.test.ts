import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {preparePresaleBook, readPresaleEvidence} from "../scripts/preparePresaleBook.js";
import {formalProgram} from "./helpers/formalProgram.js";
import {network} from "hardhat";
import {encodeFunctionData, getAddress, numberToHex, parseEther, zeroAddress, zeroHash} from "viem";
import {SWEET_PRESALE_ROUNDS, SWEET_ROUND_CAP} from "../config/sweetPresale.js";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const [owner, registrar, customer, other, , community, treasury, team, liquidity, privateSale] =
  await viem.getWalletClients();
const asRegistrar = {account: registrar.account}, asCustomer = {account: customer.account};
const client = await viem.getPublicClient({cacheTime: 0});
const id = (i: number) => numberToHex(i, {size: 32});
const one = parseEther("1"), cap = SWEET_ROUND_CAP;
const usd6 = 750_000n; // $0.75 buys one SUGAR
const payment = {businessId: id(1), paymentRef: id(2), usd6: 100n * usd6, beneficiary: customer.account.address};
const setup = {admin: owner.account.address, registrar: registrar.account.address, previousFifth: zeroAddress};
const empty = {source: zeroAddress, chainId: 0n, blockNumber: 0n, soldByRound: [0n, 0n, 0n, 0n]} as const;
const utc = (value: string) => BigInt(Date.parse(value) / 1000);
const [r1, r2, r3, r4, r5] = SWEET_PRESALE_ROUNDS;
// Simulate a later window so the test remains runnable after the real cutoff.
const cutoff = utc("2079-04-01T04:00:00Z"), tge = utc("2079-08-31T04:00:00Z");
const cliff = utc("2080-02-29T04:00:00Z"), finish = utc("2082-02-28T04:00:00Z");
const windows = SWEET_PRESALE_ROUNDS;

async function initial() {
  const f = await formalProgram(viem, [community.account.address, treasury.account.address, team.account.address,
    liquidity.account.address, privateSale.account.address], 12, 24);
  await h.time.increaseTo(cutoff - 100_000n);
  return f;
}

async function active() {
  const f = await h.loadFixture(initial);
  const sale = await viem.deployContract("SugarPresale", [...f.args, empty, setup, 3600n, windows]);
  await f.vault.write.setPresale([sale.address]);
  await sale.write.finalizeHistory();
  await sale.write.startRound([5, r5.price]);
  return {...f, sale};
}

describe("Sweet formal presale", () => {
  it("retains the five prices but requires an undated round controlled by its administrator", async () => {
    const {args, vault} = await h.loadFixture(initial);
    assert.equal(r5.startTime, 0n);
    assert.equal(r5.endTime, 0n);
    const sale = await viem.deployContract("SugarPresale", [...args, empty, setup, 3600n, windows]);
    await assert.rejects(viem.deployContract("SugarPresale", [args[0], args[1], args[2],
      args[3], zeroAddress, empty, setup, 3600n, windows]), /Invalid round config|Formal vault required/);
    await assert.rejects(viem.deployContract("SugarPresale", [...args, empty, setup, 3600n,
      [r1, r2, r3, r4, {...r5, startTime: r4.endTime, endTime: cutoff}]]), /TGE must follow sale|Administrator window only/);
    await vault.write.setPresale([sale.address]);
    await assert.rejects(sale.write.startRound([5, r5.price]), /Finalize history/);
    assert.equal(await sale.read.isRoundOpen(), false);
    assert.deepEqual(await sale.read.roundWindows([5]), [r5.startTime, r5.endTime]);
    for (const [i, price] of ["0.08", "0.16", "0.36", "0.72", "0.75"].entries()) {
      assert.deepEqual(await sale.read.rounds([i + 1]), [parseEther(price), 0n, parseEther("50000000"), false]);
    }
    assert.equal(await sale.read.TOTAL_CAP(), parseEther("250000000"));
    await assert.rejects(viem.deployContract("SugarPresale", [...args, empty,
      {...setup, registrar: setup.admin}, 3600n, windows]), /Separate approval required/);
  });

  it("binds two distinct approvals to the evidence without issuing transferable SUGAR", async () => {
    const {sale, token, vault, receipt} = await h.loadFixture(active);
    await assert.rejects(sale.write.proposeOffline([payment]), /Registrar required/);
    await assert.rejects(sale.write.proposeOffline([{...payment, paymentRef: zeroHash}], asRegistrar), /Invalid payment/);
    await assert.rejects(sale.write.proposeOffline([{...payment, beneficiary: vault.address}], asRegistrar), /Invalid payment/);
    await sale.write.proposeOffline([payment], asRegistrar);
    await assert.rejects(sale.write.proposeOffline([{...payment, businessId: id(3)}], asRegistrar), /Duplicate payment/);
    await assert.rejects(sale.write.proposeOffline([{...payment, paymentRef: id(4)}], asRegistrar), /Duplicate payment/);
    await assert.rejects(sale.write.approveOffline([payment], asRegistrar), /OwnableUnauthorizedAccount/);
    await assert.rejects(sale.write.approveOffline([{...payment, beneficiary: other.account.address}]), /Proposal mismatch/);
    await assert.rejects(sale.write.approveOffline([{...payment, usd6: 1n}]), /Proposal mismatch/);
    await assert.rejects(sale.write.cancelOffline([payment], asCustomer), /Cannot cancel/);
    await sale.write.cancelOffline([payment]);
    await assert.rejects(sale.write.approveOffline([payment]), /Proposal mismatch/);
    await sale.write.proposeOffline([payment], asRegistrar);
    await sale.write.pauseRound();
    await assert.rejects(sale.write.approveOffline([payment]), /Round not open/);
    assert.equal(await sale.read.totalTokensSold(), 0n);
    assert.notEqual(await sale.read.pending([payment.businessId]), zeroHash);
    assert.equal(await receipt.read.totalSupply(), 0n);
    await sale.write.startRound([5, r5.price]);
    await sale.write.approveOffline([payment]);
    assert.equal(await token.read.totalSupply(), 0n);
    const lateSource = await viem.deployContract("MockRoundHistoricalSource", [token.address, vault.address]);
    await assert.rejects(vault.write.setHistoricalSource([lateSource.address]), /History already fixed/);
    assert.equal(await sale.read.purchasedTokens([customer.account.address]), 100n * one);
    assert.equal(await sale.read.purchasedTokens([owner.account.address]), 0n);
    assert.equal(await receipt.read.balanceOf([customer.account.address]), 100n * one);
    await assert.rejects(sale.write.approveOffline([payment]), /Proposal mismatch/);
    await assert.rejects(sale.write.proposeOffline([payment], asRegistrar), /Duplicate payment/);
    await assert.rejects(sale.write.cancelOffline([payment]), /Proposal mismatch/);
  });

  it("distinguishes a reversible pause from manual final closure without removing sold rights", async () => {
    const {sale, receipt} = await h.loadFixture(active);
    await sale.write.proposeOffline([payment], asRegistrar);
    await sale.write.pauseRound();
    await assert.rejects(sale.write.approveOffline([payment]), /Round not open/);
    await sale.write.startRound([5, r5.price]);
    await sale.write.approveOffline([payment]);
    const another = {...payment, businessId: id(7), paymentRef: id(8)};
    await sale.write.proposeOffline([another], asRegistrar);
    await assert.rejects(sale.write.closeSale(asRegistrar), /OwnableUnauthorizedAccount/);
    await assert.rejects(sale.write.closeSale(), /Reconcile pending/);
    await sale.write.cancelOffline([another], asRegistrar);
    assert.equal(await sale.read.pendingCount(), 0n);
    await sale.write.closeSale();
    assert.equal(await sale.read.saleClosedAt(), BigInt(await h.time.latest()));
    assert.equal(await sale.read.isRoundOpen(), false);
    await assert.rejects(sale.write.approveOffline([another]), /Round not open/);
    await assert.rejects(sale.write.startRound([5, r5.price]), /Round ended/);
    assert.equal(await receipt.read.balanceOf([customer.account.address]), 100n * one);
  });

  it("refuses mismatched snapshot blocks or on-chain totals before irreversible binding", async () => {
    const {args, vault} = await h.loadFixture(initial);
    const blockNumber = await client.getBlockNumber();
    const snapshot = {source: other.account.address, blockNumber, chainId: BigInt(client.chain.id),
      soldByRound: [one, 0n, 0n, 0n]} as const;
    const sale = await viem.deployContract("SugarPresale", [...args, snapshot, setup, 3600n, windows]);
    await vault.write.setPresale([sale.address]);
    for (const height of [blockNumber - 1n, blockNumber]) {
      const history = await viem.deployContract("HistoricalPresaleAdapter",
        [owner.account.address, other.account.address, vault.address, height, [one, 0n, 0n, 0n, 0n]]);
      await assert.rejects(vault.write.setHistoricalSource([history.address]), /Unsealed snapshot/);
      await history.write.registerRows([[{businessId: id(55), paymentRef: id(56), beneficiary: customer.account.address,
        round: 1, amount: one, offline: true}]]);
      await history.write.sealSnapshot({account: other.account});
      await assert.rejects(vault.write.setHistoricalSource([history.address]),
        height < blockNumber ? /Snapshot mismatch/ : /Online sales mismatch/);
      assert.equal(await vault.read.historicalSource(), zeroAddress);
    }
  });

  it("stays open beyond a nominal date, combines all currencies and enforces 6+24 calendar months from actual TGE", async () => {
    const {sale, token, vault, receipt, usdc, usdt, feed} = await h.loadFixture(active);
    for (const cash of [usdc, usdt]) {
      await cash.write.mint([customer.account.address, 100n * usd6]);
      await cash.write.approve([sale.address, 100n * usd6], asCustomer);
    }
    await sale.write.buyWithUSDC([100n * usd6], asCustomer);
    await sale.write.buyWithUSDT([100n * usd6], asCustomer);
    await feed.write.updateAnswer([3000n * 10n ** 8n]);
    await sale.write.buyWithETH({...asCustomer, value: parseEther("0.025")});
    await sale.write.proposeOffline([payment], asRegistrar);
    await sale.write.approveOffline([payment]);
    assert.equal(await usdc.read.balanceOf([sale.address]), 100n * usd6);
    assert.equal(await sale.read.totalTokensSold(), 400n * one);
    assert.equal(await token.read.balanceOf([vault.address]), 0n);
    assert.equal(await receipt.read.totalSupply(), 400n * one);
    await h.time.increaseTo(cutoff + 86400n);
    assert.equal(await sale.read.isRoundOpen(), true);
    await assert.rejects(token.write.confirmTge(), /Close sale first/);
    assert.equal(await token.read.totalSupply(), 0n);
    await sale.write.closeSale();
    await assert.rejects(sale.write.buyWithETH({...asCustomer, value: 1n}), /Round not open/);
    await assert.rejects(sale.write.startRound([5, r5.price]), /Round ended/);
    assert.equal(await vault.read.tgeTimestamp(), 0n);
    assert.equal(await token.read.tgeTimestamp(), 0n);
    await assert.rejects(vault.read.setRoundSchedule([5, tge, cliff, finish]), /Schedules follow TGE/);
    await assert.rejects(vault.write.claim(asCustomer), /Nothing to claim/);
    await h.time.setNextBlockTimestamp(tge);
    await token.write.confirmTge();
    assert.equal(await vault.read.tgeTimestamp(), tge);
    assert.equal(await token.read.tgeTimestamp(), tge);
    assert.equal(await token.read.balanceOf([vault.address]), 400n * one);
    for (let i = 1; i <= 5; i++) assert.deepEqual(await vault.read.roundSchedules([i]), [tge, cliff, finish, true]);
    await h.time.increaseTo(cliff);
    assert.equal(await vault.read.claimableAmount([customer.account.address]), 0n);
    await h.time.setNextBlockTimestamp((finish + cliff) / 2n);
    await vault.write.claimRound([5], asCustomer);
    assert.equal(await receipt.read.totalSupply(), 200n * one);
    assert.equal(await token.read.balanceOf([customer.account.address]), 200n * one);
    await h.time.setNextBlockTimestamp(finish);
    await vault.write.claim(asCustomer);
    assert.equal(await token.read.balanceOf([customer.account.address]), 400n * one);
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await vault.read.outstandingObligation(), 0n);
  });

  it("imports actual legacy and both fifth sales plus cash only once, then enforces the combined cap", async () => {
    const {args, token, vault, receipt, usdc, usdt, feed} = await h.loadFixture(initial);
    const priorEnd = cutoff - 20_000n;
    const old = await viem.deployContract("MockERC20", ["Older", "OLD", 18]);
    const logic = await viem.deployContract("SugarPresaleVestingContinuation");
    const init = encodeFunctionData({abi: logic.abi, functionName: "initialize",
      args: [old.address, owner.account.address, priorEnd, cap]});
    const proxy = await viem.deployContract("SugarVestingProxy", [logic.address, init]);
    const priorVault = await viem.getContractAt("SugarPresaleVestingContinuation", proxy.address);
    const priorReceipt = await viem.getContractAt("SugarPresaleReceipt", await priorVault.read.receiptToken());
    const prior = await viem.deployContract("PresaleV2", [old.address, usdt.address, usdc.address, feed.address,
      priorVault.address, empty, owner.account.address, 3600n, [r1, r2, r3, r4, {...r5, startTime: r4.endTime, endTime: priorEnd}], cap]);
    await priorVault.write.setPresale([prior.address]);
    await old.write.mint([prior.address, cap]);
    await prior.write.startRound([5, r5.price]);
    await usdc.write.mint([customer.account.address, 101n * usd6]);
    await usdc.write.approve([prior.address, 50n * usd6], asCustomer);
    await prior.write.buyWithUSDC([50n * usd6], asCustomer);
    await prior.write.pauseRound();
    const first = await viem.deployContract("Presale", [old.address, usdt.address, usdc.address, feed.address]);
    await old.write.mint([first.address, one]);
    await first.write.startRound([1, r1.price]);
    await usdc.write.mint([customer.account.address, 80_000n]);
    await usdc.write.approve([first.address, 80_000n], asCustomer);
    await first.write.buyWithUSDC([80_000n], asCustomer);
    await first.write.pauseRound();
    const migration = {...setup, previousFifth: prior.address};
    const snapshot = {source: first.address, chainId: BigInt(client.chain.id), blockNumber: await client.getBlockNumber(),
      soldByRound: [one, 0n, 0n, 0n]} as const;
    await assert.rejects(viem.deployContract("SugarPresale", [...args, snapshot, migration, 3600n, windows]),
      /Prior sale not final/);
    const successor = await viem.deployContract("PresaleV2Continuation", [prior.address, owner.account.address]);
    await priorVault.write.activateContinuation([successor.address]);
    await prior.write.withdrawFunds([old.address]);
    await old.write.transfer([successor.address, cap - 50n * one]);
    await successor.write.startRound([5, r5.price]);
    await h.time.increaseTo(priorEnd);
    await usdc.write.approve([successor.address, 50n * usd6], asCustomer);
    await successor.write.buyWithUSDC([50n * usd6], asCustomer);
    await assert.rejects(viem.deployContract("SugarPresale", [...args, snapshot, migration, 3600n, windows]),
      /Prior sale superseded/);
    const current = {...setup, previousFifth: successor.address};
    await assert.rejects(viem.deployContract("SugarPresale", [...args, snapshot, current, 3600n, windows]),
      /Prior sale not final/);
    await successor.write.pauseRound();
    const height = await client.getBlockNumber();
    const inputs = await readPresaleEvidence(client, {original: first.address, fromBlock: 0n, blockNumber: height,
      chunkSize: 17n, fifthSources: [prior.address, successor.address],
      cash: [{businessId: payment.businessId, paymentRef: id(42), beneficiary: customer.account.address,
        round: 3, amountTokens: "2.25"}]});
    const {logs} = inputs;
    const book = preparePresaleBook(inputs);
    assert.equal(book.rows.length, 4);
    assert.equal(book.keys.length, 3);
    assert.throws(() => preparePresaleBook({...inputs, logs: [...logs, logs[0]]}), /Duplicate log/);
    assert.throws(() => preparePresaleBook({...inputs, cash: [...inputs.cash, ...inputs.cash]}), /Duplicate purchase/);
    assert.throws(() => preparePresaleBook({...inputs, logs: logs.filter(l => l.address !== successor.address)}), /sales mismatch/);
    const sale = await viem.deployContract("SugarPresale", [...args, book.legacySnapshot, current, 3600n, windows]);
    assert.equal(await sale.read.priorFifthSold(), 100n * one);
    await vault.write.setPresale([sale.address]);
    await assert.rejects(sale.write.finalizeHistory(), /Missing historical buyers/);
    const history = await viem.deployContract("HistoricalPresaleAdapter",
      [owner.account.address, other.account.address, vault.address, height, book.totals]);
    await history.write.registerRows([book.rows]);
    await history.write.sealSnapshot({account: other.account});
    await vault.write.setHistoricalSource([history.address]);
    await history.write.loadBatch([book.keys]);
    await sale.write.finalizeHistory();
    await sale.write.startRound([5, r5.price]);
    assert.equal(await receipt.read.balanceOf([customer.account.address]), parseEther("103.25"));
    assert.equal(await old.read.balanceOf([customer.account.address]), one);
    assert.equal(await priorReceipt.read.totalSupply(), 100n * one);
    await assert.rejects(sale.write.proposeOffline([payment], asRegistrar), /Historical payment/);
    const remaining = {...payment, businessId: id(3), usd6: 49_999_900n * usd6};
    await sale.write.proposeOffline([remaining], asRegistrar);
    await usdc.write.approve([sale.address, usd6], asCustomer);
    await sale.write.buyWithUSDC([usd6], asCustomer);
    await assert.rejects(sale.write.approveOffline([remaining]), /Round cap exceeded/);
    await sale.write.cancelOffline([remaining]);
    const finalPayment = {...remaining, usd6: remaining.usd6 - usd6};
    await sale.write.proposeOffline([finalPayment], asRegistrar);
    await sale.write.approveOffline([finalPayment]);
    assert.equal((await sale.read.rounds([5]))[1], cap);
    assert.equal(await sale.read.totalTokensSold(), cap + parseEther("3.25"));
    assert.equal(await receipt.read.totalSupply(), cap + parseEther("3.25"));
    await sale.write.closeSale();
    await h.time.setNextBlockTimestamp(tge);
    await token.write.confirmTge();
    assert.equal(await token.read.balanceOf([vault.address]), cap + parseEther("3.25"));
    await h.time.increaseTo(finish);
    await vault.write.claim(asCustomer);
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await token.read.balanceOf([customer.account.address]), cap + parseEther("3.25"));
    assert.equal(await old.read.balanceOf([customer.account.address]), one);
    assert.equal(await priorReceipt.read.totalSupply(), 100n * one);
    assert.equal(await vault.read.owner(), getAddress(owner.account.address));
  });
});
