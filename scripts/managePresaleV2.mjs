import {readFileSync} from "node:fs";
import {presaleArtifact} from "./lib/presale-artifact.mjs";
import {join} from "node:path";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, getAddress, http} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {base, baseSepolia} from "viem/chains";
import {snapshotEntries} from "./exportPresaleSnapshot.mjs";

dotenv.config({quiet: true});
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, item, i, all) => {
  if (item.startsWith("--")) pairs.push([item.slice(2), all[i + 1]]);
  return pairs;
}, []));
const secrets = [process.env.PRIVATE_KEY_ADMIN, process.env.SEPOLIA_PRIVATE_KEY, process.env.BASE_RPC_URL, process.env.BASE_SEPOLIA_RPC_URL, process.env.BASESCAN_API_KEY].filter(Boolean);
const redact = value => secrets.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), String(value));

async function main() {
  const chain = args.network === "base" ? base : args.network === "baseSepolia" ? baseSepolia : undefined;
  if (!chain || !args["deployment-id"] || !["inspect", "register", "seal", "import", "close"].includes(args.action)) {
    throw new Error("Usage: --network base|baseSepolia --deployment-id ID --action inspect|register|seal|import|close [--snapshot FILE] [--batch-size 40]");
  }
  const rpc = process.env[args.network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const client = createPublicClient({chain, transport: http(rpc), cacheTime: 0});
  if (await client.getChainId() !== chain.id) throw new Error("RPC network mismatch");
  const addresses = JSON.parse(readFileSync(join("ignition", "deployments", args["deployment-id"], "deployed_addresses.json"), "utf8"));
  const address = addresses["PresaleV2Module#PresaleVesting"];
  const {abi} = presaleArtifact("PresaleVesting");
  let confirmedBlock;
  const read = (functionName, params = []) => client.readContract({address, abi, functionName, args: params, blockNumber: confirmedBlock});
  if (args.action === "inspect") {
    const values = {address};
    for (const field of ["owner", "presale", "previousPresale", "legacySnapshotChainId", "legacySnapshotBlock", "legacyAllocationCap", "totalSnapshotRegistered", "legacySnapshotSealed", "totalLegacyAllocated", "legacyImportClosed", "totalAllocated", "totalClaimed", "outstandingObligation", "tgeTimestamp", "cliffEndTimestamp", "vestingEndTimestamp"]) values[field] = await read(field);
    console.log(JSON.stringify(values, (_, value) => typeof value === "bigint" ? value.toString() : value, 2));
    return;
  }
  const key = process.env[args.network === "base" ? "PRIVATE_KEY_ADMIN" : "SEPOLIA_PRIVATE_KEY"];
  if (!key) throw new Error("Missing administrator signing key");
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  const wallet = createWalletClient({account, chain, transport: http(rpc)});
  if (getAddress(await read("owner")) !== getAddress(account.address)) throw new Error("Configured signer is not the vesting owner");
  async function write(functionName, params = []) {
    const {request} = await client.simulateContract({address, abi, functionName, args: params, account, blockNumber: confirmedBlock});
    const hash = await wallet.writeContract({...request, gas: await client.estimateContractGas({...request, account})});
    console.log(`${functionName}: ${hash}`);
    const receipt = await client.waitForTransactionReceipt({hash, confirmations: 2});
    if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
    confirmedBlock = receipt.blockNumber;
  }
  if (args.action === "seal") {
    if (!await read("legacySnapshotSealed")) await write("sealLegacySnapshot");
    return;
  }
  if (args.action === "close") {
    if (!await read("legacyImportClosed")) await write("closeLegacyImport");
    return;
  }
  if (!args.snapshot) throw new Error("--snapshot is required for registration/import");
  const snapshot = JSON.parse(readFileSync(args.snapshot, "utf8"));
  const entries = snapshotEntries(snapshot);
  if (snapshot.chainId !== chain.id || getAddress(snapshot.source) !== getAddress(await read("previousPresale"))
      || BigInt(snapshot.blockNumber) !== await read("legacySnapshotBlock")
      || BigInt(snapshot.chainId) !== await read("legacySnapshotChainId")
      || BigInt(snapshot.totalTokensSold) !== await read("legacyAllocationCap")
      || getAddress(snapshot.saleToken) !== getAddress(await read("vestingToken"))) throw new Error("Snapshot does not match the bound source, block, token and historical total");
  const pending = [];
  for (const entry of entries) {
    const stored = await read("legacySnapshot", [entry.beneficiary]);
    if (stored[0] > 0n && (stored[0] !== entry.amount || stored[1] !== entry.alreadyClaimed)) throw new Error(`Registered record differs: ${entry.beneficiary}`);
    if (args.action === "register") {
      if (stored[0] === 0n) pending.push(entry);
    } else {
      if (stored[0] === 0n) throw new Error(`Buyer has not been registered: ${entry.beneficiary}`);
      if (!await read("legacyImported", [entry.beneficiary])) pending.push(entry.beneficiary);
    }
  }
  const size = Number(args["batch-size"] ?? 40);
  if (!Number.isInteger(size) || size < 1) throw new Error("Batch size must be a positive integer");
  for (let i = 0; i < pending.length; i += size) {
    await write(args.action === "register" ? "registerLegacySnapshot" : "importLegacyAllocations", [pending.slice(i, i + size)]);
  }
  console.log(`${args.action}: ${pending.length} records processed; previously completed records skipped`);
}

main().catch(error => { console.error(redact(error.shortMessage || error.message)); process.exitCode = 1; });
