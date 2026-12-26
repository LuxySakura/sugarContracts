import {buildModule} from "@nomicfoundation/hardhat-ignition/modules";
import {PRESALE_ROUNDS} from "../../config/presale.js";

export default buildModule("FifthRoundContinuationRehearsal", m => {
  const admin = m.getAccount(0);
  const cap = m.getParameter("cap", 10n * 10n ** 18n);
  const cutoff = m.getParameter<bigint>("cutoff");
  const token = m.contract("SugarCoinV2", ["Rehearsal SugarCoin", "SUGAR", admin, cap]);
  const usdt = m.contract("MockERC20", ["Rehearsal USDT", "USDT", 6], {id: "USDT"});
  const usdc = m.contract("MockERC20", ["Rehearsal USDC", "USDC", 6], {id: "USDC"});
  const feed = m.contract("MockV3Aggregator", [8, 3000n * 10n ** 8n]);
  const implementation = m.contract("SugarPresaleVestingUpgradeable");
  const init = m.encodeFunctionCall(implementation, "initialize", [token, admin, cutoff, cap]);
  const proxy = m.contract("SugarVestingProxy", [implementation, init]);
  const vault = m.contractAt("SugarPresaleVestingUpgradeable", proxy, {id: "Vesting"});
  const receipt = m.contractAt("SugarPresaleReceipt", m.staticCall(vault, "receiptToken"));
  const rounds = m.getParameter("rounds", PRESALE_ROUNDS.map(round => ({...round})));
  const emptySnapshot = {source: "0x0000000000000000000000000000000000000000", chainId: 0n, blockNumber: 0n,
    soldByRound: [0n, 0n, 0n, 0n]};
  const previous = m.contract("PresaleV2", [token, usdt, usdc, feed, emptySnapshot.source, emptySnapshot, admin, 3600n, rounds, cap]);
  const bound = m.call(previous, "setVesting", [proxy]);
  const next = m.contract("PresaleV2Continuation", [previous, admin], {after: [bound]});
  const upgrade = m.contract("SugarPresaleVestingContinuation");
  return {token, usdt, usdc, feed, proxy, vault, receipt, previous, next, upgrade};
});
