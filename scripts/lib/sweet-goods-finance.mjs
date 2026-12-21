import {keccak256, stringToHex} from "viem";

const day = 86_400n;
const usd = 1_000_000n;

// Independent test goods, synthetic supply, price and acceptance evidence.
export async function goods(ctx) {
  const {deploy, read, send, admin, user, operator, finance, publisher, now, id, addresses, check, done} = ctx;
  const grade = "Test IC45";
  const pool = await deploy("goodsPool", "CommoditySupplyPool", [
    admin, keccak256(stringToHex(grade)), id("goods-test-location"), day,
  ]);
  async function series(prefix, kg, step) {
    const token = await deploy(prefix + "Token", "SugarGoodsToken", [
      "Test sugar " + kg + " kg", "tG" + kg, admin, kg, grade,
    ]);
    const controller = await deploy(prefix + "Controller", "CommodityController", [
      admin, pool, token, addresses.cash, finance, id(prefix + "-terms-v1"), step, 3600n,
    ]);
    await send(prefix + "Bind", prefix + "Token", "bindController", [controller]);
    await send(prefix + "Register", "goodsPool", "registerSeries", [controller]);
    return controller;
  }
  const controller = await series("goods", 1000n, 1n);
  await series("goodsSmall", 250n, 4n);
  await send("goodsSupplyRole", "goodsPool", "grantRole", [id("SUPPLY_ROLE"), operator]);
  await send("goodsPauseRole", "goodsPool", "grantRole", [id("PAUSER_ROLE"), admin]);
  await send("goodsPriceRole", "goodsController", "grantRole", [id("PRICE_ROLE"), publisher]);
  await send("goodsOpsRole", "goodsController", "grantRole", [id("OPERATIONS_ROLE"), operator]);
  const measuredAt = await now();
  await send("goodsReport", "goodsPool", "publishReport", [{
    measuredAt, expires: measuredAt + 7n * day, supplyThrough: measuredAt + 8n * day,
    warehouseBps: 8000, supplyBps: 8000, warehouseKg: 20_000n, inventoryKg: 12_000n,
    netOutputKg: 3000n, externalObligationsKg: 0n, deliveredAtMeasurement: 0n, evidence: id("goods-test-report"),
  }], "operator");
  await send("goodsPrice", "goodsController", "publishQuote",
    [measuredAt, measuredAt + 90n * day, 480n * usd, 20n * usd, id("goods-test-quote")], "publisher");
  const cost = 5000n * usd;
  await send("goodsCash", "cash", "mint", [user, cost]);
  await send("goodsAllowance", "cash", "approve", [controller, cost], "user");
  if (!await done("goodsBuy")) {
    check("goodsTotalAvailable", await read("goodsController", "availableUnits") === 12n);
    check("goodsSharedBefore", await read("goodsSmallController", "capacityUnits") === 48n);
    check("goodsUnpriced", await read("goodsSmallController", "availableUnits") === 0n);
  }
  await send("goodsBuy", "goodsController", "buy", [10n, 1n, 1n, cost], "user");
  if (!await done("goodsPause")) {
    check("goodsSharedAfter", await read("goodsSmallController", "capacityUnits") === 8n);
  }
  // Disable fresh obligations while the existing order is still outstanding.
  await send("goodsPause", "goodsPool", "pause");
  await send("goodsEscrowAllowance", "goodsToken", "approve", [controller, 10n], "user");
  await send("goodsPickup", "goodsController", "requestPickup", [10n, id("goods-test-application")], "user");
  const order = () => read("goodsController", "order", [1n]);
  const requested = await order();
  check("goodsOrder", requested.buyer.toLowerCase() === user.toLowerCase() && requested.units === 10n
    && requested.application === id("goods-test-application") && requested.originalDue === requested.appliedAt + day);
  await send("goodsReview", "goodsController", "approvePickup", [1n, id("goods-test-review")], "operator");
  for (const units of [3n, 7n]) {
    const evidence = id("goods-test-acceptance-" + units);
    const accepted = "goodsAccept" + units;
    await send("goodsPropose" + units, "goodsController", "proposeDelivery", [1n, units, evidence], "operator");
    if (!await done(accepted)) {
      const proposal = await read("goodsController", "proposal", [1n]);
      check("goodsProposal" + units, proposal.evidence === evidence && proposal.units === units
        && proposal.proposer.toLowerCase() === operator.toLowerCase() && proposal.action === 0);
      await send(accepted, "goodsController", "acceptProposal", [1n, proposal.nonce], "user");
    }
    check("goodsProof" + units, await read("goodsPool", "usedEvidence", [evidence]));
    if (units === 3n && !await done("goodsAccept7")) {
      check("goodsPartial", (await order()).delivered === 3n && await read("goodsPool", "outstandingKg") === 7000n
        && await read("goodsToken", "balanceOf", [controller]) === 7n);
    }
  }
  const finalOrder = await order();
  check("goodsClosed", finalOrder.status === 3 && finalOrder.delivered === 10n && finalOrder.refunded === 0n);
  check("goodsFulfilled", await read("goodsPool", "deliveredKg") === 10_000n
    && await read("goodsPool", "outstandingKg") === 0n && await read("goodsPool", "paused"));
  check("goodsRetired", await read("goodsToken", "totalSupply") === 0n
    && await read("goodsSmallToken", "totalSupply") === 0n);
}

export async function financeBatches(ctx) {
  return exerciseFinancing(ctx, false);
}

export async function financeAccelerated(ctx) {
  return exerciseFinancing(ctx, true);
}

async function exerciseFinancing(ctx, accelerated) {
  const {deploy, read, send, admin, user, operator, finance, now, waitUntil, id, addresses, check, done} = ctx;
  const key = accelerated ? "financeFast" : "finance";
  const alias = key + "Book";
  const contract = accelerated ? "AcceleratedFinancingBatches" : "FinancingBatches";
  const term = accelerated ? 60n : day;
  const principal = 365n * usd, interest = 50_000n, refundable = 10n * usd;
  const book = await deploy(alias, contract, [addresses.cash, 500n * usd, admin, operator, finance]);
  if (accelerated) check(key + "TestDay", await read(alias, "SIMULATED_DAY") === term);
  await send(key + "Cash", "cash", "mint", [user, principal + refundable]);
  await send(key + "Allowance", "cash", "approve", [book, principal + refundable], "user");
  await send(key + "InterestCash", "cash", "mint", [finance, interest]);
  await send(key + "FundingAllowance", "cash", "approve", [book, principal + interest], "finance");

  // Reuse the actual offer times after a restart, never recompute a live window.
  async function offer(prefix, amount) {
    const batch = id(prefix + "-batch-v1"), document = id(prefix + "-test-terms-v1");
    if (!await done(prefix + "Offer")) {
      const opens = await now() + 25n, closes = opens + 80n, start = closes + (accelerated ? 45n : 3600n);
      await send(prefix + "Offer", alias, "offer", [batch, {
        document, recipient: finance, opens, closes, start, maturity: start + term,
        annualBps: 500, yearDays: 365, minimum: 20n * usd, maximum: 400n * usd,
      }], "operator");
    }
    await send(prefix + "Limit", alias, "setLimit", [batch, user, amount], "operator");
    const [accepted, , opens, closes, start, maturity] = await read(alias, "terms", [batch]);
    check(prefix + "Terms", accepted === document && maturity - start === term);
    return {prefix, batch, document, amount, opens, closes, maturity};
  }
  const active = await offer(key + "Main", principal);
  const failed = await offer(key + "Small", refundable);
  for (const b of [active, failed]) {
    const label = b.prefix + "Subscribe";
    if (!await done(label)) {
      await waitUntil(b.opens);
      await send(label, alias, "subscribe", [b.batch, b.document, b.amount], "user");
    }
  }
  if (!await done(key + "Activate")) {
    check(key + "Escrow", await read(alias, "reservedCash") === principal + refundable);
    await waitUntil(active.closes);
    await send(key + "Activate", alias, "activate", [active.batch], "finance");
  }
  await send(key + "Fund", alias, "fund", [active.batch, principal, interest], "finance");
  if (!await done(key + "Fail")) {
    await waitUntil(failed.closes);
    await send(key + "Fail", alias, "finalizeFailure", [failed.batch], "user");
  }
  await send(key + "Refund", alias, "refund", [failed.batch], "user");
  if (accelerated && !await done(key + "Claim")) {
    await waitUntil(active.maturity);
    const [p, i] = await read(alias, "claimable", [active.batch, user]);
    check(key + "Payable", p === principal && i === interest);
    await send(key + "Claim", alias, "claim", [active.batch], "user");
  }
  const [state, subscribed, owed, , funded, fundedInterest, paid, paidInterest] =
    await read(alias, "batches", [active.batch]);
  check(key + "Funded", (state === 3 || state === 4) && subscribed === principal && owed === interest
    && funded === principal && fundedInterest === interest);
  if (accelerated) {
    const position = await read(alias, "positions", [active.batch, user]);
    check(key + "Paid", state === 4 && paid === principal && paidInterest === interest
      && position[3] === principal && position[4] === interest && await read(alias, "committedPrincipal") === 0n);
  }
  const [failedState, small, , returned] = await read(alias, "batches", [failed.batch]);
  check(key + "Refunded", failedState === 2 && small === refundable && returned === refundable
    && (await read(alias, "positions", [failed.batch, user]))[5]);
  const due = principal + interest - paid - paidInterest;
  check(key + "Due", await read(alias, "dueByUtcDay", [active.maturity / day]) === due
    && await read(alias, "outstandingPrincipal") === principal - paid
    && await read(alias, "outstandingInterest") === interest - paidInterest);
  check(key + "Backing", await read(alias, "reservedCash") === due
    && await read("cash", "balanceOf", [book]) >= due);
}
