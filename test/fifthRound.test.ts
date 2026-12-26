import {describe, it} from "node:test";
import assert from "node:assert/strict";
import hre from "hardhat";
import {getAddress, parseEther, parseUnits, zeroAddress, maxUint256} from "viem";
import FifthRoundModule from "../ignition/modules/FifthRound.js";
import {PRESALE_ROUNDS} from "../config/presale.js";
// @ts-expect-error Shared CLI helper is a JavaScript module.
import {buildFifthRoundParameters} from "../scripts/prepareSugarV2Parameters.mjs";

const {viem, ignition, networkHelpers} = await hre.network.connect();
async function fixture() {
  const [deployer, admin, buyer] = await viem.getWalletClients();
  const pc = await viem.getPublicClient();
  const usdt = await viem.deployContract("MockERC20", ["USDT", "USDT", 6]);
  const usdc = await viem.deployContract("MockERC20", ["USDC", "USDC", 6]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const now = (await pc.getBlock()).timestamp;
  const rounds = PRESALE_ROUNDS.map(({price}, i) => ({price, startTime: now + BigInt(i + 1) * 100n, endTime: now + BigInt(i + 2) * 100n}));
  const cap = parseEther("75000000"), tge = rounds[4].endTime;
  const result = await ignition.deploy(FifthRoundModule, {parameters: {FifthRoundModule: {
    admin: admin.account.address, fifthRoundCap: cap, usdt: usdt.address, usdc: usdc.address,
    priceFeed: feed.address, rounds,
  }}}) as {token: {address: `0x${string}`}; presale: {address: `0x${string}`}};
  const token = await viem.getContractAt("SugarCoinV2", result.token.address, {client: {wallet: admin}});
  const presale = await viem.getContractAt("PresaleV2", result.presale.address, {client: {wallet: admin}});
  const saleBuyer = await viem.getContractAt("PresaleV2", presale.address, {client: {wallet: buyer}});
  return {deployer, admin, buyer, usdt, usdc, feed, token, presale, saleBuyer, cap, tge, rounds};
}
async function receiver(f: Awaited<ReturnType<typeof fixture>>, token = f.token.address, tge = f.tge) {
  // Existing escrow is only an integration fixture; this module deploys no vesting or migration contract.
  return viem.deployContract("PresaleVesting", [token, f.deployer.account.address, tge, tge + 100n, tge + 1000n]);
}
describe("Independent fifth-round deployment", () => {
  it("prepares mainnet parameters without an old token, old administrator, historical buyer list or escrow address", () => {
    const result = buildFifthRoundParameters({fifthRoundTokens: "75000000", fifthStartNewYork: "2026-06-21",
      fifthEndNewYork: "2027-02-28", admin: zeroAddress, usdt: zeroAddress, usdc: zeroAddress, priceFeed: zeroAddress});
    const p = result.parameters.FifthRoundModule;
    assert.equal(p.fifthRoundCap, `${parseEther("75000000")}n`);
    assert.equal(p.vestingAddress, zeroAddress);
    assert.equal("legacySnapshot" in p, false);
    assert.equal(result.summary.totalSupplyTokens, "275000000");
  });
  it("deploys only the new token and funded fifth-round sale, leaving the 200m reserve with the chosen admin", async () => {
    const f = await networkHelpers.loadFixture(fixture);
    assert.equal(await f.token.read.totalSupply(), parseEther("275000000"));
    assert.equal(await f.token.read.balanceOf([f.admin.account.address]), parseEther("200000000"));
    assert.equal(await f.token.read.balanceOf([f.deployer.account.address]), 0n);
    assert.equal(await f.token.read.balanceOf([f.presale.address]), f.cap);
    assert.equal(await f.token.read.owner(), getAddress(f.admin.account.address));
    assert.equal(await f.presale.read.owner(), getAddress(f.admin.account.address));
    assert.equal(await f.presale.read.vesting(), zeroAddress);
    assert.equal(await f.presale.read.legacyTokensSold(), 0n);
    assert.equal(await f.presale.read.isRoundOpen(), false);
    await assert.rejects(f.presale.write.startRound([5, parseEther("0.75")]), /Bind vesting first/);
    await assert.rejects(f.presale.write.startRound([4, parseEther("0.72")]), /Historical round/);
  });
  it("permits one owner-controlled escrow binding, verifies its asset and TGE, and requires the reciprocal binding to open", async () => {
    const f = await networkHelpers.loadFixture(fixture), escrow = await receiver(f);
    await assert.rejects(f.saleBuyer.write.setVesting([escrow.address]), /OwnableUnauthorizedAccount/);
    await assert.rejects(f.presale.write.setVesting([zeroAddress]), /Invalid vesting/);
    const wrong = await receiver(f, f.usdc.address);
    await assert.rejects(f.presale.write.setVesting([wrong.address]), /Vesting token mismatch/);
    const wrongTge = await receiver(f, f.token.address, f.tge + 1n);
    await assert.rejects(f.presale.write.setVesting([wrongTge.address]), /TGE must follow sale/);
    await f.presale.write.setVesting([escrow.address]);
    await assert.rejects(f.presale.write.setVesting([escrow.address]), /Vesting already bound/);
    await assert.rejects(f.presale.write.startRound([5, parseEther("0.75")]), /Bind vesting first/);
    await escrow.write.setPresale([f.presale.address]);
    await f.presale.write.startRound([5, parseEther("0.75")]);
  });
  it("accepts ETH/USDT/USDC after binding, sends tokens to escrow and stops at the configured cutoff", async () => {
    const f = await networkHelpers.loadFixture(fixture), escrow = await receiver(f);
    await f.presale.write.setVesting([escrow.address]); await escrow.write.setPresale([f.presale.address]);
    await f.presale.write.startRound([5, parseEther("0.75")]);
    for (const token of [f.usdt, f.usdc]) {
      await token.write.mint([f.buyer.account.address, parseUnits("75", 6)]);
      const payer = await viem.getContractAt("MockERC20", token.address, {client: {wallet: f.buyer}});
      await payer.write.approve([f.presale.address, maxUint256]);
    }
    await assert.rejects(f.saleBuyer.write.buyWithETH({value: parseEther("0.075")}), /Round not open/);
    await networkHelpers.time.increaseTo(f.rounds[4].startTime);
    await f.saleBuyer.write.buyWithETH({value: parseEther("0.075")}); // 300 tokens at $3,000/ETH.
    await f.saleBuyer.write.buyWithUSDT([parseUnits("75", 6)]);
    await f.saleBuyer.write.buyWithUSDC([parseUnits("75", 6)]);
    assert.equal(await f.presale.read.purchasedTokens([f.buyer.account.address]), parseEther("500"));
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 0n);
    assert.equal(await f.token.read.balanceOf([escrow.address]), parseEther("500"));
    assert.equal(await escrow.read.allocations([f.buyer.account.address]), parseEther("500"));
    await networkHelpers.time.increaseTo(f.tge);
    await assert.rejects(f.saleBuyer.write.buyWithUSDC([1n]), /Round not open/);
  });
});
