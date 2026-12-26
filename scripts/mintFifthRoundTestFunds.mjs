import {readFileSync} from "node:fs";
import dotenv from "dotenv";
import {createPublicClient, createWalletClient, getAddress, http, parseAbi, parseUnits} from "viem";
import {privateKeyToAccount} from "viem/accounts";
import {baseSepolia} from "viem/chains";

dotenv.config({quiet: true});
async function main() {
  const args = process.argv.slice(2).filter(s => s !== "--");
  if (!args[0]) throw new Error("Usage: pnpm run faucet:fifth-round YOUR_WALLET [AMOUNT_PER_STABLECOIN=10000]");
  const to = getAddress(args[0]), amount = parseUnits(args[1] || "10000", 6);
  if (amount <= 0n) throw new Error("Amount must be positive");
  const rpc = process.env.BASE_SEPOLIA_RPC_URL || "https://sepolia.base.org";
  const client = createPublicClient({chain: baseSepolia, transport: http(rpc)});
  if (await client.getChainId() !== 84532) throw new Error("Testnet faucet only supports Base Sepolia");
  const key = process.env.SEPOLIA_PRIVATE_KEY;
  if (!key) throw new Error("Missing SEPOLIA_PRIVATE_KEY to pay testnet gas");
  const account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  const wallet = createWalletClient({account, chain: baseSepolia, transport: http(rpc)});
  const config = JSON.parse(readFileSync("docs/frontend/fifth-round.base-sepolia.json", "utf8"));
  const abi = parseAbi(["function mint(address to,uint256 amount)"]);
  for (const symbol of ["usdt", "usdc"]) {
    const {request} = await client.simulateContract({address: getAddress(config[symbol]), abi, functionName: "mint", args: [to, amount], account});
    const hash = await wallet.writeContract(request);
    const receipt = await client.waitForTransactionReceipt({hash, confirmations: 2});
    if (receipt.status !== "success") throw new Error(`Mint reverted: ${hash}`);
    console.log(`${symbol.toUpperCase()} -> ${to}: ${hash}`);
  }
}
main().catch(error => {
  let text = error.shortMessage || error.message;
  for (const secret of [process.env.SEPOLIA_PRIVATE_KEY, process.env.BASE_SEPOLIA_RPC_URL].filter(Boolean)) text = text.replaceAll(secret, "[redacted]");
  console.error(text); process.exitCode = 1;
});
