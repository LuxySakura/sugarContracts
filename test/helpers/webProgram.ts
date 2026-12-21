import type {HardhatViemHelpers} from "@nomicfoundation/hardhat-viem/types";
import {SWEET_PRESALE_ROUNDS} from "../../config/sweetPresale.js";
import {emptySnapshot, formalProgram} from "./formalProgram.js";

// Original fifth-round buyer has 100 pSUGAR. Leave TGE to the caller.
export async function webProgram(viem: HardhatViemHelpers) {
  const [admin, , customer, finance, publisher, community, dao, team, lp, privateSale] = await viem.getWalletClients();
  const buyer = customer.account.address, asBuyer = {account: customer.account};
  const {token, vault: proxy, receipt, usdc: cash, usdt, feed, args, setup} = await formalProgram(viem, [
    community.account.address, dao.account.address, team.account.address, lp.account.address, privateSale.account.address,
  ]);
  // Use the fixture's empty local proxy, before it has registered any rights.
  const web = await viem.deployContract("WebScheduledVesting");
  await proxy.write.upgradeToAndCall([web.address, "0x"]);
  const vault = await viem.getContractAt("WebScheduledVesting", proxy.address);
  const sale = await viem.deployContract("SugarPresale", [...args, emptySnapshot, setup, 600n, SWEET_PRESALE_ROUNDS]);
  const d = await viem.deployContract("WebDistributor", [cash.address, token.address,
    admin.account.address, finance.account.address, publisher.account.address]);
  await vault.write.setPresale([sale.address]);
  await sale.write.finalizeHistory();
  await sale.write.startRound([5, SWEET_PRESALE_ROUNDS[4].price]);
  await cash.write.mint([buyer, 75_000000n]);
  await cash.write.approve([sale.address, 75_000000n], asBuyer);
  await sale.write.buyWithUSDC([75_000000n], asBuyer);
  return {token, vault, receipt, sale, cash, usdt, feed, d};
}
