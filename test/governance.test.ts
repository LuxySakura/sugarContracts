import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {network} from "hardhat";
import {encodeFunctionData, keccak256, stringToHex, zeroHash, type Hex} from "viem";

const {viem, networkHelpers: h} = await network.connect("hardhatMainnet");
const ref = (s: string) => keccak256(stringToHex(s));
const delay = 3600n;

async function fixture() {
  const [collector, proposer, executor, seller, recipient] = await viem.getWalletClients();
  const cash = await viem.deployContract("MockERC20", ["Test cash", "USD", 6]);
  const token = await viem.deployContract("SugarCoin", [seller.account.address, "SUGAR", "SUGAR", 1n]);
  const governance = await viem.deployContract("SugarGovernance", [delay, proposer.account.address, executor.account.address]);
  const treasury = await viem.deployContract("SugarTreasury", [cash.address, token.address, governance.address, collector.account.address]);
  const asSeller = {account: seller.account};
  await cash.write.mint([collector.account.address, 1000n]);
  await cash.write.approve([treasury.address, 1000n]);
  await token.write.approve([treasury.address, 1000n], asSeller);
  await treasury.write.collect([ref("fee"), 1000n, true]);
  async function schedule(data: Hex, salt: string, target = treasury.address) {
    const op = [target, 0n, data, zeroHash, ref(salt)] as const;
    await governance.write.schedule([...op, delay], {account: proposer.account});
    return (actor = executor) => governance.write.execute(op, {account: actor.account});
  }
  const buckets = () => Promise.all([0n, 1n, 2n, 3n].map(i => treasury.read.budget([i])));
  return {cash, token, governance, treasury, proposer, recipient, seller, asSeller, schedule, buckets};
}

describe("SugarGovernance and SugarTreasury", () => {
  it("accounts for two 5% components, rolling dust and unique deposit references", async () => {
    const {cash, treasury, buckets, asSeller} = await h.loadFixture(fixture);
    assert.deepEqual(await buckets(), [70n, 15n, 10n, 5n]);
    await assert.rejects(treasury.write.collect([ref("fee"), 100n, false]), /Invalid reference/);
    await assert.rejects(treasury.write.collect([ref("x"), 100n, false], asSeller), /Invalid collection/);
    await treasury.write.collect([ref("deposit1"), 9n, false]);
    assert.equal(await treasury.read.roundingReserve(), 9n);
    await treasury.write.collect([ref("deposit2"), 1n, false]);
    assert.equal(await treasury.read.roundingReserve(), 0n);
    assert.deepEqual(await buckets(), [74n, 18n, 12n, 6n]);
    assert.equal(await cash.read.balanceOf([treasury.address]), 110n);
  });

  it("enforces the delay, role separation, purpose limits and replay prevention", async () => {
    const {treasury, cash, governance, proposer, recipient, schedule} = await h.loadFixture(fixture);
    const to = recipient.account.address;
    const id = ref("bill");
    const spend = (purpose: number, amount: bigint) => encodeFunctionData({abi: treasury.abi,
      functionName: "spend", args: [id, purpose, to, amount]});
    await assert.rejects(viem.deployContract("SugarGovernance", [delay, to, to]), /Separate roles/);
    await assert.rejects(treasury.write.spend([id, 1, to, 10n]), /Governance only/);
    const execute = await schedule(spend(1, 10n), "bill");
    await assert.rejects(execute(), /TimelockUnexpectedOperationState/);
    const bypass = await schedule(spend(0, 1n), "bypass");
    const excess = await schedule(spend(2, 11n), "excess");
    const replay = await schedule(spend(1, 1n), "replay");
    const removeDelay = await schedule(encodeFunctionData({abi: governance.abi, functionName: "updateDelay", args: [0n]}),
      "delay", governance.address);
    await h.time.increase(delay);
    await assert.rejects(execute(proposer), /AccessControlUnauthorizedAccount/);
    await assert.rejects(removeDelay(), /Delay required/);
    await assert.rejects(bypass(), /Buyback requires burn/);
    await assert.rejects(excess(), /Invalid spend/);
    await execute();
    await assert.rejects(replay(), /Invalid reference/);
    assert.equal(await cash.read.balanceOf([to]), 10n);
  });

  it("requires a live seller quote, a matching price and payment in the same transaction as burning", async () => {
    const {cash, token, treasury, seller, asSeller, schedule} = await h.loadFixture(fixture);
    const id = ref("spot"), who = seller.account.address;
    const supply = await token.read.totalSupply();
    const expiry = BigInt(await h.time.latest()) + 3n * delay;
    const place = (cost: bigint) => treasury.write.quote([id, 300n, cost, expiry], asSeller);
    const order = (cost: bigint) => encodeFunctionData({abi: treasury.abi, functionName: "buyAndBurn",
      args: [id, who, 300n, cost, expiry]});
    const execute = await schedule(order(60n), "matching");
    const over = await schedule(order(71n), "over");
    await h.time.increase(delay);
    await assert.rejects(execute(), /Missing seller consent/);
    await place(71n);
    await assert.rejects(execute(), /Missing seller consent/);
    await assert.rejects(over(), /Invalid spend/);
    assert.equal(await treasury.read.processed([id]), false);
    assert.equal(await token.read.totalSupply(), supply);
    assert.equal(await token.read.balanceOf([who]), supply);
    await place(60n);
    await treasury.write.cancelQuote([id], asSeller);
    await assert.rejects(execute(), /Missing seller consent/);
    await place(60n);
    await execute();
    assert.equal(await token.read.totalSupply(), supply - 300n);
    assert.equal(await treasury.read.totalBurned(), 300n);
    assert.equal(await cash.read.balanceOf([who]), 60n);
    assert.equal(await treasury.read.budget([0n]), 10n);
    assert.equal(await treasury.read.sellerQuotes([who, id]), zeroHash);
    await assert.rejects(place(60n), /Invalid quote/);
  });

  it("leaves an expired quote unpaid even after governance approval", async () => {
    const {treasury, seller, asSeller, schedule} = await h.loadFixture(fixture);
    const expires = BigInt(await h.time.latest()) + delay, id = ref("old");
    await treasury.write.quote([id, 1n, 1n, expires], asSeller);
    const execute = await schedule(encodeFunctionData({abi: treasury.abi, functionName: "buyAndBurn",
      args: [id, seller.account.address, 1n, 1n, expires]}), "expired");
    await h.time.increase(delay);
    await assert.rejects(execute(), /Invalid purchase/);
    assert.equal(await treasury.read.processed([id]), false);
  });
});
