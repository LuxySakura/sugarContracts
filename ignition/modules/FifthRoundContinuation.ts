import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("FifthRoundContinuationModule", m => {
  const presale = m.contract("PresaleV2Continuation", [m.getParameter<string>("previousPresale"), m.getAccount(0)]);
  const implementation = m.contract("SugarPresaleVestingContinuation");
  return {presale, implementation};
});
