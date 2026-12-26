import {readFileSync} from "node:fs";
import {join} from "node:path";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, getAddress, http, parseEther} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {base, baseSepolia} from "viem/chains";

dotenv.config({quiet: true});
const args = Object.fromEntries(process.argv.slice(2).flatMap((s, i, all) => s.startsWith("--") ? [[s.slice(2), all[i + 1]]] : []));
const secrets = [process.env.PRIVATE_KEY_ADMIN, process.env.SEPOLIA_PRIVATE_KEY, process.env.BASE_RPC_URL,
  process.env.BASE_SEPOLIA_RPC_URL, process.env.BASESCAN_API_KEY, args.rpc].filter(Boolean);
async function main() {
  const chain = args.network === "base" ? base : args.network === "baseSepolia" ? baseSepolia : undefined;
  if (!chain || !args["deployment-id"] || !["inspect", "bind", "start", "pause"].includes(args.action)) {
    throw new Error("Usage: --network base|baseSepolia --deployment-id ID --action inspect|bind|start|pause [--vesting ADDRESS] [--rpc URL]");
  }
  const rpc = args.rpc || process.env[args.network === "base" ? "BASE_RPC_URL" : "BASE_SEPOLIA_RPC_URL"] || chain.rpcUrls.default.http[0];
  const client = createPublicClient({chain, cacheTime: 0, transport: http(rpc)});
  if (await client.getChainId() !== chain.id) throw new Error("RPC network mismatch");
  const addresses = JSON.parse(readFileSync(join("ignition", "deployments", args["deployment-id"], "deployed_addresses.json"), "utf8"));
  const at = name => ({address: addresses[`FifthRoundModule#${name}`], abi: JSON.parse(readFileSync(`artifacts/contracts/${name}.sol/${name}.json`, "utf8")).abi});
  const presale = at("PresaleV2"), token = at("SugarCoinV2"), blockNumber = await client.getBlockNumber({cacheTime: 0});
  const read = (contract, functionName, params = []) => client.readContract({...contract, functionName, args: params, blockNumber});
  if (args.action === "inspect") {
    const result = {chainId: chain.id, blockNumber, token: token.address, presale: presale.address,
      owner: await read(presale, "owner"), totalSupply: await read(token, "totalSupply"),
      fifthRound: await read(presale, "rounds", [5]), window: await read(presale, "roundWindows", [5]),
      vesting: await read(presale, "vesting"), isOpen: await read(presale, "isRoundOpen"),
      inventory: await read(token, "balanceOf", [presale.address]), tradingEnabled: await read(token, "tradingEnabled")};
    console.log(JSON.stringify(result, (_, v) => typeof v === "bigint" ? v.toString() : v, 2)); return;
  }
  const key = process.env[args.network === "base" ? "PRIVATE_KEY_ADMIN" : "SEPOLIA_PRIVATE_KEY"];
  if (!key) throw new Error("Missing administrator signing key");
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  if (getAddress(await read(presale, "owner")) !== getAddress(account.address)) throw new Error("Configured signer is not the presale owner");
  const wallet = createWalletClient({account, chain, transport: http(rpc)});
  const functionName = {bind: "setVesting", start: "startRound", pause: "pauseRound"}[args.action];
  const params = args.action === "bind" ? [getAddress(args.vesting)] : args.action === "start" ? [5, parseEther("0.75")] : [];
  const {request} = await client.simulateContract({...presale, functionName, args: params, account, blockNumber});
  const gas = await client.estimateContractGas({...request, account, blockNumber});
  const hash = await wallet.writeContract({...request, gas: gas * 12n / 10n});
  console.log(`${functionName}: ${hash}`);
  const receipt = await client.waitForTransactionReceipt({hash, confirmations: 2});
  if (receipt.status !== "success") throw new Error(`Transaction reverted: ${hash}`);
}
main().catch(error => {
  let text = error.shortMessage || error.message;
  for (const value of secrets) text = text.replaceAll(value, "[redacted]");
  console.error(text); process.exitCode = 1;
});
