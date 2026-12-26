import {describe, it} from "node:test";
import {expect} from "chai";
import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import hre from "hardhat";
import {
  concatHex,
  encodeAbiParameters,
  getAddress,
  keccak256,
  parseEther,
  type Address,
  type Hex,
} from "viem";

chai.use(chaiAsPromised);

const {viem, networkHelpers} = await hre.network.connect();

type AllocationInput = {
  account: Address;
  amount: bigint;
};

function leafHash(account: Address, amount: bigint): Hex {
  const inner = keccak256(
    encodeAbiParameters(
      [
        {type: "address"},
        {type: "uint256"},
      ],
      [getAddress(account), amount],
    ),
  );

  return keccak256(inner);
}

function hashPair(left: Hex, right: Hex): Hex {
  const [first, second] =
    left.toLowerCase() <= right.toLowerCase() ? [left, right] : [right, left];

  return keccak256(concatHex([first, second]));
}

function buildMerkleTree(allocations: AllocationInput[]) {
  const leaves = allocations.map(({account, amount}) => leafHash(account, amount));
  const layers: Hex[][] = [leaves];

  while (layers[layers.length - 1].length > 1) {
    const currentLayer = layers[layers.length - 1];
    const nextLayer: Hex[] = [];

    for (let i = 0; i < currentLayer.length; i += 2) {
      if (i + 1 >= currentLayer.length) {
        nextLayer.push(currentLayer[i]);
      } else {
        nextLayer.push(hashPair(currentLayer[i], currentLayer[i + 1]));
      }
    }

    layers.push(nextLayer);
  }

  function getProof(index: number): Hex[] {
    const proof: Hex[] = [];
    let currentIndex = index;

    for (const layer of layers.slice(0, -1)) {
      const siblingIndex = currentIndex % 2 === 0 ? currentIndex + 1 : currentIndex - 1;
      if (siblingIndex < layer.length) {
        proof.push(layer[siblingIndex]);
      }

      currentIndex = Math.floor(currentIndex / 2);
    }

    return proof;
  }

  return {
    root: layers[layers.length - 1][0],
    getProof,
  };
}

async function latestTimestamp(): Promise<bigint> {
  const publicClient = await viem.getPublicClient();
  const block = await publicClient.getBlock();
  return block.timestamp;
}

describe("SugarVesting", function () {
  async function deploySugarVestingFixture() {
    const [owner, beneficiary, secondBeneficiary, outsider, rootManager] =
      await viem.getWalletClients();

    const token = await viem.deployContract("MockERC20", [
      "SugarCoin",
      "SUGAR",
      18,
    ]);

    const beneficiaryAllocation = parseEther("1000");
    const secondAllocation = parseEther("500");
    const totalVestingAllocation = beneficiaryAllocation + secondAllocation;
    const allocations = [
      {account: beneficiary.account.address, amount: beneficiaryAllocation},
      {account: secondBeneficiary.account.address, amount: secondAllocation},
    ];
    const tree = buildMerkleTree(allocations);

    const now = await latestTimestamp();
    const tgeTimestamp = now + 10_000n;
    const cliffDuration = 30n * 24n * 60n * 60n;
    const vestingDuration = 365n * 24n * 60n * 60n;
    const tgeUnlockBps = 1_000n;

    const vesting = await viem.deployContract("SugarVesting", [
      token.address,
      owner.account.address,
      tree.root,
      totalVestingAllocation,
      tgeTimestamp,
      cliffDuration,
      vestingDuration,
      tgeUnlockBps,
    ]);

    await token.write.mint([vesting.address, totalVestingAllocation + parseEther("100")]);

    return {
      token,
      vesting,
      owner,
      beneficiary,
      secondBeneficiary,
      outsider,
      rootManager,
      beneficiaryAllocation,
      secondAllocation,
      totalVestingAllocation,
      tree,
      tgeTimestamp,
      cliffDuration,
      vestingDuration,
      tgeUnlockBps,
    };
  }

  describe("Deployment", function () {
    it("reverts for invalid constructor parameters", async function () {
      const [owner, beneficiary] = await viem.getWalletClients();
      const token = await viem.deployContract("MockERC20", [
        "SugarCoin",
        "SUGAR",
        18,
      ]);
      const root = buildMerkleTree([
        {account: beneficiary.account.address, amount: parseEther("1")},
      ]).root;
      const now = await latestTimestamp();

      await expect(
        viem.deployContract("SugarVesting", [
          "0x0000000000000000000000000000000000000000",
          owner.account.address,
          root,
          parseEther("1"),
          now,
          0n,
          1n,
          0n,
        ]),
      ).to.be.rejected;

      await expect(
        viem.deployContract("SugarVesting", [
          token.address,
          "0x0000000000000000000000000000000000000000",
          root,
          parseEther("1"),
          now,
          0n,
          1n,
          0n,
        ]),
      ).to.be.rejected;

      await expect(
        viem.deployContract("SugarVesting", [
          token.address,
          owner.account.address,
          root,
          parseEther("1"),
          now,
          0n,
          0n,
          0n,
        ]),
      ).to.be.rejected;

      await expect(
        viem.deployContract("SugarVesting", [
          token.address,
          owner.account.address,
          root,
          parseEther("1"),
          now,
          0n,
          1n,
          10_001n,
        ]),
      ).to.be.rejected;
    });
  });

  describe("Claiming", function () {
    it("reverts before TGE", async function () {
      const {vesting, beneficiary, beneficiaryAllocation, tree} =
        await networkHelpers.loadFixture(deploySugarVestingFixture);
      const vestingAsBeneficiary = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: beneficiary},
      });

      await expect(
        vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]),
      ).to.be.rejected;
    });

    it("allows TGE claim during cliff", async function () {
      const {
        token,
        vesting,
        beneficiary,
        beneficiaryAllocation,
        tree,
        tgeTimestamp,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);
      const vestingAsBeneficiary = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: beneficiary},
      });

      await networkHelpers.time.increaseTo(tgeTimestamp - 1n);
      await vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]);

      expect(await token.read.balanceOf([beneficiary.account.address])).to.equal(
        parseEther("100"),
      );
      expect(await vesting.read.claimedAmounts([beneficiary.account.address])).to.equal(
        parseEther("100"),
      );
    });

    it("linearly releases remaining tokens after cliff", async function () {
      const {
        token,
        vesting,
        beneficiary,
        beneficiaryAllocation,
        tree,
        tgeTimestamp,
        cliffDuration,
        vestingDuration,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);
      const vestingAsBeneficiary = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: beneficiary},
      });
      const halfVestingTime = tgeTimestamp + cliffDuration + vestingDuration / 2n;

      await networkHelpers.time.increaseTo(halfVestingTime - 1n);
      await vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]);

      expect(await token.read.balanceOf([beneficiary.account.address])).to.equal(
        parseEther("550"),
      );
    });

    it("allows incremental claims and rejects duplicate empty claims", async function () {
      const {
        token,
        vesting,
        beneficiary,
        beneficiaryAllocation,
        tree,
        tgeTimestamp,
        cliffDuration,
        vestingDuration,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);
      const vestingAsBeneficiary = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: beneficiary},
      });

      await networkHelpers.time.increaseTo(tgeTimestamp - 1n);
      await vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]);
      await expect(
        vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]),
      ).to.be.rejected;

      await networkHelpers.time.increaseTo(tgeTimestamp + cliffDuration + vestingDuration - 1n);
      await vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]);

      expect(await token.read.balanceOf([beneficiary.account.address])).to.equal(
        beneficiaryAllocation,
      );
      expect(await vesting.read.totalClaimed()).to.equal(beneficiaryAllocation);
    });

    it("rejects invalid proof, wrong allocation, and non-whitelisted users", async function () {
      const {
        vesting,
        beneficiary,
        outsider,
        beneficiaryAllocation,
        tree,
        tgeTimestamp,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);
      const vestingAsBeneficiary = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: beneficiary},
      });
      const vestingAsOutsider = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: outsider},
      });

      await networkHelpers.time.increaseTo(tgeTimestamp - 1n);

      await expect(
        vestingAsBeneficiary.write.claim([parseEther("999"), tree.getProof(0)]),
      ).to.be.rejected;
      await expect(
        vestingAsBeneficiary.write.claim([beneficiaryAllocation, []]),
      ).to.be.rejected;
      await expect(
        vestingAsOutsider.write.claim([beneficiaryAllocation, tree.getProof(0)]),
      ).to.be.rejected;
    });

    it("releases full allocation after vesting end", async function () {
      const {
        token,
        vesting,
        secondBeneficiary,
        secondAllocation,
        tree,
        tgeTimestamp,
        cliffDuration,
        vestingDuration,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);
      const vestingAsSecondBeneficiary = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: secondBeneficiary},
      });

      await networkHelpers.time.increaseTo(tgeTimestamp + cliffDuration + vestingDuration - 1n);
      await vestingAsSecondBeneficiary.write.claim([secondAllocation, tree.getProof(1)]);

      expect(await token.read.balanceOf([secondBeneficiary.account.address])).to.equal(
        secondAllocation,
      );
    });
  });

  describe("Admin controls", function () {
    it("pauses and unpauses claim", async function () {
      const {
        vesting,
        beneficiary,
        beneficiaryAllocation,
        tree,
        tgeTimestamp,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);
      const vestingAsBeneficiary = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: beneficiary},
      });

      await networkHelpers.time.increaseTo(tgeTimestamp - 1n);
      await vesting.write.pause();
      await expect(
        vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]),
      ).to.be.rejected;

      await vesting.write.unpause();
      await vestingAsBeneficiary.write.claim([beneficiaryAllocation, tree.getProof(0)]);
      expect(await vesting.read.claimedAmounts([beneficiary.account.address])).to.equal(
        parseEther("100"),
      );
    });

    it("restricts merkle root updates and supports a new root", async function () {
      const {
        token,
        vesting,
        owner,
        outsider,
        rootManager,
        tgeTimestamp,
        cliffDuration,
        vestingDuration,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);
      const newAllocation = parseEther("200");
      const newTree = buildMerkleTree([
        {account: rootManager.account.address, amount: newAllocation},
      ]);
      const vestingAsOutsider = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: outsider},
      });
      const vestingAsRootManager = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: rootManager},
      });

      await expect(vestingAsOutsider.write.setMerkleRoot([newTree.root])).to.be.rejected;

      const rootManagerRole = await vesting.read.ROOT_MANAGER_ROLE();
      await vesting.write.grantRole([rootManagerRole, rootManager.account.address]);
      await vestingAsRootManager.write.setMerkleRoot([newTree.root]);
      await vesting.write.setTotalVestingAllocation([newAllocation]);

      await networkHelpers.time.increaseTo(tgeTimestamp + cliffDuration + vestingDuration - 1n);
      await vestingAsRootManager.write.claim([newAllocation, newTree.getProof(0)]);

      expect(await token.read.balanceOf([rootManager.account.address])).to.equal(
        newAllocation,
      );
      expect(await vesting.read.merkleRoot()).to.equal(newTree.root);
      expect(await vesting.read.hasRole([rootManagerRole, owner.account.address])).to.equal(
        true,
      );
    });

    it("withdraws only excess balance", async function () {
      const {
        token,
        vesting,
        owner,
        outsider,
        totalVestingAllocation,
      } = await networkHelpers.loadFixture(deploySugarVestingFixture);

      expect(await vesting.read.excessBalance()).to.equal(parseEther("100"));

      await expect(
        vesting.write.withdrawExcess([outsider.account.address, parseEther("101")]),
      ).to.be.rejected;

      await vesting.write.withdrawExcess([outsider.account.address, parseEther("100")]);

      expect(await token.read.balanceOf([outsider.account.address])).to.equal(
        parseEther("100"),
      );
      expect(await token.read.balanceOf([vesting.address])).to.equal(totalVestingAllocation);
      expect(await vesting.read.excessBalance()).to.equal(0n);

      const vestingAsOutsider = await viem.getContractAt("SugarVesting", vesting.address, {
        client: {wallet: outsider},
      });
      await expect(
        vestingAsOutsider.write.withdrawExcess([owner.account.address, 1n]),
      ).to.be.rejected;
    });
  });
});
