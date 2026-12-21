import {encodeFunctionData, formatEther, isAddressEqual, parseEther} from "viem";
import {PRESALE_ABI} from "../../../sugarcoin-test/config/presale-deployment.ts";
import {ROUND_VESTING_ABI, ROUND_VESTING_CHAIN} from "../../../sugarcoin-test/config/round-vesting.ts";
import {getPresaleClaimAvailability, getPresaleReleaseSummary, getRoundStatus, getRoundVestingReads,
  parseRoundVestingResults} from "../../../sugarcoin-test/lib/round-vesting.ts";
import {getPresaleReleasePhases} from "../../../sugarcoin-test/lib/presale-release-phases.ts";
import {getRoundSaleStats, getRoundSaleStatus, parsePaymentAmount, quotePresaleTokens}
  from "../../../sugarcoin-test/lib/presale-purchase.ts";

// This adapter exercises the sibling site's read models. It never selects an
// RPC, loads credentials, starts Next.js or calls the site's write helpers.
export async function website({client, addresses, user, check, state}) {
  if (client.chain?.id !== 84532 || await client.getChainId() !== 84532) throw new Error("Base Sepolia only");
  const {number, timestamp} = await client.getBlock();

  async function inspect(label, sale, vesting, receipt, token, expected, launched) {
    const reads = getRoundVestingReads(user, {vesting, receipt, token});
    // The website obtains chainId from its build environment. Here the supplied
    // Sepolia client is the sole transport.
    const contracts = reads.map(({address, abi, functionName, args}) => ({address, abi, functionName, args}));
    const market = {address: sale, abi: PRESALE_ABI};
    const results = await client.multicall({blockNumber: number, allowFailure: true, contracts: [
      ...contracts,
      {...market, functionName: "rounds", args: [5]},
      {...market, functionName: "isRoundOpen"},
      {...market, functionName: "currentRoundIndex"},
      {...market, functionName: "vesting"},
      {...market, functionName: "saleToken"},
      {address: vesting, abi: ROUND_VESTING_ABI, functionName: "receiptToken"},
    ]});
    check(label + "Reads", reads.length === 23 && results.length === 29 && results.every(r => r.status === "success"));
    const [round, open, stage, escrow, asset, receiptToken] = results.slice(reads.length).map(r => r.result);
    check(label + "Bindings", isAddressEqual(vesting, escrow) && isAddressEqual(token, asset)
      && isAddressEqual(receiptToken, receipt));
    const wallet = parseRoundVestingResults(results.slice(0, reads.length));
    const {rounds, receiptBalance, sugarBalance, claimable} = wallet;
    const allocated = rounds.reduce((sum, row) => sum + row.allocated, 0n);
    const claimed = rounds.reduce((sum, row) => sum + row.claimed, 0n);
    const summary = getPresaleReleaseSummary(rounds, timestamp);
    const availability = getPresaleClaimAvailability(claimable, summary);
    const phases = getPresaleReleasePhases(rounds, timestamp);
    const saleStatus = getRoundSaleStatus(round, open, stage === 5);
    const quote = quotePresaleTokens(parsePaymentAmount("75", "USDC"), "USDC", round[0]);
    check(label + "Price", quote === parseEther("100") && stage === 5);
    check(label + "Receipts", allocated === parseEther(expected) && claimed === (launched ? allocated : 0n)
      && receiptBalance === allocated - claimed && claimable === 0n);
    check(label + "ClaimState", !summary.incomplete && availability === (launched ? "empty" : "pending")
      && phases.status === (launched ? "scheduled" : "pending") && !phases.nextPhase);
    check(label + "SaleState", launched ? saleStatus === "saleClosed" :
      saleStatus === "saleOpen" && sugarBalance === 0n && round[1] >= allocated);
    return {sale, vesting, receipt, token, saleStatus, priceUsd: formatEther(round[0]),
      sold: formatEther(round[1]), remaining: formatEther(getRoundSaleStats(round).remaining),
      quoteFor75USDC: formatEther(quote), allocated: formatEther(allocated), claimed: formatEther(claimed),
      receiptBalance: formatEther(receiptBalance), sugarBalance: formatEther(sugarBalance),
      claimable: formatEther(claimable), availability, phaseStatus: phases.status,
      rounds: rounds.map(row => ({round: row.round, allocated: formatEther(row.allocated),
        claimed: formatEther(row.claimed), status: getRoundStatus(row.schedule, timestamp)}))};
  }

  const a = addresses;
  const tx = await client.getTransaction({hash:state.transactions.pointsPresaleClaim.hash});
  check("webClaimCall",isAddressEqual(tx.to,a.vault) && isAddressEqual(tx.from,user)
    && tx.input===encodeFunctionData({abi:ROUND_VESTING_ABI,functionName:"claim",args:[]}));
  const timeline = [];
  const contracts = getRoundVestingReads(user,{vesting:a.vault,receipt:a.receipt,token:a.token})
    .map(({address,abi,functionName,args})=>({address,abi,functionName,args}));
  for(const [blockNumber,expected] of [
    [BigInt(state.transactions.confirmedTge.blockNumber),"tooEarly"],
    [BigInt(state.pointsReport.pointsQ1.samples[0].block),"ready"],
    [tx.blockNumber-1n,"ready"],[tx.blockNumber,"empty"],
  ]) {
    const block = await client.getBlock({blockNumber});
    const results = await client.multicall({contracts,blockNumber,allowFailure:true});
    const wallet = parseRoundVestingResults(results);
    const summary = getPresaleReleaseSummary(wallet.rounds,block.timestamp);
    const status = getPresaleClaimAvailability(wallet.claimable,summary);
    check("webClaimState"+blockNumber,results.every(r=>r.status==="success") && !summary.incomplete && status===expected);
    timeline.push({blockNumber,status,claimable:formatEther(wallet.claimable)});
  }
  check("webFullAmount",timeline[2].claimable==="222.25" && timeline[3].claimable==="0");
  state.website = {
    timeline,
    mode: "read-only sibling TypeScript with explicit test addresses", chainId: client.chain.id,
    websiteBuildChainId: ROUND_VESTING_CHAIN.id, block: number.toString(), timestamp: timestamp.toString(),
    rehearsal: await inspect("webRehearsal", a.sale, a.vault, a.receipt, a.token, "222.25", true),
    standard: await inspect("webStandard", a.stdSale, a.stdVault, a.stdReceipt, a.stdToken, "100", false),
  };
}
