import {readFileSync, writeFileSync, mkdirSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import dotenv from "dotenv";
import {createPublicClient, getAddress, http, parseAbi, parseAbiItem} from "viem";
import {base, baseSepolia} from "viem/chains";

const abi = parseAbi([
  "function saleToken() view returns (address)",
  "function rounds(uint8) view returns (uint256 price,uint256 totalSold,uint256 cap,bool isActive)",
  "function totalTokensSold() view returns (uint256)",
  "function purchasedTokens(address) view returns (uint256)",
]);
const purchaseEvent = parseAbiItem("event TokensPurchased(address indexed buyer,uint256 amount,uint256 cost,string currency)");
const cap = 50_000_000n * 10n ** 18n;

// All values, including buyer discovery, are pinned to the same caller-selected block.
export async function readPresaleSnapshot(client, source, blockNumber, options = {}) {
  source = getAddress(source);
  blockNumber = BigInt(blockNumber);
  const block = await client.getBlock({blockNumber});
  const chainId = await client.getChainId();
  const read = (functionName, args = []) => client.readContract({address: source, abi, functionName, args, blockNumber});
  const saleToken = await read("saleToken");
  const rounds = [];
  for (let round = 1; round <= 4; round++) {
    const [price, sold, roundCap, isActive] = await read("rounds", [round]);
    if (roundCap !== cap || sold > cap) throw new Error(`Invalid historical cap in round ${round}`);
    rounds.push({round, price: price.toString(), sold: sold.toString(), cap: roundCap.toString(), isActive});
  }
  const total = await read("totalTokensSold");
  if (rounds.reduce((sum, entry) => sum + BigInt(entry.sold), 0n) !== total) throw new Error("Historical round totals disagree");
  let buyers = options.buyers;
  if (!buyers && total > 0n) {
    let from = options.fromBlock === undefined ? 0n : BigInt(options.fromBlock);
    if (options.fromBlock === undefined) {
      // Find the deployment block rather than scanning the entire chain.
      let low = 0n, high = blockNumber;
      while (low < high) {
        const mid = (low + high) / 2n;
        const code = await client.getCode({address: source, blockNumber: mid});
        if (code && code !== "0x") high = mid;
        else low = mid + 1n;
      }
      from = low;
    }
    if (from > blockNumber) throw new Error("Log start block is after snapshot block");
    buyers = [];
    let step = BigInt(options.chunkSize ?? 100000);
    if (step < 1n) throw new Error("Log chunk size must be positive");
    while (from <= blockNumber) {
      const toBlock = from + step - 1n > blockNumber ? blockNumber : from + step - 1n;
      let logs;
      try { logs = await client.getLogs({address: source, event: purchaseEvent, fromBlock: from, toBlock}); }
      catch (error) {
        if (step <= 1n) throw error;
        step = step / 2n || 1n;
        continue;
      }
      buyers.push(...logs.map((entry) => entry.args.buyer));
      from = toBlock + 1n;
    }
  }
  const records = [];
  for (const buyer of [...new Set((buyers ?? []).map((address) => getAddress(address)))].sort()) {
    const amount = await read("purchasedTokens", [buyer]);
    if (amount > 0n) records.push({beneficiary: buyer, amount: amount.toString(), alreadyClaimed: null});
  }
  if (records.reduce((sum, entry) => sum + BigInt(entry.amount), 0n) !== total) {
    throw new Error("Buyer list does not cover the complete fixed-block sales total");
  }
  return {
    version: 1, source, chainId, blockNumber: blockNumber.toString(), blockTimestamp: block.timestamp.toString(),
    saleToken, totalTokensSold: total.toString(), rounds, records,
    legacySnapshot: {source, chainId: `${chainId}n`, blockNumber: `${blockNumber}n`, soldByRound: rounds.map((entry) => `${entry.sold}n`)},
  };
}

// Settlements are deliberately not guessed from token balances or purchase events.
export function snapshotEntries(snapshot) {
  const seen = new Set();
  const entries = snapshot.records.map((entry) => {
    const beneficiary = getAddress(entry.beneficiary);
    if (seen.has(beneficiary)) throw new Error(`Duplicate snapshot buyer: ${beneficiary}`);
    seen.add(beneficiary);
    if (entry.alreadyClaimed === null || entry.alreadyClaimed === undefined) throw new Error(`Review alreadyClaimed for ${beneficiary}`);
    const amount = BigInt(entry.amount), alreadyClaimed = BigInt(entry.alreadyClaimed);
    if (amount <= 0n || alreadyClaimed < 0n || alreadyClaimed > amount) throw new Error(`Invalid snapshot allocation: ${beneficiary}`);
    return {beneficiary, amount, alreadyClaimed};
  });
  if (entries.reduce((sum, entry) => sum + entry.amount, 0n) !== BigInt(snapshot.totalTokensSold)) throw new Error("Snapshot buyer total mismatch");
  return entries;
}

async function main() {
  dotenv.config({quiet: true});
  const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, item, i, all) => {
    if (item.startsWith("--")) pairs.push([item.slice(2), all[i + 1]]);
    return pairs;
  }, []));
  const chain = args.network === "base" ? base : args.network === "baseSepolia" ? baseSepolia : undefined;
  if (!chain || !args.presale || !args.block || !args.out) throw new Error("Usage: --network base|baseSepolia --presale ADDRESS --block NUMBER --out FILE [--buyers FILE] [--from-block NUMBER] [--chunk-size NUMBER]");
  const rpc = args.rpc || process.env[args.network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const client = createPublicClient({chain, transport: http(rpc), cacheTime: 0});
  if (await client.getChainId() !== chain.id) throw new Error("RPC network mismatch");
  const buyers = args.buyers ? JSON.parse(readFileSync(args.buyers, "utf8")) : undefined;
  const snapshot = await readPresaleSnapshot(client, args.presale, args.block, {buyers, fromBlock: args["from-block"], chunkSize: args["chunk-size"]});
  mkdirSync(dirname(resolve(args.out)), {recursive: true});
  writeFileSync(args.out, JSON.stringify(snapshot, null, 2) + "\n");
  console.log(`Snapshot saved: ${args.out}; ${snapshot.records.length} buyers; ${snapshot.totalTokensSold} base units; block ${snapshot.blockNumber}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    let message = String(error.shortMessage || error.message) + (error.details ? `\n${error.details}` : "");
    for (const name of ["PRIVATE_KEY_ADMIN", "SEPOLIA_PRIVATE_KEY", "BASE_RPC_URL", "BASE_SEPOLIA_RPC_URL", "BASESCAN_API_KEY"]) {
      if (process.env[name]) message = message.replaceAll(process.env[name], "[redacted]");
    }
    const rpcIndex = process.argv.indexOf("--rpc");
    if (rpcIndex >= 0 && process.argv[rpcIndex + 1]) message = message.replaceAll(process.argv[rpcIndex + 1], "[redacted RPC]");
    console.error(message);
    process.exitCode = 1;
  });
}
