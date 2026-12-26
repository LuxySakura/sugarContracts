import {readFileSync} from "node:fs";
import {presaleArtifact} from "./lib/presale-artifact.mjs";
import {join} from "node:path";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, getAddress, http, parseEther} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {base, baseSepolia} from "viem/chains";
import {migrationEntries} from "./exportSugarMigrationSnapshot.mjs";

dotenv.config({quiet: true});
const args = Object.fromEntries(process.argv.slice(2).flatMap((item, i, all) => item.startsWith("--") ? [[item.slice(2), all[i + 1]]] : []));
const secrets = [process.env.PRIVATE_KEY_ADMIN, process.env.SEPOLIA_PRIVATE_KEY, process.env.BASE_RPC_URL, process.env.BASE_SEPOLIA_RPC_URL, process.env.BASESCAN_API_KEY].filter(Boolean);
const redact = value => secrets.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), String(value));
async function main() {
  const chain = args.network === "base" ? base : args.network === "baseSepolia" ? baseSepolia : undefined;
  if (!chain || !args["deployment-id"] || !["inspect", "register", "seal", "start"].includes(args.action)) {
    throw new Error("Usage: --network base|baseSepolia --deployment-id ID --action inspect|register|seal|start [--snapshot FILE] [--batch-size 40]");
  }
  const rpc = process.env[args.network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const client = createPublicClient({chain, cacheTime: 0, transport: http(rpc)});
  if (await client.getChainId() !== chain.id) throw new Error("RPC network mismatch");
  const addresses = JSON.parse(readFileSync(join("ignition", "deployments", args["deployment-id"], "deployed_addresses.json"), "utf8"));
  const at = name => ({address: addresses[`SugarV2Module#${name}`], abi: presaleArtifact(name).abi});
  const migration = at("SugarMigration"), presale = at("PresaleV2"), vesting = at("SugarPresaleVesting"), token = at("SugarCoinV2");
  let confirmedBlock = await client.getBlockNumber({cacheTime: 0});
  const read = (contract, functionName, params = []) => client.readContract({...contract, functionName, args: params, blockNumber: confirmedBlock});
  if (args.action === "inspect") {
    const result = {addresses};
    for (const [name, contract, fields] of [
      ["migration", migration, ["owner", "oldToken", "newToken", "presale", "previousPresale", "legacySnapshotChainId", "legacySnapshotBlock", "legacySupplyAtSnapshot", "onchainHistoricalTotal", "historicalCap", "totalSnapshotRegistered", "totalHistoricalRegistered", "snapshotSealed", "totalMigrated", "totalMigratedToVesting"]],
      ["vesting", vesting, ["owner", "presale", "migration", "totalHistoricalAllocated", "totalPurchased", "totalAllocated", "totalClaimed", "outstandingObligation", "tgeTimestamp", "cliffEndTimestamp", "vestingEndTimestamp"]],
      ["token", token, ["owner", "totalSupply", "tradingEnabled", "paused"]],
    ]) { result[name] = {}; for (const field of fields) result[name][field] = await read(contract, field); }
    result.inventory = await read(token, "balanceOf", [presale.address]);
    result.migrationReserve = await read(token, "balanceOf", [migration.address]);
    result.round5 = await read(presale, "rounds", [5]);
    console.log(JSON.stringify(result, (_, v) => typeof v === "bigint" ? v.toString() : v, 2)); return;
  }
  const key = process.env[args.network === "base" ? "PRIVATE_KEY_ADMIN" : "SEPOLIA_PRIVATE_KEY"];
  if (!key) throw new Error("Missing administrator signing key");
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  const wallet = createWalletClient({account, chain, transport: http(rpc)});
  const target = args.action === "start" ? presale : migration;
  if (getAddress(await read(target, "owner")) !== getAddress(account.address)) throw new Error("Configured signer is not the contract owner");
  async function write(functionName, params = []) {
    const {request} = await client.simulateContract({...target, functionName, args: params, account, blockNumber: confirmedBlock});
    const gas = await client.estimateContractGas({...request, account, blockNumber: confirmedBlock});
    const hash = await wallet.writeContract({...request, gas: gas * 12n / 10n});
    console.log(`${functionName}: ${hash}`);
    const receipt = await client.waitForTransactionReceipt({hash, confirmations: 2});
    if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
    confirmedBlock = receipt.blockNumber;
  }
  if (args.action === "start") {
    // Fifth-round purchases are independent of whether all holders have converted.
    if (!(await read(presale, "rounds", [5]))[3]) await write("startRound", [5, parseEther("0.75")]); return;
  }
  if (!args.snapshot) throw new Error("--snapshot is required for registration or sealing");
  const snapshot = JSON.parse(readFileSync(args.snapshot, "utf8")), entries = migrationEntries(snapshot);
  if (snapshot.chainId !== chain.id || getAddress(snapshot.source) !== getAddress(await read(migration, "previousPresale"))
      || getAddress(snapshot.oldToken) !== getAddress(await read(migration, "oldToken"))
      || BigInt(snapshot.chainId) !== await read(migration, "legacySnapshotChainId")
      || BigInt(snapshot.blockNumber) !== await read(migration, "legacySnapshotBlock")
      || BigInt(snapshot.totalSupply) !== await read(migration, "legacySupplyAtSnapshot")
      || BigInt(snapshot.onchainHistoricalTotal ?? snapshot.historicalTotal) !== await read(migration, "onchainHistoricalTotal")) throw new Error("Snapshot does not match the bound source, block, token or totals");
  const pending = [];
  for (const entry of entries) {
    const amount = await read(migration, "entitlement", [entry.beneficiary]);
    const history = await read(migration, "historicalEntitlement", [entry.beneficiary]);
    if (amount > 0n && (amount !== entry.amount || history !== entry.presaleAmount)) throw new Error(`Registered record differs: ${entry.beneficiary}`);
    if (amount === 0n) pending.push(entry);
  }
  if (args.action === "seal") {
    if (pending.length || await read(migration, "totalHistoricalRegistered") !== BigInt(snapshot.historicalTotal)) throw new Error("Snapshot incomplete");
    if (!await read(migration, "snapshotSealed")) await write("sealSnapshot");
    return;
  }
  const size = Number(args["batch-size"] ?? 40);
  if (!Number.isInteger(size) || size < 1) throw new Error("Batch size must be positive");
  for (let i = 0; i < pending.length; i += size) await write("registerSnapshot", [pending.slice(i, i + size)]);
  console.log(`register: ${pending.length} records processed; completed records skipped`);
}
main().catch(error => { console.error(redact(error.shortMessage || error.message)); process.exitCode = 1; });
