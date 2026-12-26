import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

const SugarCoinModule = buildModule("SugarCoinModule", (m) => {
  const deployer = m.getAccount(0);
  const tokenName = m.getParameter("tokenName", "SugarCoin");
  const tokenSymbol = m.getParameter("tokenSymbol", "SUGAR");
  const initialSupplyTokens = m.getParameter("initialSupplyTokens", 2000000000n);

  const sugarCoin = m.contract("SugarCoin", [
    deployer,
    tokenName,
    tokenSymbol,
    initialSupplyTokens,
  ]);

  return { sugarCoin };
});

export default SugarCoinModule;
