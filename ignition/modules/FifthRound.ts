import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";
import {PRESALE_ROUNDS} from "../../config/presale.js";

// Independent fifth-round deployment. Historical holder registration is a separate, later task.
export default buildModule("FifthRoundModule", m => {
  const deployer = m.getAccount(0), admin = m.getParameter("admin", deployer);
  const reserveWallet = admin;
  const fifthCap = m.getParameter("fifthRoundCap", 50_000_000n * 10n ** 18n);
  const token = m.contract("SugarCoinV2", [m.getParameter("tokenName", "SugarCoin"),
    m.getParameter("tokenSymbol", "SUGAR"), deployer, fifthCap]);
  const presale = m.contract("PresaleV2", [token, m.getParameter<string>("usdt"), m.getParameter<string>("usdc"),
    m.getParameter<string>("priceFeed"), m.getParameter("vestingAddress", "0x0000000000000000000000000000000000000000"),
    {source: "0x0000000000000000000000000000000000000000", chainId: 0n, blockNumber: 0n, soldByRound: [0n, 0n, 0n, 0n]},
    admin, m.getParameter("maxEthPriceAge", 3600n), m.getParameter("rounds", PRESALE_ROUNDS.map(r => ({...r}))), fifthCap]);
  const authorize = m.call(token, "setTransferAgent", [presale, true]);
  const inventory = m.call(token, "transfer", [presale, fifthCap], {id: "FundFifthRound"});
  const reserve = m.call(token, "transfer", [reserveWallet, 200_000_000n * 10n ** 18n], {id: "ReserveForMigration", after: [inventory]});
  m.call(token, "transferOwnership", [admin], {after: [authorize, inventory, reserve]});
  return {token, presale};
});
