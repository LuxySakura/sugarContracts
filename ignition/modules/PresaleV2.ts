import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";
import {PRESALE_ROUNDS, PRESALE_VESTING} from "../../config/presale.js";

const PresaleV2Module = buildModule("PresaleV2Module", (m) => {
  const deployer = m.getAccount(0);
  const admin = m.getParameter("admin", deployer);
  const saleToken = m.getParameter<string>("saleToken");
  const usdt = m.getParameter<string>("usdt");
  const usdc = m.getParameter<string>("usdc");
  const priceFeed = m.getParameter<string>("priceFeed");
  const legacySnapshot = m.getParameter("legacySnapshot", {
    source: "0x0000000000000000000000000000000000000000",
    chainId: 0n, blockNumber: 0n, soldByRound: [0n, 0n, 0n, 0n],
  });
  const maxEthPriceAge = m.getParameter("maxEthPriceAge", 3600n);
  const rounds = m.getParameter("rounds", PRESALE_ROUNDS.map((round) => ({...round})));

  const vesting = m.contract("PresaleVesting", [
    saleToken,
    deployer,
    m.getParameter("tgeTimestamp", PRESALE_VESTING.tgeTimestamp),
    m.getParameter("cliffEndTimestamp", PRESALE_VESTING.cliffEndTimestamp),
    m.getParameter("vestingEndTimestamp", PRESALE_VESTING.vestingEndTimestamp),
  ]);
  const presale = m.contract("PresaleV2", [
    saleToken, usdt, usdc, priceFeed, vesting, legacySnapshot, admin, maxEthPriceAge, rounds, 50_000_000n * 10n ** 18n,
  ]);
  // Bind fixed-block provenance; the old presale and its owner are never called.
  const binding = m.call(vesting, "setPresale", [presale]);
  m.call(vesting, "transferOwnership", [admin], {after: [binding]});

  // Historical custody migration/imports, funding and activation are administrator actions.
  return {presale, vesting};
});

export default PresaleV2Module;
