import {readFileSync, writeFileSync, mkdirSync} from "node:fs";
import {dirname, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import dotenv from "dotenv";
import {createPublicClient, getAddress, http, parseAbi, parseAbiItem, parseUnits, zeroAddress} from "viem";
import {base, baseSepolia} from "viem/chains";

const abi = parseAbi(["function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)"]);
const transfer = parseAbiItem("event Transfer(address indexed from,address indexed to,uint256 value)");
const cap = 200_000_000n * 10n ** 18n;

// Candidate addresses are only discovery input. Every balance is read at the fixed cutoff.
export async function readMigrationSnapshot(client, historical, options = {}) {
  const blockNumber = BigInt(historical.blockNumber), token = getAddress(historical.saleToken);
  if (await client.getChainId() !== historical.chainId) throw new Error("Snapshot network mismatch");
  const block = await client.getBlock({blockNumber});
  if (block.timestamp !== BigInt(historical.blockTimestamp)) throw new Error("Snapshot timestamp mismatch");
  let holders = options.holders;
  if (!holders) {
    holders = [];
    let fromBlock = BigInt(options.fromBlock ?? 0), step = BigInt(options.chunkSize ?? 100000);
    if (step < 1n) throw new Error("Chunk size must be positive");
    while (fromBlock <= blockNumber) {
      const toBlock = fromBlock + step - 1n < blockNumber ? fromBlock + step - 1n : blockNumber;
      let logs;
      try { logs = await client.getLogs({address: token, event: transfer, fromBlock, toBlock}); }
      catch (error) { if (step <= 1n) throw error; step = step / 2n || 1n; continue; }
      for (const log of logs) holders.push(log.args.from, log.args.to);
      fromBlock = toBlock + 1n;
    }
  }
  const history = new Map(historical.records.map(entry => [getAddress(entry.beneficiary), BigInt(entry.amount)]));
  if (history.size !== historical.records.length || [...history.values()].some(amount => amount <= 0n)
      || [...history.values()].reduce((a, b) => a + b, 0n) !== BigInt(historical.totalTokensSold)) {
    throw new Error("Invalid historical buyer records");
  }
  const manual = options.manualPresale?.records ?? [], manualSeen = new Set();
  let manualTotal = 0n;
  for (const entry of manual) {
    const address = getAddress(entry.beneficiary);
    if (!/^\d+(\.\d{1,18})?$/.test(entry.amountTokens) || manualSeen.has(address)) throw new Error("Invalid or duplicate manual presale");
    const amount = parseUnits(entry.amountTokens, 18);
    if (amount <= 0n || address === zeroAddress) throw new Error("Invalid manual presale amount");
    manualSeen.add(address); manualTotal += amount;
    history.set(address, (history.get(address) ?? 0n) + amount);
  }
  const totalSupply = await client.readContract({address: token, abi, functionName: "totalSupply", blockNumber});
  if (totalSupply > cap) throw new Error("Legacy supply exceeds migration reserve");
  const candidates = [...new Set([...holders, ...history.keys()].map(address => getAddress(address)))].filter(a => a !== zeroAddress).sort();
  const records = [];
  for (const beneficiary of candidates) {
    const amount = await client.readContract({address: token, abi, functionName: "balanceOf", args: [beneficiary], blockNumber});
    const presaleAmount = history.get(beneficiary) ?? 0n;
    if (presaleAmount > amount) throw new Error(`Historical buyer no longer holds the full allocation; review custody: ${beneficiary}`);
    if (amount > 0n) {
      const code = await client.getCode({address: beneficiary, blockNumber});
      records.push({beneficiary, amount: amount.toString(), presaleAmount: presaleAmount.toString(),
        custody: code && code !== "0x" ? "contract_requires_execution_review" : "wallet"});
    }
  }
  const result = {version: 1, assetPlan: "new-token-burn-migration", source: historical.source,
    chainId: historical.chainId, blockNumber: blockNumber.toString(), blockTimestamp: block.timestamp.toString(),
    oldToken: token, totalSupply: totalSupply.toString(), onchainHistoricalTotal: historical.totalTokensSold,
    manualPresaleTotal: manualTotal.toString(), manualPresaleRecords: manual,
    historicalTotal: (BigInt(historical.totalTokensSold) + manualTotal).toString(),
    legacySnapshot: historical.legacySnapshot, records};
  migrationEntries(result);
  return result;
}

export function migrationEntries(snapshot) {
  if (snapshot.assetPlan !== "new-token-burn-migration") throw new Error("Wrong snapshot asset plan");
  const seen = new Set();
  const entries = snapshot.records.map(entry => {
    const beneficiary = getAddress(entry.beneficiary), amount = BigInt(entry.amount), presaleAmount = BigInt(entry.presaleAmount);
    if (beneficiary === zeroAddress || seen.has(beneficiary) || amount <= 0n || presaleAmount < 0n || presaleAmount > amount) {
      throw new Error(`Invalid or duplicate holder: ${beneficiary}`);
    }
    seen.add(beneficiary);
    return {beneficiary, amount, presaleAmount};
  });
  const supply = BigInt(snapshot.totalSupply), historical = BigInt(snapshot.historicalTotal);
  if (historical !== BigInt(snapshot.onchainHistoricalTotal ?? snapshot.historicalTotal) + BigInt(snapshot.manualPresaleTotal ?? 0)
      || supply > cap || historical > supply || entries.reduce((s, e) => s + e.amount, 0n) !== supply
      || entries.reduce((s, e) => s + e.presaleAmount, 0n) !== historical) {
    throw new Error("Holder list must cover the complete fixed-block supply and historical sales");
  }
  return entries;
}

async function main() {
  dotenv.config({quiet: true});
  const args = Object.fromEntries(process.argv.slice(2).flatMap((item, i, all) => item.startsWith("--") ? [[item.slice(2), all[i + 1]]] : []));
  const chain = args.network === "base" ? base : args.network === "baseSepolia" ? baseSepolia : undefined;
  if (!chain || !args.history || !args.out) throw new Error("Usage: --network base|baseSepolia --history FILE --out FILE [--manual-presale FILE] [--holders ADDRESS_ARRAY_FILE] [--from-block N] [--chunk-size N] [--rpc URL]");
  const rpc = args.rpc || process.env[args.network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const client = createPublicClient({chain, cacheTime: 0, transport: http(rpc, {timeout: 30000})});
  if (await client.getChainId() !== chain.id) throw new Error("RPC network mismatch");
  const snapshot = await readMigrationSnapshot(client, JSON.parse(readFileSync(args.history, "utf8")), {
    holders: args.holders ? JSON.parse(readFileSync(args.holders, "utf8")) : undefined,
    manualPresale: args["manual-presale"] ? JSON.parse(readFileSync(args["manual-presale"], "utf8")) : undefined,
    fromBlock: args["from-block"], chunkSize: args["chunk-size"],
  });
  mkdirSync(dirname(resolve(args.out)), {recursive: true});
  writeFileSync(args.out, JSON.stringify(snapshot, null, 2) + "\n");
  console.log(`Exported ${snapshot.records.length} holders at block ${snapshot.blockNumber}; contract custody remains assigned to its original address`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => {
  let message = error.shortMessage || error.message;
  for (const secret of [process.env.BASE_RPC_URL, process.env.BASE_SEPOLIA_RPC_URL, ...process.argv.filter((_, i) => process.argv[i - 1] === "--rpc")].filter(Boolean)) message = message.replaceAll(secret, "[redacted]");
  console.error(message); process.exitCode = 1;
});
