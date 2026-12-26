import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  concatHex,
  encodeAbiParameters,
  getAddress,
  isAddress,
  keccak256,
  parseUnits,
} from "viem";

const inputPath = resolve(
  process.argv[2] ?? "config/vesting-allocations.json",
);
const outputPath = resolve(
  process.argv[3] ?? "config/generated/vesting-merkle.json",
);
const PLACEHOLDER_ACCOUNTS = new Set([
  "0x1111111111111111111111111111111111111111",
  "0x2222222222222222222222222222222222222222",
]);

function leafHash(account, amount) {
  const inner = keccak256(
    encodeAbiParameters(
      [{ type: "address" }, { type: "uint256" }],
      [account, amount],
    ),
  );

  return keccak256(inner);
}

function hashPair(left, right) {
  const [first, second] =
    left.toLowerCase() <= right.toLowerCase()
      ? [left, right]
      : [right, left];

  return keccak256(concatHex([first, second]));
}

function buildTree(leaves) {
  const layers = [leaves];

  while (layers.at(-1).length > 1) {
    const current = layers.at(-1);
    const next = [];

    for (let index = 0; index < current.length; index += 2) {
      if (index + 1 === current.length) {
        next.push(current[index]);
      } else {
        next.push(hashPair(current[index], current[index + 1]));
      }
    }

    layers.push(next);
  }

  function getProof(leafIndex) {
    const proof = [];
    let index = leafIndex;

    for (const layer of layers.slice(0, -1)) {
      const siblingIndex = index % 2 === 0 ? index + 1 : index - 1;
      if (siblingIndex < layer.length) {
        proof.push(layer[siblingIndex]);
      }

      index = Math.floor(index / 2);
    }

    return proof;
  }

  return {
    root: layers.at(-1)[0],
    getProof,
  };
}

function verifyProof(leaf, proof, root) {
  return proof.reduce((hash, sibling) => hashPair(hash, sibling), leaf) === root;
}

const input = JSON.parse(readFileSync(inputPath, "utf8"));
const decimals = input.decimals ?? 18;

if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
  throw new Error("decimals must be an integer between 0 and 255");
}

if (!Array.isArray(input.allocations) || input.allocations.length === 0) {
  throw new Error("allocations must contain at least one beneficiary");
}

const seenAccounts = new Set();
const allocations = input.allocations.map((entry, index) => {
  if (!isAddress(entry.account, { strict: true })) {
    throw new Error(`allocations[${index}].account is not a valid EVM address`);
  }

  if (typeof entry.amountTokens !== "string") {
    throw new Error(`allocations[${index}].amountTokens must be a string`);
  }

  const account = getAddress(entry.account);
  const accountKey = account.toLowerCase();
  if (PLACEHOLDER_ACCOUNTS.has(accountKey)) {
    throw new Error(
      `Replace the example beneficiary address before generating: ${account}`,
    );
  }

  if (seenAccounts.has(accountKey)) {
    throw new Error(`Duplicate beneficiary address: ${account}`);
  }
  seenAccounts.add(accountKey);

  const amount = parseUnits(entry.amountTokens, decimals);
  if (amount <= 0n) {
    throw new Error(`Allocation for ${account} must be greater than zero`);
  }

  return {
    account,
    amount,
    amountTokens: entry.amountTokens,
  };
});

const leaves = allocations.map(({ account, amount }) =>
  leafHash(account, amount),
);
const tree = buildTree(leaves);
const totalVestingAllocation = allocations.reduce(
  (total, allocation) => total + allocation.amount,
  0n,
);

const output = {
  merkleRoot: tree.root,
  decimals,
  totalVestingAllocation: totalVestingAllocation.toString(),
  claims: Object.fromEntries(
    allocations.map((allocation, index) => [
      allocation.account,
      {
        amountTokens: allocation.amountTokens,
        totalAllocated: allocation.amount.toString(),
        leaf: leaves[index],
        proof: tree.getProof(index),
      },
    ]),
  ),
};

for (const claim of Object.values(output.claims)) {
  if (!verifyProof(claim.leaf, claim.proof, output.merkleRoot)) {
    throw new Error(`Generated invalid proof for leaf ${claim.leaf}`);
  }
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(output, null, 2)}\n`, "utf8");

console.log(`Merkle root: ${output.merkleRoot}`);
console.log(`Total allocation: ${output.totalVestingAllocation}`);
console.log(`Claims file: ${outputPath}`);
