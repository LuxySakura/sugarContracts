import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";

// Isolated test assets and a real instance of the original four-round presale.
// Production deployments must use PresaleV2Module and the production asset addresses.
const PresaleV2RehearsalModule = buildModule("PresaleV2RehearsalModule", (m) => {
  const admin = m.getAccount(0);
  const priceFeed = m.getParameter<string>("priceFeed");
  const sugar = m.contract("MockRestrictedSugarCoin", [admin]);
  const usdt = m.contract("MockERC20", ["Rehearsal USDT", "tUSDT", 6], {id: "USDT"});
  const usdc = m.contract("MockERC20", ["Rehearsal USDC", "tUSDC", 6], {id: "USDC"});
  const legacy = m.contract("Presale", [sugar, usdt, usdc, priceFeed]);
  return {sugar, usdt, usdc, legacy};
});

export default PresaleV2RehearsalModule;
