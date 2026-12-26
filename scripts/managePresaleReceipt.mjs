import {presaleArtifact} from "./lib/presale-artifact.mjs";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, getAddress, http, zeroAddress} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {base, baseSepolia} from "viem/chains";
import {newYorkMidnight} from "./prepareSugarV2Parameters.mjs";

dotenv.config({quiet: true});
const args = Object.fromEntries(process.argv.slice(2).flatMap((s, i, all) => s.startsWith("--") ? [[s.slice(2), all[i + 1]]] : []));
const secrets = [process.env.PRIVATE_KEY_ADMIN, process.env.SEPOLIA_PRIVATE_KEY, process.env.BASE_RPC_URL,
  process.env.BASE_SEPOLIA_RPC_URL, process.env.BASESCAN_API_KEY, args.rpc].filter(Boolean);

async function main() {
  const chain = args.network === "base" ? base : args.network === "baseSepolia" ? baseSepolia : undefined;
  if (!chain || !args.vesting || !["inspect", "set-release", "bind-presale", "authorize-claims"].includes(args.action)) {
    throw new Error("Usage: --network base|baseSepolia --vesting ADDRESS --action inspect|set-release|bind-presale|authorize-claims [--cliff-new-york YYYY-MM-DD --end-new-york YYYY-MM-DD] [--presale ADDRESS] [--rpc URL]");
  }
  const rpc = args.rpc || process.env[args.network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const client = createPublicClient({chain, cacheTime: 0, transport: http(rpc)});
  if (await client.getChainId() !== chain.id) throw new Error("RPC network mismatch");
  const at = (name, address) => ({address: getAddress(address),
    abi: presaleArtifact(name).abi});
  const vesting = at("SugarPresaleVesting", args.vesting), blockNumber = await client.getBlockNumber({cacheTime: 0});
  const read = (contract, functionName, params = []) => client.readContract({...contract, functionName, args: params, blockNumber});
  const token = at("SugarCoinV2", await read(vesting, "vestingToken"));
  const receipt = at("SugarPresaleReceipt", await read(vesting, "receiptToken"));
  if (args.action === "inspect") {
    const presaleAddress = await read(vesting, "presale");
    const sale = presaleAddress === zeroAddress ? undefined : at("PresaleV2", presaleAddress);
    const result = {chainId: chain.id, blockNumber, vesting: vesting.address, token: token.address, receipt: receipt.address,
      owner: await read(vesting, "owner"), presale: presaleAddress, migration: await read(vesting, "migration"),
      tgeTimestamp: await read(vesting, "tgeTimestamp"), cliffEndTimestamp: await read(vesting, "cliffEndTimestamp"),
      vestingEndTimestamp: await read(vesting, "vestingEndTimestamp"), scheduleConfigured: await read(vesting, "releaseScheduleConfigured"),
      fifthRoundCap: await read(vesting, "FIFTH_CAP"), totalAllocated: await read(vesting, "totalAllocated"),
      totalClaimed: await read(vesting, "totalClaimed"), outstanding: await read(vesting, "outstandingObligation"),
      receiptSupply: await read(receipt, "totalSupply"), sugarBalance: await read(token, "balanceOf", [vesting.address]),
      claimTransferAgent: await read(token, "transferAgents", [vesting.address]), tradingEnabled: await read(token, "tradingEnabled"),
      saleReceiver: sale ? await read(sale, "vesting") : undefined, saleOpen: sale ? await read(sale, "isRoundOpen") : false};
    console.log(JSON.stringify(result, (_, v) => typeof v === "bigint" ? v.toString() : v, 2));
    return;
  }
  const key = process.env[args.network === "base" ? "PRIVATE_KEY_ADMIN" : "SEPOLIA_PRIVATE_KEY"];
  if (!key) throw new Error("Missing administrator signing key");
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  const target = args.action === "authorize-claims" ? token : vesting;
  if (getAddress(await read(target, "owner")) !== getAddress(account.address)) throw new Error("Configured signer is not the contract owner");
  const functionName = {"set-release": "setReleaseSchedule",
    "bind-presale": "setPresale", "authorize-claims": "setTransferAgent"}[args.action];
  const params = args.action === "set-release" ? [newYorkMidnight(args["cliff-new-york"]), newYorkMidnight(args["end-new-york"])]
    : args.action === "bind-presale" ? [getAddress(args.presale)] : args.action === "authorize-claims" ? [vesting.address, true] : [];
  const {request} = await client.simulateContract({...target, functionName, args: params, account, blockNumber});
  const gas = await client.estimateContractGas({...request, account, blockNumber});
  const wallet = createWalletClient({account, chain, transport: http(rpc)});
  const hash = await wallet.writeContract({...request, gas: gas * 12n / 10n});
  console.log(`${functionName}: ${hash}`);
  const confirmation = await client.waitForTransactionReceipt({hash, confirmations: 2});
  if (confirmation.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
}

main().catch(error => {
  let message = error.shortMessage || error.message;
  for (const value of secrets) message = message.replaceAll(value, "[redacted]");
  console.error(message); process.exitCode = 1;
});
