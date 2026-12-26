import assert from "node:assert/strict";
import {describe, it} from "node:test";
import hre from "hardhat";
import {encodeErrorResult, getAddress, parseEther} from "viem";

const {viem, networkHelpers} = await hre.network.connect();
const allocation = parseEther("25");
const amounts = [allocation, allocation, allocation, allocation, allocation, allocation] as const;
const total = allocation * BigInt(amounts.length);
const week = 7n * 24n * 60n * 60n;

async function fixture() {
  const [owner, buyer, other] = await viem.getWalletClients();
  const client = await viem.getPublicClient({cacheTime: 0});
  const token = await viem.deployContract("SugarCoinV2", ["SugarCoin", "SUGAR", owner.account.address, parseEther("1000")]);
  const start = (await client.getBlock()).timestamp + 300n;
  const times = [start, start + week, start + 2n * week, start + 3n * week, start + 4n * week, start + 5n * week] as const;
  const vault = await viem.deployContract("WeeklyPresaleVestingRehearsal", [token.address, owner.account.address, times]);
  const receiptAddress = await vault.read.receiptToken();
  const buyerVault = await viem.getContractAt("WeeklyPresaleVestingRehearsal", vault.address, {client: {wallet: buyer}});
  const receipt = await viem.getContractAt("SugarPresaleReceipt", receiptAddress, {client: {wallet: buyer}});
  await token.write.setTransferAgent([vault.address, true]);
  return {owner, buyer, other, token, times, vault, buyerVault, receipt};
}

async function fundedFixture() {
  const f = await fixture();
  await f.token.write.transfer([f.vault.address, total]);
  await f.vault.write.register([f.buyer.account.address, amounts]);
  return f;
}

describe("Weekly presale vesting rehearsal", () => {
  it("reports all six cliffs and releases each allocation at its exact timestamp", async () => {
    const {buyer, buyerVault, times, vault} = await networkHelpers.loadFixture(fundedFixture);
    const account = buyer.account.address;
    for (const [index, time] of times.entries()) {
      const round = index + 1;
      assert.equal(await vault.read.releaseTimes([BigInt(index)]), time);
      assert.deepEqual(await vault.read.roundSchedules([round]), [time, time, time, true]);
      assert.equal(await vault.read.roundAllocations([round, account]), allocation);
      await networkHelpers.time.increaseTo(time - 1n);
      assert.equal(await vault.read.claimableForRound([round, account]), 0n);
      assert.equal(await vault.read.claimableAmount([account]), BigInt(index) * allocation);
      await assert.rejects(buyerVault.simulate.claimRound([round], {account}), /Nothing to claim/);
      await networkHelpers.time.increaseTo(time);
      assert.equal(await vault.read.claimableForRound([round, account]), allocation);
      assert.equal(await vault.read.claimableAmount([account]), BigInt(round) * allocation);
    }
    await assert.rejects(vault.read.roundSchedules([0]), /Invalid round/);
    await assert.rejects(vault.read.roundSchedules([7]), /Invalid round/);
  });

  it("requires a funded one-time owner registration and issues non-transferable receipts", async () => {
    const {owner, buyer, other, token, times, vault, buyerVault, receipt} = await networkHelpers.loadFixture(fixture);
    const account = buyer.account.address;
    const otherAccount = other.account.address;
    await assert.rejects(viem.deployContract("WeeklyPresaleVestingRehearsal",
      [token.address, owner.account.address, [times[0], times[0], times[2], times[3], times[4], times[5]]]), /Invalid schedule/);
    const unauthorized = encodeErrorResult({abi: vault.abi, errorName: "OwnableUnauthorizedAccount", args: [account]});
    await assert.rejects(buyerVault.simulate.register([account, amounts], {account}),
      new RegExp(`OwnableUnauthorizedAccount|${unauthorized}`));
    await assert.rejects(vault.simulate.register([account, [0n, 0n, 0n, 0n, 0n, 0n]]), /Empty allocation/);
    await assert.rejects(vault.simulate.register([account, amounts]), /Allocation not funded/);
    await token.write.transfer([vault.address, total]);
    await vault.write.register([account, amounts]);
    await assert.rejects(vault.simulate.register([account, amounts]), /Invalid or registered beneficiary/);
    await assert.rejects(vault.simulate.register([otherAccount, amounts]), /Allocation not funded/);
    assert.equal(await vault.read.roundAllocations([1, otherAccount]), 0n);
    assert.equal(await vault.read.vestingToken(), getAddress(token.address));
    assert.equal(await receipt.read.issuer(), getAddress(vault.address));
    assert.equal(await vault.read.outstanding(), total);
    assert.equal(await receipt.read.balanceOf([account]), total);
    await assert.rejects(receipt.simulate.transfer([otherAccount, allocation], {account}), /Receipt is not transferable/);
  });

  it("burns receipts and reduces escrow obligations on single-phase and aggregate claims", async () => {
    const {buyer, token, times, vault, buyerVault, receipt} = await networkHelpers.loadFixture(fundedFixture);
    const account = buyer.account.address;
    await networkHelpers.time.increaseTo(times[0]);
    await buyerVault.write.claimRound([1]);
    assert.equal(await vault.read.roundClaimed([1, account]), allocation);
    await assert.rejects(buyerVault.simulate.claim({account}), /Nothing to claim/);
    assert.equal(await token.read.balanceOf([account]), allocation);
    assert.equal(await receipt.read.balanceOf([account]), total - allocation);
    assert.equal(await vault.read.outstanding(), total - allocation);

    await networkHelpers.time.increaseTo(times[2]);
    await buyerVault.write.claim();
    assert.equal(await vault.read.roundClaimed([2, account]), allocation);
    assert.equal(await vault.read.roundClaimed([3, account]), allocation);
    assert.equal(await vault.read.roundClaimed([4, account]), 0n);
    assert.equal(await token.read.balanceOf([account]), allocation * 3n);
    assert.equal(await receipt.read.balanceOf([account]), allocation * 3n);
    assert.equal(await vault.read.outstanding(), allocation * 3n);

    await networkHelpers.time.increaseTo(times[5]);
    await buyerVault.write.claim();
    assert.equal(await vault.read.roundClaimed([6, account]), allocation);
    assert.equal(await vault.read.claimableAmount([account]), 0n);
    assert.equal(await token.read.balanceOf([account]), total);
    assert.equal(await token.read.balanceOf([vault.address]), 0n);
    assert.equal(await receipt.read.totalSupply(), 0n);
    assert.equal(await vault.read.outstanding(), 0n);
    await assert.rejects(buyerVault.simulate.claimRound([6], {account}), /Nothing to claim/);
  });
});
