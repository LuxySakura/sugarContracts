import {formatEther, getAddress, isAddressEqual, parseEther} from "viem";
import {PRESALE_ABI} from "../../../sugarcoin-test/config/presale-deployment.ts";
import {getRoundSaleStatus, parsePaymentAmount, quotePresaleTokens} from "../../../sugarcoin-test/lib/presale-purchase.ts";
import {getRoundVestingReads, parseRoundVestingResults} from "../../../sugarcoin-test/lib/round-vesting.ts";

const implementationSlot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

// Run webCheck separately from webSetup so the CLI supplies its unsigned public RPC client.
export async function webCheck({client, addresses: a, user, check, state, artifact}) {
  check("webMinutesNetwork", state.chainId === 84532 && client.chain.id === 84532 && await client.getChainId() === 84532);
  check("webMinutesProgram", state.types.vault === "WebScheduledVesting" && state.types.pool === "WebLockPool"
    && state.types.distributor === "WebDistributor" && isAddressEqual(a.proxy, a.vault));
  const {number, timestamp} = await client.getBlock();
  const tx = Object.values(state.transactions);
  const contracts = new Set(Object.values(a).map(address => getAddress(address)));
  const deployments = tx.filter(t => t.contractAddress).map(t => getAddress(t.contractAddress));
  // Both receipts are internal deployments. Verify their actual issuers below.
  check("webMinutesJournal", tx.length > 0 && tx.length === new Set(tx.map(t => t.hash)).size
    && [...contracts].every(address => address === getAddress(a.receipt) || address === a.rollingReceipt || deployments.includes(address))
    && tx.every(t => t.status === "success" && BigInt(t.blockNumber) <= number
      && contracts.has(getAddress(t.contractAddress ?? t.to))));
  for (const address of contracts) {
    const code = await client.getCode({address, blockNumber: number});
    if (!code || code === "0x") throw new Error("No runtime code at " + address);
  }
  check("webMinutesCode", true);
  for (const t of tx) {
    const receipt = await client.getTransactionReceipt({hash: t.hash});
    if (receipt.status !== "success" || receipt.transactionHash !== t.hash || receipt.blockNumber !== BigInt(t.blockNumber)
      || !isAddressEqual(receipt.from, state.roles[t.role])
      || !isAddressEqual(receipt.contractAddress ?? receipt.to, t.contractAddress ?? t.to)) {
      throw new Error("Unexpected receipt for " + t.hash);
    }
  }
  check("webMinutesReceipts", true);
  const slot = await client.getStorageAt({address: a.vault, slot: implementationSlot, blockNumber: number});
  check("webMinutesImplementation", !!slot && isAddressEqual("0x" + slot.slice(-40), a.implementation));

  // Use the website's five-round read order and ABI. Ignore its build-time chain selection.
  const reads = getRoundVestingReads(user, {vesting: a.vault, receipt: a.receipt, token: a.token})
    .map(({address, abi, functionName, args}) => ({address, abi, functionName, args}));
  const sale = (functionName, args = []) => ({address: a.sale, abi: PRESALE_ABI, functionName, args});
  function calls(alias, ...names) {
    const abi = artifact(state.types[alias]).abi;
    return names.map(functionName => ({address: a[alias], abi, functionName}));
  }
  const results = await client.multicall({blockNumber: number, allowFailure: true, contracts: [
    ...reads, sale("rounds", [5]), sale("isRoundOpen"), sale("currentRoundIndex"),
    sale("vesting"), sale("saleToken"), sale("usdc"), sale("usdt"), sale("priceFeed"),
    ...calls("vault", "presale", "vestingToken", "receiptToken", "tgeTimestamp", "CLIFF_SECONDS", "RELEASE_SECONDS"),
    ...calls("token", "presaleVault", "tgeTimestamp", "totalSupply", "decimals"),
    ...calls("receipt", "issuer", "decimals"), ...calls("cash", "decimals"), ...calls("usdt", "decimals"),
    ...calls("pool", "asset", "duration"), ...calls("distributor", "equity", "asset", "firstDay", "PERIOD_SECONDS"),
  ]});
  check("webMinutesReads", reads.length === 23 && results.every(r => r.status === "success"));
  const wallet = parseRoundVestingResults(results.slice(0, reads.length));
  check("webMinutesPending", wallet.rounds.length === 5 && wallet.rounds.every(r => r.schedule?.configured === false
    && r.schedule.lockStart === 0n && r.schedule.releaseStart === 0n && r.schedule.releaseEnd === 0n
    && r.allocated === 0n && r.claimed === 0n && r.claimable === 0n)
    && wallet.sugarBalance === 0n && wallet.receiptBalance === 0n && wallet.claimable === 0n);
  const [round, saleOpen, stage, vault, token, cash, usdt, feed, presale, vestingToken, receiptToken, vaultTge,
    cliffSeconds, releaseSeconds, presaleVault, tgeTimestamp, supply, decimals, issuer, receiptDecimals,
    cashDecimals, usdtDecimals, poolAsset, lockSeconds, equity, payment, firstDay, periodSeconds] =
    results.slice(reads.length).map(r => r.result);
  check("webMinutesBindings", [[vault, a.vault], [token, a.token], [cash, a.cash], [usdt, a.usdt], [feed, a.feed],
    [presale, a.sale], [vestingToken, a.token], [receiptToken, a.receipt], [presaleVault, a.vault], [issuer, a.vault],
    [poolAsset, a.token], [equity, a.token], [payment, a.cash]].every(([actual, expected]) => isAddressEqual(actual, expected))
    && decimals === 18 && receiptDecimals === 18 && cashDecimals === 6 && usdtDecimals === 6);
  check("webMinutesSale", getRoundSaleStatus(round, saleOpen, stage === 5) === "saleOpen"
    && quotePresaleTokens(parsePaymentAmount("75", "USDC"), "USDC", round[0]) === parseEther("100"));
  check("webMinutesBeforeTge", tgeTimestamp === 0n && vaultTge === 0n && supply === 0n && firstDay === 0n);
  check("webMinutesTimers", cliffSeconds === 120n && releaseSeconds === 480n && lockSeconds === 180n && periodSeconds === 240n);
  if (a.rollingSale) {
    const at = (alias,functionName,args=[]) => client.readContract({abi:artifact(state.types[alias]).abi,
      address:a[alias],functionName,args,blockNumber:number});
    const rolling = fn=>at("rollingSale",fn);
    check("webRollingLinked",await rolling("previousSale")===a.sale && await rolling("saleToken")===a.token
      && await rolling("usdc")===a.cash && await rolling("usdt")===a.usdt && await rolling("priceFeed")===a.feed
      && await rolling("receiptToken")===a.rollingReceipt && await at("rollingReceipt","issuer")===a.rollingSale);
    check("webRollingPending",await rolling("enabled") && !await rolling("isRoundOpen")
      && await rolling("totalAllocated")===0n && await rolling("CLIFF_SECONDS")===cliffSeconds
      && await rolling("RELEASE_SECONDS")===releaseSeconds && await rolling("treasury")===state.roles.admin
      && await at("token","allowance",[state.roles.admin,a.rollingSale])===BigInt(state.rollingBudget));
  }
  state.verification = {number, timestamp, successful: tx.length, deployments: deployments.length, uniqueContracts: contracts.size,
    cliffSeconds, releaseSeconds, lockSeconds, periodSeconds, tgeTimestamp, firstDay, saleOpen, stage,
    priceUsd: formatEther(round[0]), userSugar: formatEther(wallet.sugarBalance), userReceipt: formatEther(wallet.receiptBalance)};
}
