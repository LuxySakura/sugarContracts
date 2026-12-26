import {readFileSync} from "node:fs";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, getAddress, http} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {base, baseSepolia} from "viem/chains";
import {newYorkMidnight} from "./prepareSugarV2Parameters.mjs";

dotenv.config({quiet: true});
const args = Object.fromEntries(process.argv.slice(2).flatMap((s, i, all) => s.startsWith("--") ? [[s.slice(2), all[i + 1]]] : []));
const secrets = [process.env.PRIVATE_KEY_ADMIN, process.env.SEPOLIA_PRIVATE_KEY, process.env.BASE_RPC_URL,
  process.env.BASE_SEPOLIA_RPC_URL, process.env.BASESCAN_API_KEY, args.rpc].filter(Boolean);
const implementationSlot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

async function main() {
  const chain = args.network === "base" ? base : args.network === "baseSepolia" ? baseSepolia : undefined;
  const actions = ["inspect", "set-round", "bind-presale", "bind-history", "authorize-claims", "upgrade"];
  if (!chain || !args.vesting || !actions.includes(args.action)) throw new Error(
    "Usage: --network base|baseSepolia --vesting PROXY --action inspect|set-round|bind-presale|bind-history|authorize-claims|upgrade [--round 1..5 --lock-new-york YYYY-MM-DD --release-new-york YYYY-MM-DD --end-new-york YYYY-MM-DD] [--presale ADDRESS] [--source ADDRESS] [--implementation ADDRESS --data 0x] [--rpc URL]");
  const rpc = args.rpc || process.env[args.network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const client = createPublicClient({chain, cacheTime: 0, transport: http(rpc)});
  if (await client.getChainId() !== chain.id) throw new Error("RPC network mismatch");
  const at = (name, address) => ({address: getAddress(address), abi: JSON.parse(readFileSync(`artifacts/contracts/${name}.sol/${name}.json`, "utf8")).abi});
  const vesting = at("SugarPresaleVestingUpgradeable", args.vesting), blockNumber = await client.getBlockNumber({cacheTime: 0});
  const read = (contract, functionName, params = []) => client.readContract({...contract, functionName, args: params, blockNumber});
  const token = at("SugarCoinV2", await read(vesting, "vestingToken"));
  if (args.action === "inspect") {
    const receipt = at("SugarPresaleReceipt", await read(vesting, "receiptToken"));
    const implementation = await client.getStorageAt({address: vesting.address, slot: implementationSlot, blockNumber});
    const schedules = [];
    for (let round = 1; round <= 5; round++) schedules.push({round, schedule: await read(vesting, "roundSchedules", [round]),
      cap: await read(vesting, "roundCap", [round]), allocated: await read(vesting, "roundTotalAllocated", [round])});
    const result = {chainId: chain.id, blockNumber, proxy: vesting.address,
      implementation: implementation ? getAddress(`0x${implementation.slice(-40)}`) : undefined,
      owner: await read(vesting, "owner"), pendingOwner: await read(vesting, "pendingOwner"), token: token.address,
      receipt: receipt.address, presale: await read(vesting, "presale"), historicalSource: await read(vesting, "historicalSource"),
      tgeTimestamp: await read(vesting, "tgeTimestamp"), schedules,
      outstanding: await read(vesting, "outstandingObligation"), receiptSupply: await read(receipt, "totalSupply"),
      sugarBalance: await read(token, "balanceOf", [vesting.address]), claimTransferAgent: await read(token, "transferAgents", [vesting.address])};
    console.log(JSON.stringify(result, (_, v) => typeof v === "bigint" ? v.toString() : v, 2)); return;
  }
  const key = process.env[args.network === "base" ? "PRIVATE_KEY_ADMIN" : "SEPOLIA_PRIVATE_KEY"];
  if (!key) throw new Error("Missing administrator signing key");
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  const target = args.action === "authorize-claims" ? token : vesting;
  if (getAddress(await read(target, "owner")) !== getAddress(account.address)) throw new Error("Configured signer is not the contract owner");
  const functionName = {"set-round": "setRoundSchedule", "bind-presale": "setPresale", "bind-history": "setHistoricalSource",
    "authorize-claims": "setTransferAgent", upgrade: "upgradeToAndCall"}[args.action];
  const params = args.action === "set-round" ? [Number(args.round), newYorkMidnight(args["lock-new-york"]),
    newYorkMidnight(args["release-new-york"]), newYorkMidnight(args["end-new-york"])]
    : args.action === "bind-presale" ? [getAddress(args.presale)] : args.action === "bind-history" ? [getAddress(args.source)]
    : args.action === "authorize-claims" ? [vesting.address, true] : [getAddress(args.implementation), args.data || "0x"];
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
  for (const secret of secrets) message = message.replaceAll(secret, "[redacted]");
  console.error(message); process.exitCode = 1;
});
