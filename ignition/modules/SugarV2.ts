import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";
import {PRESALE_ROUNDS, PRESALE_VESTING} from "../../config/presale.js";

// One cap parameter drives issuance, fifth-round inventory, sale and escrow limits.
export default buildModule("SugarV2Module", (m) => {
  const deployer = m.getAccount(0);
  const admin = m.getParameter("admin", deployer);
  const fifthCap = m.getParameter("fifthRoundCap", 50_000_000n * 10n ** 18n);
  const token = m.contract("SugarCoinV2", [
    m.getParameter("tokenName", "SugarCoin"), m.getParameter("tokenSymbol", "SUGAR"), deployer, fifthCap,
  ]);
  const vesting = m.contract("SugarPresaleVesting", [token, deployer,
    m.getParameter("tgeTimestamp", PRESALE_VESTING.tgeTimestamp),
    m.getParameter("cliffEndTimestamp", PRESALE_VESTING.cliffEndTimestamp),
    m.getParameter("vestingEndTimestamp", PRESALE_VESTING.vestingEndTimestamp),
    fifthCap,
  ]);
  const migration = m.contract("SugarMigration", [m.getParameter<string>("legacyToken"), token, vesting, deployer,
    m.getParameter("legacySupplyAtSnapshot", 200_000_000n * 10n ** 18n)]);
  const snapshot = m.getParameter("legacySnapshot");
  const presale = m.contract("PresaleV2", [token, m.getParameter<string>("usdt"), m.getParameter<string>("usdc"),
    m.getParameter<string>("priceFeed"), vesting, snapshot, admin, m.getParameter("maxEthPriceAge", 3600n),
    m.getParameter("rounds", PRESALE_ROUNDS.map((round) => ({...round}))),
    fifthCap,
  ]);
  const migrationBinding = m.call(migration, "bindPresale", [presale]);
  const sources = m.call(vesting, "setSources", [presale, migration], {after: [migrationBinding]});
  const migrationAgent = m.call(token, "setTransferAgent", [migration, true], {id: "AuthorizeMigration"});
  const vestingAgent = m.call(token, "setTransferAgent", [vesting, true], {id: "AuthorizeVesting"});
  const reserve = m.call(token, "transfer", [migration, 200_000_000n * 10n ** 18n], {id: "FundMigration"});
  const inventory = m.call(token, "transfer", [presale, fifthCap], {id: "FundFifthRound"});
  m.call(token, "transferOwnership", [admin], {after: [reserve, inventory, migrationAgent, vestingAgent]});
  m.call(migration, "transferOwnership", [admin], {after: [sources]});
  m.call(vesting, "transferOwnership", [admin], {after: [sources]});
  return {token, migration, presale, vesting};
});
