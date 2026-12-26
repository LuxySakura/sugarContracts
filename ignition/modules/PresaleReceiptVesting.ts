import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";

// Deploy escrow and its receipt only. Bind the existing sale separately after verification.
export default buildModule("PresaleReceiptVestingModule", m => {
  const vesting = m.contract("SugarPresaleVesting", [
    m.getParameter<string>("token"), m.getParameter<string>("admin"),
    m.getParameter("tgeTimestamp"), m.getParameter("cliffEndTimestamp", 0n),
    m.getParameter("vestingEndTimestamp", 0n), m.getParameter("fifthRoundCap"),
  ]);
  const receiptAddress = m.staticCall(vesting, "receiptToken");
  const receipt = m.contractAt("SugarPresaleReceipt", receiptAddress);
  return {vesting, receipt};
});
