import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

const SugarVestingModule = buildModule("SugarVestingModule", (m) => {
  const admin = m.getParameter("admin", m.getAccount(0));
  const token = m.getParameter(
    "token",
    "0x0000000000000000000000000000000000000001",
  );
  const merkleRoot = m.getParameter(
    "merkleRoot",
    "0x0000000000000000000000000000000000000000000000000000000000000000",
  );
  const totalVestingAllocation = m.getParameter("totalVestingAllocation", 0n);
  const tgeTimestamp = m.getParameter("tgeTimestamp", 0n);
  const cliffDuration = m.getParameter("cliffDuration", 0n);
  const vestingDuration = m.getParameter("vestingDuration", 1n);
  const tgeUnlockBps = m.getParameter("tgeUnlockBps", 0n);

  const sugarVesting = m.contract("SugarVesting", [
    token,
    admin,
    merkleRoot,
    totalVestingAllocation,
    tgeTimestamp,
    cliffDuration,
    vestingDuration,
    tgeUnlockBps,
  ]);

  return { sugarVesting };
});

export default SugarVestingModule;
