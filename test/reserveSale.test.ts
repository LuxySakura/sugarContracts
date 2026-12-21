import {readyToLaunch} from "./helpers/formalProgram.js";
import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {network} from "hardhat";
import {numberToHex, parseEther, zeroHash} from "viem";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const [admin, reserve, buyer, proceeds, ...others] = await viem.getWalletClients();
const wallets = [others[0].account.address, others[1].account.address, others[2].account.address,
  others[4].account.address, others[5].account.address] as const;
const src = {account: reserve.account}, user = {account: buyer.account};
const id = (i: number) => numberToHex(i, {size: 32});
const one = parseEther("1");

async function initial() {
  const tge = BigInt(await h.time.latest()) + 1000n;
  const {token: sugar} = await readyToLaunch(viem, wallets);
  const usd = await viem.deployContract("MockERC20", ["Test USD", "USD", 6]);
  const sale = await viem.deployContract("SugarReserveSale", [sugar.address, usd.address, admin.account.address, reserve.account.address]);
  const terms = {terms: id(7), purpose: id(8), recipient: proceeds.account.address, opens: tge + 100n, ends: tge + 200n,
    quantity: 4n * one, unitPrice: 2_000_000n};
  return {tge, sugar, usd, sale, terms};
}

describe("Unencumbered reserve sales", () => {
  it("rejects allocation wallets, pre-TGE approval, reused IDs and funding on behalf of the reserve", async () => {
    const {sale, sugar, usd, terms, tge} = await h.loadFixture(initial);
    for (const wallet of [...wallets, await sugar.read.presaleVault()]) await assert.rejects(viem.deployContract("SugarReserveSale",
      [sugar.address, usd.address, admin.account.address, wallet]), /Separate reserve/);
    await assert.rejects(sale.write.approveBatch([id(1), terms]), /Approval unavailable/);
    await h.time.setNextBlockTimestamp(tge);
    await sugar.write.confirmTge();
    await assert.rejects(sale.write.approveBatch([id(1), terms], src), /Approval unavailable/);
    await assert.rejects(sale.write.approveBatch([id(1), {...terms, purpose: zeroHash}]), /Invalid reference/);
    await sale.write.approveBatch([id(1), terms]);
    await assert.rejects(sale.write.approveBatch([id(1), terms]), /Invalid reference/);
    await sugar.write.approve([sale.address, terms.quantity], {account: others[1].account});
    await assert.rejects(sale.write.fund([id(1)], {account: others[1].account}), /Funding unavailable/);
    await sugar.write.approve([sale.address, terms.quantity], src);
    await assert.rejects(sale.write.fund([id(1)], src), /ERC20InsufficientBalance/);
    assert.equal(await sale.read.funded([id(1)]), false);
    assert.equal(await sale.read.escrowed(), 0n);
  });

  it("isolates inventory, settles exact proceeds and returns only unsold units on pause and expiry", async () => {
    const {sale, sugar, usd, terms, tge} = await h.loadFixture(initial);
    await h.time.setNextBlockTimestamp(tge);
    await sugar.write.confirmTge();
    await sugar.write.transfer([reserve.account.address, 8n * one], {account: others[1].account});
    await sugar.write.approve([sale.address, 8n * one], src);
    for (const batch of [id(1), id(2)]) {
      await sale.write.approveBatch([batch, terms]);
      await sale.write.fund([batch], src);
      await assert.rejects(sale.write.fund([batch], src), /Funding unavailable/);
    }
    const order = [id(1), id(3), terms.terms, one, 2_000_000n] as const;
    await usd.write.mint([buyer.account.address, 5_000_000n]);
    await assert.rejects(sale.write.buy(order, user), /Sale unavailable/);
    await h.time.increaseTo(terms.opens);
    await assert.rejects(sale.write.buy([id(1), id(3), zeroHash, one, 2_000_000n], user), /Sale unavailable/);
    await assert.rejects(sale.write.buy([id(1), id(3), terms.terms, one, 1_999_999n], user), /Price limit/);
    await assert.rejects(sale.write.buy([id(1), id(3), terms.terms, 5n * one, 10_000_000n], user), /Insufficient inventory/);
    await assert.rejects(sale.write.buy(order, user), /ERC20InsufficientAllowance/);
    assert.equal(await sale.read.escrowed(), 8n * one);
    await usd.write.approve([sale.address, 5_000_000n], user);
    await sale.write.buy(order, user);
    await assert.rejects(sale.write.buy(order, user), /Duplicate order/);
    await sale.write.buy([id(1), id(4), terms.terms, 1n, 1n], user);
    assert.equal(await sugar.read.balanceOf([buyer.account.address]), one + 1n);
    assert.equal(await usd.read.balanceOf([proceeds.account.address]), 2_000_001n);
    await assert.rejects(sale.write.close([id(1)], src), /Cannot close/);
    await assert.rejects(sale.write.setPaused([true], src), /Governance required/);
    await sale.write.setPaused([true]);
    await assert.rejects(sale.write.buy(order, user), /Sale unavailable/);
    await assert.rejects(sale.write.close([id(1)], user), /Cannot close/);
    await sale.write.close([id(1)], src);
    assert.equal(await sugar.read.balanceOf([reserve.account.address]), 3n * one - 1n);
    assert.equal(await sale.read.escrowed(), 4n * one);
    await sale.write.setPaused([false]);
    await assert.rejects(sale.write.fund([id(1)], src), /Funding unavailable/);
    await h.time.increaseTo(terms.ends);
    await assert.rejects(sale.write.buy([id(2), id(5), terms.terms, one, 2_000_000n], user), /Sale unavailable/);
    await sale.write.close([id(2)], user);
    await assert.rejects(sale.write.close([id(2)]), /Cannot close/);
    assert.equal(await sugar.read.balanceOf([reserve.account.address]), 7n * one - 1n);
    assert.equal(await sugar.read.balanceOf([sale.address]), 0n);
    assert.equal(await sale.read.escrowed(), 0n);
  });
});
