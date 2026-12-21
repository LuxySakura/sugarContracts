import {parseEther} from "viem";

const allocation = parseEther("222.25"), stake = parseEther("40");
const funding = 1_000_000_000n; // 1,000 test USDC per simulated quarter
const period = 60n, slot = 15n;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

// Select the first block on or after a fixed timestamp, even when resuming
// after all four slots have closed. Never substitute the current wallet state.
async function historicalBlocks(client, starts, offsets, openingBlock) {
  const latest = await client.getBlock({blockTag: "latest"});
  const cache = new Map([[latest.number, Promise.resolve(latest)]]);
  function header(blockNumber) {
    if (!cache.has(blockNumber)) cache.set(blockNumber, client.getBlock({blockNumber}));
    return cache.get(blockNumber);
  }
  // Several blocks may share the same second. The opening transaction is
  // already journaled; fall back to exponential lookback for older journals.
  let lower = openingBlock == null ? latest.number : BigInt(openingBlock);
  for (let span = 128n; lower > 0n && (await header(lower)).timestamp >= starts + offsets[0]; span *= 2n) {
    lower = lower > span ? lower - span : 0n;
  }
  const blocks = await Promise.all(offsets.map(async (offset, i) => {
    const target = starts + offset;
    let hi = latest.number, lo = lower;
    while (lo < hi) {
      const mid = (lo + hi) / 2n;
      if ((await header(mid)).timestamp < target) lo = mid + 1n;
      else hi = mid;
    }
    const block = await header(lo);
    if (block.timestamp < target || block.timestamp >= starts + slot * BigInt(i + 1) || !block.hash) {
      throw new Error("No distinct historical block for rehearsal slot " + (i + 1));
    }
    return block;
  }));
  if (blocks.some((b, i) => i && b.number <= blocks[i - 1].number)) throw new Error("Repeated rehearsal sample");
  return blocks;
}

async function sample(ctx, block) {
  const {read, user} = ctx;
  const at = (alias, fn, args) => read(alias, fn, args, block.number);
  const [allocated, claimed, receipt, direct, position] = await Promise.all([
    at("vault", "allocations", [user]), at("vault", "claimedAmounts", [user]),
    at("receipt", "balanceOf", [user]), at("token", "balanceOf", [user]), at("pool", "positions", [1n]),
  ]);
  const [beneficiary, amount, , ends, withdrawn] = position;
  const locked = withdrawn ? 0n : amount;
  if (allocated !== allocation || allocated - claimed !== receipt || direct + locked !== claimed ||
      (amount && (amount !== stake || !same(beneficiary, user)))) throw new Error("Inconsistent rehearsal balances");
  // The pSUGAR receipt corroborates the unclaimed balance, never count it twice.
  const reward = allocated - claimed + locked;
  return {block: block.number, hash: block.hash, timestamp: block.timestamp, allocated, claimed, receipt, direct,
    locked, matured: locked > 0n && block.timestamp >= ends, withdrawn, base: direct + reward, reward};
}

async function settle(ctx, prefix, starts, offsets) {
  const {client, state, user, id, send, done, read, waitUntil, check, reject} = ctx;
  const ends = starts + period;
  await waitUntil(ends + 6n);
  const blocks = await historicalBlocks(client, starts, offsets, state.transactions?.pointsOpen?.blockNumber);
  const samples = [];
  for (const block of blocks) samples.push(await sample(ctx, block));
  const min = key => samples.reduce((low, row) => row[key] < low ? row[key] : low, samples[0][key]);
  const basePoints = min("base"), rewardPoints = min("reward");
  check(prefix + "BaseConserved", basePoints === allocation && samples.every(s => s.base === allocation));
  if (prefix === "pointsQ1") check(prefix + "Presale", samples.every(s => s.receipt === allocation));
  // A delayed restart can miss the planned lock window. Always settle only
  // what the historical blocks actually show, including an empty reward pool.
  const published = await done(prefix + "Publish");
  const fundedCash = published ? (await read("distributor", "periods", [starts])).fundedCash
    : await read("distributor", "cashHeld", [starts]);
  check(prefix + "Cash", fundedCash === funding);
  const baseAllocated = fundedCash * 3n / 10n;
  const rewardAllocated = rewardPoints > 0n ? fundedCash - baseAllocated : 0n;
  // Exactly one eligible account: the sole leaf is the root, its proof is empty.
  const pointsRoot = await read("distributor", "leaf", [starts, user, basePoints, rewardPoints]);
  const evidence = id(prefix + "-" + blocks.map(b => b.hash).join("-"));
  const settlement = {starts, ends, evidence, pointsRoot, fundedCash, basePoints, rewardPoints, baseAllocated, rewardAllocated};
  const claimArgs = [starts, basePoints, rewardPoints, []];
  state.pointsReport[prefix] = {samples, settlement};
  await send(prefix + "Approval", "distributor", "approveSettlement", [settlement], "finance");
  if (!published) await reject(prefix + "SeparatePublisher", "distributor", "publish", [settlement], "finance");
  await send(prefix + "Publish", "distributor", "publish", [settlement], "publisher");
  if (!await done(prefix + "Claim")) {
    const before = await read("cash", "balanceOf", [user]);
    await send(prefix + "Claim", "distributor", "claim", claimArgs, "user");
    check(prefix + "Received", await read("cash", "balanceOf", [user]) === before + baseAllocated + rewardAllocated);
  }
  await reject(prefix + "Duplicate", "distributor", "claim", claimArgs, "user");
  const [record, ledger, paid, unpaid, held] = await read("distributor", "disclosure", [starts]);
  check(prefix + "Settled", record.evidence === evidence && record.pointsRoot === pointsRoot &&
    ledger.baseAllocated === baseAllocated && ledger.rewardAllocated === rewardAllocated &&
    paid === baseAllocated + rewardAllocated && unpaid === 0n && held === fundedCash - paid &&
    await read("distributor", "paid", [starts, user]) === paid);
  state.pointsReport[prefix].paid = paid;
}

export async function claims(ctx) {
  const {client, state, addresses, finance, user, read, send, done, check, waitUntil, reject} = ctx;
  const tge = await read("token", "tgeTimestamp");
  check("pointsTestOnly", [31337, 84532].includes(await client.getChainId()) && tge > 0n &&
    await read("pool", "duration") === 30n && await read("cash", "decimals") === 6 &&
    same(await read("distributor", "asset"), addresses.cash) && same(await read("pool", "asset"), addresses.token));
  check("pointsSingleBeneficiary", await read("vault", "totalAllocated") === allocation &&
    await read("vault", "allocations", [user]) === allocation);
  state.pointsReport ??= {beneficiary: user, tge};
  await send("pointsMint", "cash", "mint", [finance, funding * 2n]);
  await send("pointsAllowance", "token", "approve", [addresses.pool, stake], "user");
  await waitUntil(tge + 50n);
  await send("pointsOpen", "distributor", "scheduleOpening", [0n]);
  const first = await read("distributor", "firstDay"), second = first + period;
  check("pointsWindow", first >= tge + 50n && (await done("pointsQ1Publish") || await read("distributor", "nextEnd") === second));

  async function fund(prefix, start) {
    await send(prefix + "Transfer", "cash", "transfer", [addresses.distributor, funding], "finance");
    await send(prefix + "Record", "distributor", "recordTransfer", [start, funding], "finance");
  }
  await fund("pointsQ1", first);
  // Q1's last sample targets second 45. Leave the receipt untouched until
  // after that block and the 90-second full vesting boundary.
  await waitUntil(first + 49n);
  await send("pointsPresaleClaim", "vault", "claim", [], "user");
  await send("pointsStake", "pool", "lock", [stake], "user");
  const [beneficiary, amount, lockedAt, unlockAt] = await read("pool", "positions", [1n]);
  check("pointsPosition", same(beneficiary, user) && amount === stake && unlockAt === lockedAt + 30n &&
    await read("pool", "nextId") === 2n && await read("receipt", "balanceOf", [user]) === 0n);
  await reject("pointsPresaleDuplicate", "vault", "claim", [], "user");
  await settle(ctx, "pointsQ1", first, [3n, 18n, 33n, 45n]);
  await fund("pointsQ2", second);
  await settle(ctx, "pointsQ2", second, [12n, 21n, 37n, 53n]);

  await waitUntil(unlockAt + 2n);
  if (!await done("pointsWithdraw")) {
    const held = await sample(ctx, await client.getBlock({blockTag: "latest"}));
    state.pointsReport.maturedPosition = held;
    check("pointsMatureStillEligible", held.matured && held.reward === stake && held.direct === allocation - stake);
  }
  await send("pointsWithdraw", "pool", "withdraw", [1n], "user");
  await reject("pointsDuplicateWithdrawal", "pool", "withdraw", [1n], "user");
  const exited = await sample(ctx, await client.getBlock({blockTag: "latest"}));
  state.pointsReport.afterWithdrawal = exited;
  check("pointsReturned", exited.withdrawn && exited.direct === allocation && exited.reward === 0n &&
    await read("distributor", "outstanding") === 0n);
}
