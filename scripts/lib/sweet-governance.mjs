import {encodeFunctionData, parseAbi, zeroHash} from "viem";

const treasuryAbi = parseAbi([
  "function buyAndBurn(bytes32 id, address seller, uint256 amount, uint256 cost, uint64 expires)",
]);

// Disposable rehearsal only. The caller owns network selection, transaction
// persistence and signing. All operation parameters survive a process restart.
export async function governance(ctx) {
  const {deploy, read, send, admin, operator, finance, publisher, now, waitUntil, id, addresses, check, done} = ctx;
  const delay = 15n, usd = 10n ** 6n, amount = 60n * 10n ** 18n, cost = 60n * usd;
  const tge = await read("token", "tgeTimestamp");
  check("govTgeConfirmed", tge > 0n && tge <= await now());
  const expires = tge + 7n * 86400n;
  const fee = id("gov-performance-fee"), purchase = id("gov-spot-buyback");
  const timelock = await deploy("govTimelock", "SugarGovernance", [delay, operator, publisher]);
  const treasury = await deploy("govTreasury", "SugarTreasury", [addresses.cash, addresses.token, timelock, finance]);
  check("govDelay", await read("govTimelock", "getMinDelay") === delay);

  // $1,000 performance base -> $50 treasury + $50 direct buyback.
  await send("govMintCash", "cash", "mint", [finance, 100n * usd]);
  await send("govApproveCash", "cash", "approve", [treasury, 100n * usd], "finance");
  await send("govCollect", "govTreasury", "collect", [fee, 1000n * usd, true], "finance");
  check("govFeeRecorded", await read("govTreasury", "processed", [fee]));

  await send("govApproveSugar", "token", "approve", [treasury, amount]);
  await send("govSellerQuote", "govTreasury", "quote", [purchase, amount, cost, expires]);
  const data = encodeFunctionData({abi: treasuryAbi, functionName: "buyAndBurn",
    args: [purchase, admin, amount, cost, expires]});
  const op = [treasury, 0n, data, zeroHash, id("gov-buyback-delay")];
  const operation = await read("govTimelock", "hashOperation", op);
  await send("govSchedule", "govTimelock", "schedule", [...op, delay], "operator");
  if (!await done("govExecute") && !await read("govTimelock", "isOperationDone", [operation])) {
    const readyAt = await read("govTimelock", "getTimestamp", [operation]);
    check("govScheduled", readyAt > 1n && readyAt <= expires);
    await waitUntil(readyAt);
    check("govReady", await read("govTimelock", "isOperationReady", [operation]));
  }
  await send("govExecute", "govTimelock", "execute", op, "publisher");
  check("govExecuted", await read("govTimelock", "isOperationDone", [operation]));
  check("govSellerConsentConsumed", await read("govTreasury", "sellerQuotes", [admin, purchase]) === zeroHash);
  check("govBurned", await read("govTreasury", "totalBurned") === amount);
  check("govCashRemaining", await read("cash", "balanceOf", [treasury]) === 40n * usd);
  // Of the original $70 for buybacks, $60 was spent. Other budgets stay intact.
  const budgets = await Promise.all([0n, 1n, 2n, 3n].map(i => read("govTreasury", "budget", [i])));
  check("govBudgetSplit", [10n, 15n, 10n, 5n].every((value, i) => budgets[i] === value * usd));
}
