import {
  concatHex, encodeAbiParameters, getAddress, isAddress, isHash, keccak256, maxUint256,
  parseAbiParameters, stringToHex, zeroAddress, zeroHash, type Address, type Hex,
} from "viem";

// Bind the actual token address for each network. Use a mock on local chains.
export const DEFAULT_DIVIDEND_ASSET = {symbol: "USDC", decimals: 6} as const;

// UTC epoch seconds, full-precision cumulative points, USD token atomic units.
export type QuarterlyInput = {
  chainId: bigint; distributor: Address; asset: Address; decimals: number;
  tge: bigint; opening: bigint; starts: bigint; ends: bigint;
  evidence: Hex; fundedCash: bigint;
};
export type WalletPoints = {beneficiary: Address; basePoints: bigint; rewardPoints: bigint};
export type QuarterlyMaterial = {
  settlement: Pick<QuarterlyInput, "starts" | "ends" | "evidence" | "fundedCash"> & {
    pointsRoot: Hex; basePoints: bigint; rewardPoints: bigint; baseAllocated: bigint; rewardAllocated: bigint;
  };
  entries: (WalletPoints & {base: bigint; reward: bigint; proof: Hex[]})[];
};

const day = 86400n;
const webPeriod = 240n;
type Cadence = "quarter" | "web";
const rule = keccak256(stringToHex("SWEET_RWA_QUARTERLY_V1"));
const leafFields = parseAbiParameters("uint256,address,address,bytes32,uint64,address,uint256,uint256");

function uint(value: bigint, name: string, max = maxUint256) {
  if (typeof value !== "bigint" || value < 0n || value > max) throw new Error("Invalid unsigned integer " + name);
}

function address(value: Address) {
  if (!isAddress(value) || value === zeroAddress) throw new Error("Invalid address");
  return getAddress(value);
}

function checkTerms(input: QuarterlyInput, cadence: Cadence) {
  uint(input.chainId, "chainId");
  if (!input.chainId || address(input.asset) === address(input.distributor)) throw new Error("Invalid payment domain");
  if (!Number.isInteger(input.decimals) || input.decimals < 2 || input.decimals > 18) throw new Error("Invalid USD decimals");
  if (!isHash(input.evidence) || input.evidence === zeroHash) throw new Error("Missing cash evidence");
  uint(input.fundedCash, "fundedCash");
  for (const key of ["tge", "opening", "starts", "ends"] as const) uint(input[key], key, (1n << 64n) - 1n);
  const {tge, opening, starts, ends} = input;
  if (cadence === "web") {
    if (input.chainId !== 84532n && input.chainId !== 31337n) throw new Error("Web rehearsal network only");
    if (!tge || opening < tge || starts < opening || (starts - opening) % webPeriod !== 0n ||
        ends !== starts + webPeriod) throw new Error("Invalid web rehearsal period");
    return;
  }
  const first = (opening + day - 1n) / day * day;
  if (!tge || opening < tge || starts < first || starts % day !== 0n) throw new Error("Invalid TGE or UTC start");
  const date = new Date(Number(starts) * 1000);
  const month = date.getUTCMonth();
  const endMs = Date.UTC(date.getUTCFullYear(), month - month % 3 + 3, 1);
  if (!Number.isFinite(endMs) || BigInt(endMs / 1000) !== ends ||
      (starts !== first && (month % 3 !== 0 || date.getUTCDate() !== 1))) throw new Error("Invalid quarter");
}

function leaf(input: QuarterlyInput, row: WalletPoints) {
  return keccak256(keccak256(encodeAbiParameters(leafFields, [input.chainId, input.distributor, input.asset,
    rule, input.starts, row.beneficiary, row.basePoints, row.rewardPoints])));
}

function pair(a: Hex, b: Hex) {
  return keccak256(concatHex(a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a]));
}

// Canonical wallet order. As in the existing vesting generator, the last
// unpaired hash advances unchanged. An empty tree has no payable leaves.
function prepare(input: QuarterlyInput, rows: readonly WalletPoints[], cadence: Cadence = "quarter") {
  checkTerms(input, cadence);
  let basePoints = 0n, rewardPoints = 0n;
  const seen = new Set<Address>();
  const distributor = getAddress(input.distributor), asset = getAddress(input.asset);
  const ordered = rows.map(row => {
    const beneficiary = address(row.beneficiary);
    if (beneficiary === distributor || beneficiary === asset) throw new Error("System beneficiary");
    if (seen.has(beneficiary)) throw new Error("Duplicate beneficiary " + beneficiary);
    seen.add(beneficiary);
    uint(row.basePoints, "basePoints");
    uint(row.rewardPoints, "rewardPoints");
    if (row.rewardPoints > row.basePoints) throw new Error("Reward points exceed base points");
    basePoints += row.basePoints;
    rewardPoints += row.rewardPoints;
    return {beneficiary, basePoints: row.basePoints, rewardPoints: row.rewardPoints};
  });
  uint(basePoints, "total basePoints");
  // The distributor uses a zero root when both pools have no points.
  if (!basePoints) ordered.length = 0;
  ordered.sort((a, b) => a.beneficiary.toLowerCase() < b.beneficiary.toLowerCase() ? -1 : 1);
  const layers = [ordered.map(row => leaf(input, row))];
  while (layers.at(-1)!.length > 1) {
    const previous = layers.at(-1)!, next: Hex[] = [];
    for (let i = 0; i < previous.length; i += 2) {
      next.push(i + 1 < previous.length ? pair(previous[i], previous[i + 1]) : previous[i]);
    }
    layers.push(next);
  }
  const {starts, ends, evidence, fundedCash} = input;
  const baseBudget = fundedCash * 3n / 10n;
  return {
    ordered, layers, cent: 10n ** BigInt(input.decimals - 2), baseBudget, rewardBudget: fundedCash - baseBudget,
    terms: {starts, ends, evidence, fundedCash, basePoints, rewardPoints,
      pointsRoot: layers.at(-1)![0] ?? zeroHash},
  };
}

export function buildQuarterlySettlement(input: QuarterlyInput, rows: readonly WalletPoints[]): QuarterlyMaterial {
  return allocate(prepare(input, rows));
}

/** WebDistributor only. The opening anchors each four-minute period. */
export function buildWebRehearsalSettlement(input: QuarterlyInput, rows: readonly WalletPoints[]): QuarterlyMaterial {
  return allocate(prepare(input, rows, "web"));
}

function allocate({ordered, layers, cent, baseBudget, rewardBudget, terms}: ReturnType<typeof prepare>): QuarterlyMaterial {
  const share = (budget: bigint, points: bigint, total: bigint) =>
    total ? budget * points / total / cent * cent : 0n;
  let baseAllocated = 0n, rewardAllocated = 0n;
  const entries = ordered.map((row, index) => {
    const base = share(baseBudget, row.basePoints, terms.basePoints);
    const reward = share(rewardBudget, row.rewardPoints, terms.rewardPoints);
    baseAllocated += base;
    rewardAllocated += reward;
    const proof: Hex[] = [];
    for (const layer of layers) {
      const sibling = layer[index % 2 ? index - 1 : index + 1];
      if (sibling) proof.push(sibling);
      index = Math.floor(index / 2);
    }
    return {...row, base, reward, proof};
  });
  return {settlement: {...terms, baseAllocated, rewardAllocated}, entries};
}

/** Verify against the period's recorded deposits and original points,
 * never against source totals copied from the submitted publication itself. */
export function verifyQuarterlySettlement(input: QuarterlyInput, rows: readonly WalletPoints[], material: QuarterlyMaterial) {
  const {ordered, layers, cent, baseBudget, rewardBudget, terms} = prepare(input, rows);
  const {settlement, entries} = material;
  for (const key of Object.keys(terms) as (keyof typeof terms)[]) {
    if (terms[key] !== settlement[key]) throw new Error("Mismatched settlement " + key);
  }
  if (entries.length !== ordered.length) throw new Error("Incomplete wallet list");
  const remaining = new Map(ordered.map(row => [row.beneficiary, row]));
  // Check the defining floor inequality independently from the generator's division.
  function checkAmount(amount: bigint, budget: bigint, points: bigint, total: bigint) {
    uint(amount, "amount");
    if (amount % cent) throw new Error("Fractional cent");
    const weighted = budget * points;
    if (!total ? amount !== 0n : amount * total > weighted || (amount + cent) * total <= weighted) {
      throw new Error("Incorrect wallet allocation");
    }
  }
  let base = 0n, reward = 0n;
  for (const entry of entries) {
    const account = address(entry.beneficiary);
    const source = remaining.get(account);
    if (!source || entry.basePoints !== source.basePoints || entry.rewardPoints !== source.rewardPoints) {
      throw new Error("Duplicate or incorrect wallet points");
    }
    remaining.delete(account);
    if (!Array.isArray(entry.proof) || entry.proof.length >= layers.length || entry.proof.some(h => !isHash(h)) ||
        entry.proof.reduce(pair, leaf(input, source)) !== terms.pointsRoot) throw new Error("Invalid wallet proof");
    checkAmount(entry.base, baseBudget, source.basePoints, terms.basePoints);
    checkAmount(entry.reward, rewardBudget, source.rewardPoints, terms.rewardPoints);
    base += entry.base;
    reward += entry.reward;
  }
  if (base !== settlement.baseAllocated || reward !== settlement.rewardAllocated) throw new Error("Incorrect funded totals");
  return true;
}
