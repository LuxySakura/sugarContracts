// Optional off-chain bookkeeping for the team. Never part of settlement approval.

const receipts = ["subscription", "reserveSale", "goodsAdvance", "newFinancing", "salesReceipt",
  "workingCapitalReturn", "operatingDistribution"] as const;
const payments = ["operatingExpense", "capex", "tax", "refund", "debtPrincipal", "interest", "dividendPayment"] as const;
type ExternalKind = typeof receipts[number] | typeof payments[number];

// One asset, one period, actual payments only. id identifies the original cash
// movement, not an import run. Each internal transfer generates both legs once.
export type CashMovement = {id: string; amount: bigint} & (
  {kind: ExternalKind; entity: string} |
  {kind: "transfer" | "internalDistribution"; from: string; to: string}
);

export type CashStatement = {
  project: string;
  balances: readonly {entity: string; opening: bigint; closing: bigint}[];
  movements: readonly CashMovement[];
  budget: {planned: bigint; raw: bigint; capex: bigint; work: bigint; other: bigint};
  retained: bigint;
  // Unpaid obligations at close, excluding the separate retention above.
  obligations: bigint;
  declaredCash: bigint;
};

function nonnegative(amount: bigint) {
  if (typeof amount !== "bigint" || amount < 0n) throw new Error("Expected nonnegative atomic units");
  return amount;
}

function validId(id: string) {
  return typeof id === "string" && id.length > 0 && id === id.trim();
}

export function reconcileCash(statement: CashStatement):
  {operatingCash: bigint; availableCash: bigint; declaredCash: bigint} {
  const {project, balances, movements, budget, retained, obligations, declaredCash} = statement;
  const planned = [budget.raw, budget.capex, budget.work, budget.other].reduce((sum, n) => sum + nonnegative(n), 0n);
  if (planned > nonnegative(budget.planned)) throw new Error("Budget exceeds planned funds");
  const running = new Map<string, bigint>();
  for (const {entity, opening} of balances) {
    if (!validId(entity) || running.has(entity)) throw new Error("Invalid or duplicate entity");
    running.set(entity, nonnegative(opening));
  }
  function balance(entity: string) {
    const amount = running.get(entity);
    if (amount === undefined) throw new Error("Unknown entity " + entity);
    return amount;
  }
  const seen = new Set<string>();
  let operating = 0n;
  for (const row of movements) {
    const {id, amount, kind} = row;
    if (!validId(id) || seen.has(id)) throw new Error("Invalid or duplicate movement");
    seen.add(id);
    if (nonnegative(amount) === 0n) throw new Error("Empty movement");
    if (kind === "transfer" || kind === "internalDistribution") {
      if (row.from === row.to || (kind === "internalDistribution" && row.to !== project)) {
        throw new Error("Invalid internal transfer");
      }
      running.set(row.from, balance(row.from) - amount);
      running.set(row.to, balance(row.to) + amount);
      if (kind === "internalDistribution") operating += amount;
      continue;
    }
    if (!("entity" in row)) throw new Error("Missing movement entity");
    const incoming = receipts.some(k => k === kind);
    if (!incoming && !payments.some(k => k === kind)) throw new Error("Unknown movement category");
    running.set(row.entity, balance(row.entity) + (incoming ? amount : -amount));
    if (row.entity !== project) continue;
    // Only distributions already received under the profit policy qualify.
    // Project receipts are not subjected to the mill's 30% policy again.
    if (kind === "operatingDistribution") operating += amount;
    if (kind === "operatingExpense" || kind === "tax" || kind === "interest") operating -= amount;
  }
  for (const {entity, closing} of balances) {
    if (balance(entity) !== nonnegative(closing)) throw new Error("Unreconciled closing balance for " + entity);
  }
  const net = (cash: bigint) => cash > retained ? cash - retained : 0n;
  nonnegative(retained);
  const operatingCash = net(operating);
  const availableCash = net(balance(project) - nonnegative(obligations));
  if (nonnegative(declaredCash) > operatingCash || declaredCash > availableCash) throw new Error("Cash cap exceeded");
  return {operatingCash, availableCash, declaredCash};
}
