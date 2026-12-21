import {encodeFunctionData, getAddress, parseEther, zeroAddress} from "viem";
import {beneficiaryPoints} from "../../config/beneficiaryPoints.ts";
import {PRESALE_ROUNDS} from "../../config/presale.ts";
import {preparePresaleBook,readPresaleEvidence} from "../preparePresaleBook.ts";

const unit = 10n**18n, roundCap = 50_000_000n*unit;
const rounds = [...PRESALE_ROUNDS.slice(0,4),{price:PRESALE_ROUNDS[4].price,startTime:0n,endTime:0n}];
const empty = {source:zeroAddress,chainId:0n,blockNumber:0n,soldByRound:[0n,0n,0n,0n]};
const total = parseEther("222.25");

async function deployTestAssets({deploy}) {
  await deploy("cash","MockERC20",["Test USDC","USDC",6]);
  await deploy("usdt","MockERC20",["Test USDT","USDT",6]);
  await deploy("feed","MockV3Aggregator",[8,3000n*10n**8n]);
}

async function deployProgram(ctx,impl,pool,distribution,duration,standard=false) {
  const {deploy,send,admin,finance,publisher,addresses,check,read,artifact,wallets,bind} = ctx;
  const alias = n => standard ? "std"+n[0].toUpperCase()+n.slice(1) : n;
  const token = await deploy(alias("token"),"SugarFixedSupply",[admin,wallets,9,21]);
  const implementation = await deploy(alias("implementation"),impl);
  const init = encodeFunctionData({abi:artifact(impl).abi,functionName:"initialize",args:[token,admin,0n,roundCap]});
  const proxy = await deploy(alias("proxy"),"SugarVestingProxy",[implementation,init]);
  bind(alias("vault"),impl,proxy);
  await send(alias("bindVault"),alias("token"),"bindPresaleVault",[proxy]);
  const receipt = await read(alias("vault"),"receiptToken");
  bind(alias("receipt"),"SugarPresaleReceipt",receipt);
  check(alias("binding"),await read(alias("token"),"presaleVault")===proxy && receipt!==zeroAddress);
  await deploy(alias("pool"),pool,[token]);
  await deploy(alias("distributor"),distribution,[addresses.cash,token,admin,finance,publisher]);
  check(alias("lockDuration"),await read(alias("pool"),"duration")===duration);
}

export async function setup(ctx) {
  const {deploy,user,admin,operator,finance,addresses:a} = ctx;
  await deployTestAssets(ctx);
  for (const [v,alias] of ["original","fifth","continuation"].entries())
    await deploy(alias,"SweetHistoricalFixture",[v,user]);
  await deployProgram(ctx,"SugarScheduledVesting","SugarOfficialLockPool","QuarterlyDividendDistributor",180n*86400n,true);
  await deployProgram(ctx,"RehearsalScheduledVesting","RehearsalLockPool","RehearsalDistributor",30n);
  await deploy("financeBook","FinancingBatches",[a.cash,500_000000n,admin,operator,finance]);
}

// This deployment must remain at the open, undated presale until web testers buy.
export async function webSetup(ctx) {
  const {deploy,send,admin,operator,addresses:a,check,read,reject} = ctx;
  await deployTestAssets(ctx);
  await deployProgram(ctx,"WebScheduledVesting","WebLockPool","WebDistributor",180n);
  const sale = await deploy("sale","SugarPresale",[a.token,a.usdt,a.cash,a.feed,a.vault,empty,
    {admin,registrar:operator,previousFifth:zeroAddress},3600n,rounds]);
  await send("bindSale","vault","setPresale",[sale]);
  await send("finalizeHistory","sale","finalizeHistory");
  await send("openSale","sale","startRound",[5,rounds[4].price]);
  check("webPresaleOpen",await read("sale","isRoundOpen") && await read("token","tgeTimestamp")===0n);
  await reject("noPrematureIssue","token","confirmTge");
  await reject("noPrematureDividend","distributor","scheduleOpening",[0n]);
  await reject("noPrematureClaim","vault","claim",[],"user");
}

// Only reusable test equity, with a finite allowance. No TGE or issuance here.
export async function webRolling({addresses:a,admin,deploy,send,bind,read,check,reject,state}) {
  check("rollingSetup",state.stages.includes("webSetup") && state.types.vault==="WebScheduledVesting"
    && await read("token","allocationWallets",[1n])===admin && await read("token","tgeTimestamp")===0n
    && await read("sale","isRoundOpen") && await read("vault","presale")===a.sale);
  const sale = await deploy("rollingSale","WebRollingPresale",[a.sale]);
  const receipt = bind("rollingReceipt","SugarPresaleReceipt",await read("rollingSale","receiptToken"));
  check("rollingBindings",receipt!==a.receipt && await read("rollingReceipt","issuer")===sale
    && await read("rollingSale","previousSale")===a.sale && await read("rollingSale","treasury")===admin
    && await read("rollingSale","saleToken")===a.token && await read("rollingSale","owner")===admin);
  const budget = 100_000n * unit;
  await send("webRollingBudget","token","approve",[sale,budget]);
  state.rollingBudget = String(budget);
  check("rollingPreLaunch",await read("token","allowance",[admin,sale])===budget
    && await read("rollingSale","available")===0n && await read("rollingSale","enabled")
    && await read("token","totalSupply")===0n && await read("sale","isRoundOpen"));
  await reject("rollingEarly","rollingSale","buyWithUSDC",[75_000000n],"user");
  await reject("rollingAdmin","rollingSale","setEnabled",[false],"user");
}

// Operator-only follow-up actions. Never invoked by setup or read-only checks.
export async function webLaunch({send,read,check,state}) {
  check("webLaunchReady",state.stages.includes("webSetup") && state.types.vault==="WebScheduledVesting"
    && await read("vault","totalAllocated")>0n && await read("sale","pendingCount")===0n);
  await send("webClose","sale","closeSale");
  await send("webTge","token","confirmTge");
  const tge = await read("token","tgeTimestamp");
  const [start,cliff,end,on] = await read("vault","roundSchedules",[5]);
  check("webSchedule",on && tge>0n && start===tge && cliff===tge+120n && end===tge+600n);
  if (state.stages.includes("webRolling")) {
    check("webRollingLive",!await read("sale","isRoundOpen") && await read("rollingSale","isRoundOpen"));
  }
}

export async function webOpen({send,read,check,state}) {
  check("webDividendReady",state.stages.includes("webLaunch") && state.types.distributor==="WebDistributor");
  await send("webFirstPeriod","distributor","scheduleOpening",[0n]);
  const first = await read("distributor","firstDay");
  check("webFirstPeriod",first>0n && await read("distributor","nextEnd")===first+240n);
}

async function saleProgram(ctx,std,book) {
  const {deploy,send,addresses:a,admin,operator,user,read,done,check,reject,id,finance} = ctx;
  const sale = std ? "stdSale" : "sale", vault = std ? "stdVault" : "vault";
  const token = std ? "stdToken" : "token", receipt = std ? "stdReceipt" : "receipt";
  const address = await deploy(sale,"SugarPresale",[a[token],a.usdt,a.cash,a.feed,a[vault],book?.legacySnapshot ?? empty,
    {admin,registrar:operator,previousFifth:std ? zeroAddress : a.continuation},3600n,rounds]);
  await send(sale+"Bind",vault,"setPresale",[address]);
  if (book) {
    const source = await deploy("book","HistoricalPresaleAdapter",[admin,finance,a[vault],book.snapshotBlock,book.totals]);
    await send("registerHistory","book","registerRows",[book.rows]);
    if (!done("sealHistory")) {
      await reject("duplicateOrder","book","registerRows",[[book.rows[0]]]);
      await reject("secondReviewer","book","sealSnapshot");
    }
    await send("sealHistory","book","sealSnapshot",[],"finance");
    await send("bindHistory",vault,"setHistoricalSource",[source]);
    if (!done("loadHistory")) await reject("noPartialOpening",sale,"finalizeHistory");
    await send("loadHistory","book","loadBatch",[book.keys],"operator");
    await send("replayHistory","book","loadBatch",[book.keys],"operator");
    if (!done(sale+"Purchase")) check("deduplicated",await read("book","outstanding")===0n
      && await read(receipt,"balanceOf",[user])===parseEther("112.25"));
  }
  await send(sale+"Finalize",sale,"finalizeHistory");
  const params = [5,rounds[4].price];
  await reject(sale+"AdminOnly",sale,"startRound",params,"user");
  await send(sale+"Start",sale,"startRound",params);
  if (!done(sale+"Pause")) check(sale+"Open",await read(sale,"isRoundOpen"));
  await send(sale+"Pause",sale,"pauseRound");
  if (!done(sale+"Resume")) {
    check(sale+"Paused",!await read(sale,"isRoundOpen"));
    await reject(sale+"PauseBlocksBuy",sale,"buyWithUSDC",[75_000000n],"user");
  }
  await send(sale+"Resume",sale,"startRound",params);
  check(sale+"Reopened",await read(sale,"isRoundOpen") && (await read(sale,"roundWindows",[5])).every(v => v===0n));
  await send(sale+"Cash","cash","mint",[user,75_000000n]);
  await send(sale+"Allowance","cash","approve",[address,75_000000n],"user");
  await send(sale+"Purchase",sale,"buyWithUSDC",[75_000000n],"user");
  if (!std) {
    const order = {businessId:id("sim-new-order"),paymentRef:id("sim-new-payment"),beneficiary:user,usd6:7_500000n};
    await send("submitCash",sale,"proposeOffline",[order],"operator");
    if (!done("approveCash")) await reject("pendingCashHoldsClose",sale,"closeSale");
    await send("approveCash",sale,"approveOffline",[order]);
    await reject("cashNotTwice",sale,"proposeOffline",[order],"operator");
  }
  const expected = std ? 100n*unit : total;
  check(sale+"BackedByReceipts",await read(receipt,"balanceOf",[user])===expected
    && await read(sale,"totalTokensSold")===expected && await read(vault,"totalAllocated")===expected
    && await read("cash","balanceOf",[address])===75_000000n);
  check(sale+"Pending",await read(token,"totalSupply")===0n && await read(vault,"tgeTimestamp")===0n
    && await read(vault,"claimableAmount",[user])===0n);
  await reject(sale+"NoEarlyTge",token,"confirmTge");
  await reject(sale+"NoEarlyClaim",vault,"claim",[],"user");
}
export async function standard(ctx) {
  await saleProgram(ctx,true);
}
export async function historical(ctx) {
  const {client,state,addresses:a,id,user,check} = ctx;
  const input = await readPresaleEvidence(client,{original:a.original,fifthSources:[a.fifth,a.continuation],
    fromBlock:BigInt(state.transactions["deploy-original"].blockNumber),
    blockNumber:BigInt(state.transactions["deploy-continuation"].blockNumber),
    cash:[{businessId:id("sim-legacy-order"),paymentRef:id("sim-legacy-payment"),beneficiary:user,round:3,amountTokens:"2.25"}]});
  const book = preparePresaleBook(input);
  state.history = book;
  check("multipleSources",book.keys.length===3 && book.rows.length===4 && book.onlineTotals[0]===10n*unit
    && book.totals[2]===parseEther("2.25") && book.onlineTotals[4]===100n*unit);
  await saleProgram(ctx,false,book);
}
export async function launch(ctx) {
  const {send,read,reject,check,addresses,admin,state} = ctx;
  check("rehearsalOnly",state.stages.includes("import") && addresses.token!==addresses.stdToken
    && state.types.vault==="RehearsalScheduledVesting");
  await send("permanentClose","sale","closeSale");
  await reject("cannotReopen","sale","startRound",[5,rounds[4].price]);
  await send("confirmedTge","token","confirmTge");
  const tge = await read("token","tgeTimestamp");
  state.launch = {tge,unsold:250_000_000n*unit-total,sold:total,initial:2_000_000_000n*unit};
  check("issuance",tge>0n && await read("token","totalSupply")===state.launch.initial
    && await read("token","balanceOf",[addresses.vault])===total
    && await read("token","balanceOf",[admin])===360_000_000n*unit+state.launch.unsold);
  const schedules = await Promise.all([1,2,3,4,5].map(i=>read("vault","roundSchedules",[i])));
  check("sameTge",schedules.every(([t,c,e,on])=>on && t===tge && c===tge+30n && e===tge+90n));
  await reject("onlyOneLaunch","token","confirmTge");
}

// The capital stage only rehearses LP custody.
export async function capital(ctx) {
  const {admin,read,send,deploy,check,reject,state,client} = ctx;
  check("capitalAfterSettlement",state.stages.includes("claims") && state.stages.includes("governance"));
  const lp = await deploy("mockLp","MockERC20",["Test LP","tLP",18]);
  const lock = await deploy("lpLock","SugarLiquidityLock",[lp,admin]);
  await send("lpMint","mockLp","mint",[admin,100n*unit]);
  await send("lpPermit","mockLp","approve",[lock,100n*unit]);
  await send("lpDeposit","lpLock","lock",[100n*unit]);
  const deposited = await client.getBlock({blockNumber:BigInt(state.transactions.lpDeposit.blockNumber)});
  const unlockAt = await read("lpLock","unlockAt");
  state.liquidity = {deposited:deposited.timestamp,unlockAt};
  const anniversary = new Date(Number(deposited.timestamp)*1000);
  const month = anniversary.getUTCMonth();
  anniversary.setUTCFullYear(anniversary.getUTCFullYear()+1);
  if (anniversary.getUTCMonth()!==month) anniversary.setUTCDate(0);
  check("lpHeld",await read("mockLp","balanceOf",[lock])===100n*unit &&
    unlockAt===BigInt(anniversary.getTime()/1000));
  await reject("lpTooSoon","lpLock","release");
}

export async function verify({client,state,check,addresses:a,user,admin,read,reject,id}) {
  const {number,timestamp} = await client.getBlock();
  const entries = Object.entries(state.transactions);
  const contracts = [...new Set(Object.values(a))];
  const last = Math.max(...entries.map(([,t])=>t.blockNumber));
  check("completeStages",["standard","import","launch","claims","website","governance","goods","finance","capital"]
    .every(s=>state.stages.includes(s)));
  check("confirmedReceipts",number>BigInt(last) && entries.every(([,t])=>t.status==="success")
    && entries.length===new Set(entries.map(([,t])=>t.hash)).size);
  const all = async (list,fn) => {
    for(let i=0;i<list.length;i+=5) await Promise.all(list.slice(i,i+5).map(fn));
  };
  await all(entries,async ([label,t]) => {
    const receipt = await client.getTransactionReceipt({hash:t.hash});
    if (receipt.status!=="success" || receipt.blockNumber!==BigInt(t.blockNumber)
      || getAddress(receipt.from)!==state.roles[t.role]
      || getAddress(receipt.contractAddress ?? receipt.to)!==(t.contractAddress ?? t.to))
      throw new Error("Receipt changed for " + label);
  });
  check("receiptsReconciled",true);
  await all(contracts,async address => {
    if (!(await client.getCode({address,blockNumber:number}))) throw new Error("Missing runtime " + address);
  });
  check("codeOnChain",true);
  // Reconcile wallet balances with the actual claim block rather than relying
  // on the order in which the transaction log was written.
  const block = BigInt(state.transactions.pointsPresaleClaim.blockNumber);
  check("claimDelta",await read("receipt","balanceOf",[user],block-1n)===total
    && await read("token","balanceOf",[user],block)===total
    && await read("receipt","totalSupply",[],block)===0n
    && await read("vault","outstandingObligation")===0n && await read("token","balanceOf",[a.vault])===0n);
  check("standardStillUndated",await read("stdSale","isRoundOpen") && await read("stdToken","tgeTimestamp")===0n
    && await read("stdVault","tgeTimestamp")===0n && await read("stdToken","totalSupply")===0n
    && await read("stdReceipt","balanceOf",[user])===100n*unit && await read("stdPool","duration")===180n*86400n);
  // Reconcile the buyback at execution, independent of any later treasury transfers.
  const burnBlock = BigInt(state.transactions.govExecute.blockNumber);
  check("postBurnSupply",await read("token","totalSupply",[],burnBlock)===2_000_000_000n*unit-60n*unit
    && await read("token","balanceOf",[admin],burnBlock)===610_000_000n*unit-total-60n*unit
    && await read("token","balanceOf",[user])===total);
  await reject("earlyWithdrawal","pool","withdraw",[1n],"user",BigInt(state.transactions.pointsStake.blockNumber));
  check("lockEnforced",state.rejections.earlyWithdrawal==="Lock has not expired");
  const batch = id("financeFastMain-batch-v1"), small = id("financeFastSmall-batch-v1");
  const fundedBlock = BigInt(state.transactions.financeFastFund.blockNumber);
  const [, ,opens,closes,start,maturity] = await read("financeFastBook","terms",[batch]);
  state.financing = {batch,small,opens,closes,start,maturity};
  await reject("beforeMaturity","financeFastBook","claim",[batch],"user",fundedBlock);
  await reject("paidAlready","financeFastBook","claim",[batch],"user");
  await reject("refundedAlready","financeFastBook","refund",[small],"user");
  await reject("duplicateAcceptance","goodsController","acceptProposal",[1n,2n],"user");
  check("businessReverts",state.rejections.beforeMaturity==="Nothing payable"
    && state.rejections.paidAlready==="Nothing payable" && state.rejections.refundedAlready==="Refund unavailable"
    && state.rejections.duplicateAcceptance==="Invalid acceptance");
  for(const key of ["pointsQ1","pointsQ2"]) {
    const {samples,settlement:s} = state.pointsReport[key];
    // Map the four accelerated sample slots to the four UTC slots of a
    // synthetic day for a cross-check with the production calculator.
    const points = beneficiaryPoints(user,[admin,...contracts],0n,86400n,samples.map((row,i)=>({
      timestamp:BigInt(i)*21600n,direct:BigInt(row.direct),directEligible:true,
      allocated:BigInt(row.allocated),claimed:BigInt(row.claimed),receipt:BigInt(row.receipt),
      positions:BigInt(row.locked)>0n ? [{id:1n,beneficiary:user,amount:BigInt(row.locked),withdrawn:false}] : [],
    })));
    check(key+"Calculator",points.basePoints===BigInt(s.basePoints) && points.rewardPoints===BigInt(s.rewardPoints));
    const [, ,paid,unpaid,held] = await read("distributor","disclosure",[BigInt(s.starts)],number);
    const expected = BigInt(s.baseAllocated)+BigInt(s.rewardAllocated);
    check(key+"Reconciled",paid===expected && !unpaid && held===BigInt(s.fundedCash)-expected);
  }
  const payouts = [["financeFastClaim",365_050000n],["financeFastRefund",10_000000n]];
  for (const [name,amount] of payouts) {
    const at = BigInt(state.transactions[name].blockNumber);
    check(name+"Delta",await read("cash","balanceOf",[user],at)-await read("cash","balanceOf",[user],at-1n)===amount);
  }
  const fees = {};
  for (const [,r] of entries) fees[r.role]=(fees[r.role]??0n)+BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice)+BigInt(r.l1Fee??0);
  const deployments = entries.filter(([,t])=>t.contractAddress);
  check("isolatedTargets",entries.every(([,t])=>contracts.includes(getAddress(t.contractAddress||t.to))));
  state.verification = {number,timestamp,lastTransactionBlock:last,successful:entries.length,deployments:deployments.length,
    uniqueContracts:contracts.length,receiptFeeWei:fees,checks:Object.keys(state.checks).length,
    simulatedReverts:Object.keys(state.rejections).length,
    lockedThroughSecondPeriod:BigInt(state.pointsReport.pointsQ2.settlement.rewardPoints)===40n*unit};
}
