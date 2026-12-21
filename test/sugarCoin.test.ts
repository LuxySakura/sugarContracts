import {describe, it} from "node:test";
import {expect} from "chai";
import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import hre from "hardhat";
import {parseEther} from "viem";

chai.use(chaiAsPromised);

const {viem, networkHelpers} = await hre.network.connect();

describe("SugarCoin", async function () {
  async function deploySugarCoinFixture() {
    const [owner, regularUser, regularUser2] = await viem.getWalletClients();

    const sugarCoin = await viem.deployContract("SugarCoin", [
      owner.account.address,
      "SugarCoin",
      "SUGAR",
      2_000_000_000n,
    ]);

    const initialSupply = parseEther("2000000000");
    const DEFAULT_ADMIN_ROLE = await sugarCoin.read.DEFAULT_ADMIN_ROLE();
    const PAUSER_ROLE = await sugarCoin.read.PAUSER_ROLE();

    return {
      sugarCoin,
      owner,
      regularUser,
      regularUser2,
      initialSupply,
      DEFAULT_ADMIN_ROLE,
      PAUSER_ROLE,
    };
  }

  describe("Deployment", function () {
    it("mints the initial supply to the default admin", async function () {
      const {sugarCoin, owner, initialSupply} =
        await networkHelpers.loadFixture(deploySugarCoinFixture);

      expect(await sugarCoin.read.balanceOf([owner.account.address])).to.equal(
        initialSupply,
      );
      expect(await sugarCoin.read.totalSupply()).to.equal(initialSupply);
    });

    it("grants admin and pause roles to the default admin", async function () {
      const {sugarCoin, owner, DEFAULT_ADMIN_ROLE, PAUSER_ROLE} =
        await networkHelpers.loadFixture(deploySugarCoinFixture);

      expect(
        await sugarCoin.read.hasRole([DEFAULT_ADMIN_ROLE, owner.account.address]),
      ).to.equal(true);
      expect(await sugarCoin.read.hasRole([PAUSER_ROLE, owner.account.address])).to.equal(
        true,
      );
    });
  });

  describe("Transfers", function () {
    it("allows free transfers immediately after deployment", async function () {
      const {sugarCoin, owner, regularUser, regularUser2} =
        await networkHelpers.loadFixture(deploySugarCoinFixture);

      await sugarCoin.write.transfer([regularUser.account.address, parseEther("50")]);

      const sugarCoinAsRegularUser = await viem.getContractAt(
        "SugarCoin",
        sugarCoin.address,
        {client: {wallet: regularUser}},
      );

      await sugarCoinAsRegularUser.write.transfer([
        regularUser2.account.address,
        parseEther("10"),
      ]);

      expect(await sugarCoin.read.balanceOf([regularUser2.account.address])).to.equal(
        parseEther("10"),
      );
    });

    it("blocks transfers while paused and allows them again after unpause", async function () {
      const {sugarCoin, owner, regularUser} =
        await networkHelpers.loadFixture(deploySugarCoinFixture);

      await sugarCoin.write.transfer([regularUser.account.address, parseEther("50")]);

      const sugarCoinAsRegularUser = await viem.getContractAt(
        "SugarCoin",
        sugarCoin.address,
        {client: {wallet: regularUser}},
      );

      await sugarCoin.write.pause();
      await expect(
        sugarCoinAsRegularUser.write.transfer([owner.account.address, parseEther("10")]),
      ).to.be.rejected;

      await sugarCoin.write.unpause();
      await sugarCoinAsRegularUser.write.transfer([
        owner.account.address,
        parseEther("10"),
      ]);

      expect(await sugarCoin.read.balanceOf([regularUser.account.address])).to.equal(
        parseEther("40"),
      );
    });
  });
});
