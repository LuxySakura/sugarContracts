import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {network} from "hardhat";
import {keccak256, stringToHex, maxUint256} from "viem";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const id = (text: string) => keccak256(stringToHex(text));
const batch = id("cash-only-1"), other = id("cash-only-2"), doc = id("signed-terms");
const day = 86400n;

async function fixture() {
  const [governance, issuer, finance, a, b, recipient] = await viem.getWalletClients();
  const cash = await viem.deployContract("MockERC20", ["Test USD", "USD", 6]);
  const book = await viem.deployContract("FinancingBatches", [cash.address, 2000n,
    governance.account.address, issuer.account.address, finance.account.address]);
  const opens = BigInt(await h.time.latest()) + 200n, closes = opens + 100n, start = closes + 100n;
  const maturity = start + 365n * day;
  const terms = {document: doc, recipient: recipient.account.address, opens, closes, start, maturity,
    annualBps: 1000, yearDays: 365, minimum: 500n, maximum: 1500n};
  const asIssuer = {account: issuer.account};
  for (const wallet of [a, b, finance]) {
    await cash.write.mint([wallet.account.address, 5000n]);
    await cash.write.approve([book.address, maxUint256], {account: wallet.account});
  }
  for (const ref of [batch, other]) {
    await book.write.offer([ref, terms], asIssuer);
    for (const wallet of [a, b]) await book.write.setLimit([ref, wallet.account.address, 1250n], asIssuer);
  }
  return {cash, book, terms, issuer, finance, a, b, recipient, asIssuer};
}

describe("FinancingBatches", () => {
  it("keeps accepted terms, participation limits, batch caps and portfolio caps independent", async () => {
    const {book, terms, a, b, asIssuer, finance} = await h.loadFixture(fixture);
    const buyer = {account: a.account};
    await assert.rejects(book.write.offer([batch, terms], asIssuer), /Unavailable batch/);
    await assert.rejects(book.write.offer([id("bad"), {...terms, yearDays: 0}], asIssuer), /Invalid terms/);
    await assert.rejects(book.write.setLimit([batch, a.account.address, 99n], buyer), /Unauthorized/);
    await assert.rejects(book.write.subscribe([batch, doc, 1n], buyer), /unavailable/);
    await h.time.increaseTo(terms.opens);
    await assert.rejects(book.write.subscribe([batch, other, 1n], buyer), /unavailable/);
    await assert.rejects(book.write.subscribe([batch, doc, 1251n], buyer), /limit/);
    await assert.rejects(book.write.subscribe([batch, doc, 1n], {account: finance.account}), /limit/);
    await book.write.subscribe([batch, doc, 1200n], buyer);
    await assert.rejects(book.write.subscribe([batch, doc, 301n], {account: b.account}), /limit/);
    await assert.rejects(book.write.subscribe([other, doc, 801n], buyer), /limit/);
    await book.write.subscribe([other, doc, 800n], buyer);
    assert.equal(await book.read.committedPrincipal(), 2000n);
    await assert.rejects(book.write.activate([batch], {account: finance.account}), /Cannot activate/);
  });

  it("refunds underfilled or unactivated offerings exactly once even while paused", async () => {
    const {book, terms, cash, a, finance} = await h.loadFixture(fixture);
    const buyer = {account: a.account};
    await h.time.increaseTo(terms.opens);
    await book.write.subscribe([batch, doc, 499n], buyer);
    await book.write.subscribe([other, doc, 500n], buyer);
    await book.write.setIntakePaused([true]);
    await assert.rejects(book.write.subscribe([batch, doc, 1n], buyer), /unavailable/);
    await h.time.increaseTo(terms.closes);
    await book.write.finalizeFailure([batch], buyer);
    await assert.rejects(book.write.finalizeFailure([other]), /Still eligible/);
    await book.write.refund([batch], buyer);
    await assert.rejects(book.write.refund([batch], buyer), /unavailable/);
    await h.time.increaseTo(terms.start + 1n);
    await book.write.setIntakePaused([false]);
    await assert.rejects(book.write.activate([other], {account: finance.account}), /Cannot activate/);
    await book.write.finalizeFailure([other], buyer);
    await book.write.refund([other], buyer);
    assert.equal(await book.read.reservedCash(), 0n);
    assert.equal(await book.read.committedPrincipal(), 0n);
    assert.equal(await cash.read.balanceOf([a.account.address]), 5000n);
  });

  it("rounds interest once per batch across two holders, rolling back an unfunded subscription", async () => {
    const {book, cash, terms, finance, a, b} = await h.loadFixture(fixture);
    const aa = {account: a.account}, bb = {account: b.account};
    await h.time.increaseTo(terms.opens);
    await book.write.subscribe([batch, doc, 301n], aa);
    await cash.write.approve([book.address, 0n], bb);
    await assert.rejects(book.write.subscribe([batch, doc, 299n], bb), /ERC20InsufficientAllowance/);
    assert.equal(await book.read.reservedCash(), 301n);
    assert.equal(await book.read.committedPrincipal(), 301n);
    await cash.write.approve([book.address, 299n], bb);
    await book.write.subscribe([batch, doc, 299n], bb);
    await h.time.increaseTo(terms.closes);
    await book.write.activate([batch], {account: finance.account});
    assert.equal(await book.read.outstandingInterest(), 60n);
    await book.write.fund([batch, 600n, 60n], {account: finance.account});
    await h.time.increaseTo(terms.maturity);
    assert.deepEqual(await book.read.claimable([batch, a.account.address]), [301n, 30n]);
    assert.deepEqual(await book.read.claimable([batch, b.account.address]), [299n, 30n]);
    await book.write.claim([batch], bb);
    await book.write.claim([batch], aa);
    assert.equal(await book.read.outstandingInterest(), 0n);
    assert.equal(await book.read.reservedCash(), 0n);
  });

  it("tracks multiple obligations on one maturity day, partial payments, late catch-up and rounding", async () => {
    const {book, terms, cash, a, b, finance, asIssuer, recipient} = await h.loadFixture(fixture);
    const aa = {account: a.account}, bb = {account: b.account}, payer = {account: finance.account};
    const due = () => book.read.dueByUtcDay([terms.maturity / day]);
    await h.time.increaseTo(terms.opens);
    await book.write.subscribe([batch, doc, 301n], aa);
    await book.write.subscribe([batch, doc, 299n], aa);
    await book.write.subscribe([batch, doc, 400n], bb);
    await book.write.subscribe([other, doc, 500n], aa);
    assert.equal(await book.read.outstandingPrincipal(), 0n);
    await h.time.increaseTo(terms.closes);
    await assert.rejects(book.write.activate([batch], asIssuer), /Unauthorized/);
    await book.write.activate([batch], payer);
    await book.write.activate([other], payer);
    assert.equal(await cash.read.balanceOf([recipient.account.address]), 1500n);
    assert.equal(await due(), 1650n);
    await assert.rejects(book.write.fund([batch, 1001n, 0n], payer), /Invalid funding/);
    await book.write.fund([batch, 501n, 51n], payer);
    await assert.rejects(book.write.claim([batch], aa), /Nothing payable/);
    await h.time.increaseTo(terms.maturity + 1n);
    await book.write.setIntakePaused([true]);
    assert.equal(await book.read.overdue([batch]), 548n);
    assert.deepEqual(await book.read.claimable([batch, a.account.address]), [300n, 30n]);
    await book.write.claim([batch], aa);
    await book.write.claim([batch], bb);
    await assert.rejects(book.write.claim([batch], aa), /Nothing payable/);
    assert.equal(await book.read.reservedCash(), 2n);
    assert.equal(await due(), 1100n);
    await book.write.fund([batch, 499n, 49n], payer);
    assert.equal(await book.read.overdue([batch]), 0n);
    await book.write.claim([batch], bb);
    await book.write.claim([batch], aa);
    assert.equal(await due(), 550n);
    assert.equal(await book.read.overdue([other]), 550n);
    await book.write.fund([other, 500n, 50n], payer);
    await book.write.claim([other], aa);
    assert.equal(await due(), 0n);
    assert.equal(await book.read.outstandingPrincipal(), 0n);
    assert.equal(await book.read.outstandingInterest(), 0n);
    assert.equal(await cash.read.balanceOf([book.address]), 0n);
    assert.equal(await cash.read.balanceOf([a.account.address]), 5110n);
    assert.equal(await cash.read.balanceOf([b.account.address]), 5040n);
  });
});
