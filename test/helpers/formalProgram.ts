import type {HardhatViemHelpers} from "@nomicfoundation/hardhat-viem/types";
import {encodeFunctionData, zeroAddress, type Address} from "viem";
import {SWEET_PRESALE_ROUNDS, SWEET_ROUND_CAP} from "../../config/sweetPresale.js";
import {DEFAULT_DIVIDEND_ASSET} from "../../config/quarterlySettlement.js";

export type GrantWallets = readonly [Address, Address, Address, Address, Address];
export const emptySnapshot = {source: zeroAddress, chainId: 0n, blockNumber: 0n, soldByRound: [0n, 0n, 0n, 0n]} as const;

export async function formalProgram(viem: HardhatViemHelpers, wallets: GrantWallets, privateCliff = 9, privateTerm = 21) {
  const [admin, registrar] = await viem.getWalletClients();
  const owner = admin.account.address;
  const token = await viem.deployContract("SugarFixedSupply", [owner, wallets, privateCliff, privateTerm]);
  const impl = await viem.deployContract("SugarScheduledVesting");
  const init = encodeFunctionData({abi: impl.abi, functionName: "initialize",
    args: [token.address, owner, 0n, SWEET_ROUND_CAP]});
  const proxy = await viem.deployContract("SugarVestingProxy", [impl.address, init]);
  const vault = await viem.getContractAt("SugarScheduledVesting", proxy.address);
  await token.write.bindPresaleVault([vault.address]);
  const receipt = await viem.getContractAt("SugarPresaleReceipt", await vault.read.receiptToken());
  const usdt = await viem.deployContract("MockERC20", ["Test USDT", "USDT", 6]);
  const usdc = await viem.deployContract("MockERC20", ["Test USDC", DEFAULT_DIVIDEND_ASSET.symbol, DEFAULT_DIVIDEND_ASSET.decimals]);
  const feed = await viem.deployContract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const args = [token.address, usdt.address, usdc.address, feed.address, vault.address] as const;
  const setup = {admin: owner, registrar: registrar.account.address, previousFifth: zeroAddress};
  return {token, vault, receipt, usdt, usdc, feed, args, setup};
}

// Even the fixtures without buyers use the real sale and its final reconciliation.
export async function readyToLaunch(viem: HardhatViemHelpers, wallets: GrantWallets) {
  const program = await formalProgram(viem, wallets);
  const sale = await viem.deployContract("SugarPresale",
    [...program.args, emptySnapshot, program.setup, 3600n, SWEET_PRESALE_ROUNDS]);
  await program.vault.write.setPresale([sale.address]);
  await sale.write.finalizeHistory();
  await sale.write.closeSale();
  return {...program, sale};
}
