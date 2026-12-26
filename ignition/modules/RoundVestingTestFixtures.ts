import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("RoundVestingTestFixturesModule", m => {
  const source = m.contract("MockRoundHistoricalSource", [m.getParameter<string>("token"), m.getParameter<string>("vesting")]);
  const upgrade = m.contract("MockSugarVestingUpgrade");
  return {source, upgrade};
});
