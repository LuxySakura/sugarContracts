import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";
import {PRESALE_VESTING} from "../../config/presale.js";

// Testnet integration fixture only. The production FifthRound module keeps escrow optional.
export default buildModule("FifthRoundTestReceiverModule", m => {
  const admin = m.getAccount(0);
  const token = m.contractAt("SugarCoinV2", m.getParameter<string>("token"));
  const presale = m.contractAt("PresaleV2", m.getParameter<string>("presale"));
  const receiver = m.contract("PresaleVesting", [token, admin,
    m.getParameter("tgeTimestamp", PRESALE_VESTING.tgeTimestamp),
    m.getParameter("cliffEndTimestamp", PRESALE_VESTING.cliffEndTimestamp),
    m.getParameter("vestingEndTimestamp", PRESALE_VESTING.vestingEndTimestamp)]);
  const saleBinding = m.call(presale, "setVesting", [receiver]);
  const receiverBinding = m.call(receiver, "setPresale", [presale], {after: [saleBinding]});
  const authorize = m.call(token, "setTransferAgent", [receiver, true]);
  m.call(presale, "startRound", [5, 750_000_000_000_000_000n], {after: [receiverBinding, authorize]});
  return {receiver};
});
