import {readFileSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {encodeAbiParameters, getAddress, isAddress, isHash, keccak256, parseAbi, parseAbiParameters, parseUnits,
  zeroAddress, zeroHash, type Address, type Hex, type PublicClient} from "viem";

// Offline inputs. Only sale events count. Transfers, receipt minting and
// balances are never additional purchase evidence.
type Integer = bigint | string;
type Log = {address: Address; blockNumber: Integer; transactionHash: Hex; logIndex: number} & (
  {eventName: "RoundStarted"; args: {roundIndex: number}} |
  {eventName: "TokensPurchased"; args: {buyer: Address; amount: Integer}}
);
export type PresaleBookInput = {
  chainId: Integer; blockNumber: Integer; original: Address; fifthSources: readonly Address[];
  // Five independent chain totals at the agreed block. Round five is the final
  // cumulative sale, not a sum of original and continuation counters.
  onlineTotals: readonly Integer[];
  logs: readonly Log[];
  cash: readonly {businessId: Hex; paymentRef: Hex; beneficiary: Address; round: number; amountTokens: string}[];
};
type Row = {businessId: Hex; paymentRef: Hex; beneficiary: Address; round: number; amount: bigint; offline: boolean};

function integer(value: Integer) {
  if (typeof value !== "bigint" && (typeof value !== "string" || !/^\d+$/.test(value))) {
    throw new Error("Expected an exact unsigned integer string");
  }
  const result = BigInt(value);
  if (result < 0n) throw new Error("Negative integer");
  return result;
}
function address(value: Address) {
  if (!isAddress(value) || value === zeroAddress) throw new Error("Invalid wallet or sale");
  return getAddress(value);
}

// For an authorized, caller-supplied read client. The original sale has
// four counters. Only the last fifth-round source has the cumulative total.
export async function readPresaleEvidence(client: Pick<PublicClient, "getChainId" | "getLogs" | "readContract">,
  options: Pick<PresaleBookInput, "original" | "fifthSources" | "cash"> &
    {fromBlock: bigint; blockNumber: bigint; chunkSize?: bigint}): Promise<PresaleBookInput> {
  const {original, fifthSources, blockNumber, fromBlock, chunkSize = 50_000n, cash} = options;
  if (fromBlock < 0n || fromBlock > blockNumber || chunkSize <= 0n) throw new Error("Invalid event window");
  const chainId = BigInt(await client.getChainId());
  const events = parseAbi([
    "event RoundStarted(uint8 roundIndex,uint256 price)",
    "event TokensPurchased(address indexed buyer,uint256 amount,uint256 cost,string currency)",
  ]);
  const abi = parseAbi(["function rounds(uint8) view returns (uint256,uint256,uint256,bool)"]);
  const sources = [...(original === zeroAddress ? [] : [original]), ...fifthSources];
  const logs: Log[] = [];
  for (let first = fromBlock; sources.length && first <= blockNumber; first += chunkSize) {
    const last = first + chunkSize - 1n;
    const found = await client.getLogs({address: sources, events, fromBlock: first,
      toBlock: last > blockNumber ? blockNumber : last, strict: true});
    for (const log of found) {
      if (log.removed) throw new Error("Unstable historical event");
      const meta = {address: log.address, blockNumber: log.blockNumber, transactionHash: log.transactionHash,
        logIndex: log.logIndex};
      if (log.eventName === "RoundStarted") {
        logs.push({...meta, eventName: log.eventName, args: {roundIndex: log.args.roundIndex}});
      } else {
        logs.push({...meta, eventName: log.eventName, args: {buyer: log.args.buyer, amount: log.args.amount}});
      }
    }
  }
  const onlineTotals = await Promise.all([1, 2, 3, 4, 5].map(async round => {
    const source = round === 5 ? fifthSources.at(-1) : original;
    if (!source || source === zeroAddress) return 0n;
    const [, sold] = await client.readContract({address: source, abi, functionName: "rounds", args: [round], blockNumber});
    return sold;
  }));
  return {chainId, blockNumber, original, fifthSources, onlineTotals, logs, cash};
}

export function preparePresaleBook(input: PresaleBookInput) {
  const chainId = integer(input.chainId), height = integer(input.blockNumber);
  if (!chainId || !height || input.onlineTotals.length !== 5) throw new Error("Invalid snapshot");
  const original = input.original === zeroAddress ? zeroAddress : address(input.original);
  const fifth = new Set(input.fifthSources.map(address));
  if (fifth.has(original) || fifth.size !== input.fifthSources.length) throw new Error("Duplicate sale");
  const onlineTotals: [bigint, bigint, bigint, bigint, bigint] = [0n, 0n, 0n, 0n, 0n];
  const totals: typeof onlineTotals = [...onlineTotals];
  const rows: Row[] = [];
  const keys = new Map<string, {beneficiary: Address; round: number}>();
  const orders = new Set<string>(), payments = new Set<string>();
  function add(row: Row) {
    const {beneficiary, businessId, paymentRef, round, amount} = row;
    if (!Number.isInteger(round) || round < 1 || round > 5 || amount <= 0n ||
        !isHash(businessId) || !isHash(paymentRef) || businessId === zeroHash || paymentRef === zeroHash ||
        beneficiary === original || fifth.has(beneficiary)) throw new Error("Invalid entitlement");
    if (orders.has(businessId.toLowerCase()) || payments.has(paymentRef.toLowerCase())) throw new Error("Duplicate purchase");
    orders.add(businessId.toLowerCase());
    payments.add(paymentRef.toLowerCase());
    totals[round - 1] += amount;
    if (totals[round - 1] > 50_000_000n * 10n ** 18n) throw new Error("Round cap exceeded");
    if (!row.offline) onlineTotals[round - 1] += amount;
    keys.set(beneficiary + "/" + round, {beneficiary, round});
    rows.push(row);
  }
  let active = 0;
  const logs = [...input.logs].sort((a, b) => {
    const delta = integer(a.blockNumber) - integer(b.blockNumber);
    return delta === 0n ? a.logIndex - b.logIndex : delta < 0n ? -1 : 1;
  });
  const positions = new Set<string>();
  for (const entry of logs) {
    const source = address(entry.address), block = integer(entry.blockNumber);
    if (block === 0n || block > height || !isHash(entry.transactionHash) || entry.transactionHash === zeroHash ||
        !Number.isSafeInteger(entry.logIndex) || entry.logIndex < 0 || (source !== original && !fifth.has(source))) {
      throw new Error("Unexpected log source or position");
    }
    const position = block + "/" + entry.logIndex;
    if (positions.has(position)) throw new Error("Duplicate log");
    positions.add(position);
    if (entry.eventName === "RoundStarted") {
      const round = entry.args.roundIndex;
      if (!Number.isInteger(round) || (source === original ? round < 1 || round > 4 : round !== 5)) {
        throw new Error("Invalid round event");
      }
      if (source === original) active = round;
      continue;
    }
    if (entry.eventName !== "TokensPurchased") throw new Error("Only purchase and round events are accepted");
    const round = source === original ? active : 5;
    if (!round) throw new Error("Missing round event");
    const paymentRef = keccak256(encodeAbiParameters(parseAbiParameters("uint256,bytes32,uint256"),
      [chainId, entry.transactionHash, BigInt(entry.logIndex)]));
    add({businessId: paymentRef, paymentRef, beneficiary: address(entry.args.buyer), round,
      amount: integer(entry.args.amount), offline: false});
  }
  if (onlineTotals.some((value, idx) => value !== integer(input.onlineTotals[idx]))) throw new Error("Online sales mismatch");
  for (const cash of input.cash) {
    if (typeof cash.amountTokens !== "string" || !/^\d+(\.\d{1,18})?$/.test(cash.amountTokens)) {
      throw new Error("Invalid token quantity");
    }
    add({businessId: cash.businessId, paymentRef: cash.paymentRef, beneficiary: address(cash.beneficiary),
      round: cash.round, amount: parseUnits(cash.amountTokens, 18), offline: true});
  }
  const [a,b,c,d] = onlineTotals;
  return {chainId, snapshotBlock: height, totals, onlineTotals,
    legacySnapshot: {source: original, chainId: original === zeroAddress ? 0n : chainId,
      blockNumber: original === zeroAddress ? 0n : height, soldByRound: [a,b,c,d] as const},
    rows, keys: [...keys.values()]};
}

// No provider, signer, chain writes or automatic publication of private records.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) throw new Error("Usage: node scripts/preparePresaleBook.ts input.json output.json");
  const book = preparePresaleBook(JSON.parse(readFileSync(inputPath, "utf8")));
  writeFileSync(outputPath, JSON.stringify(book, (_, v) => typeof v === "bigint" ? v.toString() : v, 2) + "\n",
    {encoding: "utf8", flag: "wx"});
  console.log("Reviewed input totals. Prepared %d purchases and %d wallet/round entries.", book.rows.length, book.keys.length);
}
