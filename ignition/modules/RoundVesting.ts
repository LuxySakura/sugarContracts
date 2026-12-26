import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";

// Bind the stable proxy address, never the implementation, to the existing presale.
export default buildModule("RoundVestingModule", m => {
  const implementation = m.contract("SugarPresaleVestingUpgradeable");
  const initialization = m.encodeFunctionCall(implementation, "initialize", [
    m.getParameter<string>("token"), m.getParameter<string>("admin"),
    m.getParameter("tgeTimestamp"), m.getParameter("fifthRoundCap"),
  ]);
  const proxy = m.contract("SugarVestingProxy", [implementation, initialization]);
  const vesting = m.contractAt("SugarPresaleVestingUpgradeable", proxy, {id: "Vesting"});
  const receipt = m.contractAt("SugarPresaleReceipt", m.staticCall(vesting, "receiptToken"));
  return {implementation, proxy, vesting, receipt};
});
