import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {reconcileCash, type CashStatement} from "../config/cashReconciliation.js";

const books: CashStatement = {
  project: "issuer",
  balances: [
    {entity: "mill", opening: 10_000n, closing: 38_200n},
    {entity: "issuer", opening: 1_000n, closing: 12_800n},
  ],
  movements: [
    {id: "sale", kind: "salesReceipt", entity: "mill", amount: 100_000n},
    {id: "materials", kind: "operatingExpense", entity: "mill", amount: 50_000n},
    {id: "equipment", kind: "capex", entity: "mill", amount: 10_000n},
    {id: "profit", kind: "internalDistribution", from: "mill", to: "issuer", amount: 12_000n},
    {id: "transfer", kind: "transfer", from: "issuer", to: "mill", amount: 200n},
    {id: "receipt", kind: "subscription", entity: "issuer", amount: 100n},
    {id: "reserve", kind: "reserveSale", entity: "issuer", amount: 200n},
    {id: "sugar", kind: "goodsAdvance", entity: "issuer", amount: 300n},
    {id: "loan", kind: "newFinancing", entity: "issuer", amount: 400n},
    {id: "principal", kind: "workingCapitalReturn", entity: "issuer", amount: 500n},
    {id: "fee", kind: "operatingExpense", entity: "issuer", amount: 200n},
    {id: "tax", kind: "tax", entity: "issuer", amount: 100n},
    {id: "interest", kind: "interest", entity: "issuer", amount: 50n},
    {id: "repayment", kind: "debtPrincipal", entity: "issuer", amount: 250n},
    {id: "refund", kind: "refund", entity: "issuer", amount: 300n},
    {id: "old-period", kind: "dividendPayment", entity: "issuer", amount: 600n},
  ],
  budget: {planned: 10_000n, raw: 5_000n, capex: 3_000n, work: 1_000n, other: 1_000n},
  retained: 650n, obligations: 2_100n, declaredCash: 10_000n,
};

describe("Single-asset operating cash reconciliation", () => {
  it("eliminates internal transfers, uses the amount actually distributed once and protects prior obligations", () => {
    assert.deepEqual(reconcileCash(books), {operatingCash: 11_000n, availableCash: 10_050n, declaredCash: 10_000n});
    assert.throws(() => reconcileCash({...books, declaredCash: 10_051n}), /Cash cap/);
    assert.throws(() => reconcileCash({...books, obligations: 0n, declaredCash: 11_001n}), /Cash cap/);
    assert.equal(reconcileCash({...books, obligations: 15_000n, declaredCash: 0n}).availableCash, 0n);
  });

  it("counts external post-policy receipts, never principal, advance payments, raw sales or ordinary transfers", () => {
    const onlyIssuer: CashStatement = {...books, balances: [{entity: "issuer", opening: 0n, closing: 12_000n}],
      movements: [{id: "net", entity: "issuer", amount: 12_000n, kind: "operatingDistribution"}],
      retained: 0n, obligations: 0n, declaredCash: 12_000n};
    assert.equal(reconcileCash(onlyIssuer).operatingCash, 12_000n);
    for (const kind of ["salesReceipt", "subscription", "reserveSale", "goodsAdvance", "newFinancing", "workingCapitalReturn"] as const) {
      assert.throws(() => reconcileCash({...onlyIssuer, movements: [{id: "net", entity: "issuer", amount: 12_000n, kind}]}), /Cash cap/);
    }
    const transfers = books.movements.map(row => row.kind === "internalDistribution" ? {...row, kind: "transfer" as const} : row);
    assert.equal(reconcileCash({...books, movements: transfers, declaredCash: 0n}).operatingCash, 0n);
  });

  it("rejects unbalanced entities even if consolidated cash matches, duplicate payment IDs and invalid budgets", () => {
    const balances = books.balances.map((row, i) => ({...row, closing: row.closing + (i ? 1n : -1n)}));
    assert.throws(() => reconcileCash({...books, balances}), /Unreconciled/);
    assert.throws(() => reconcileCash({...books, balances: [...books.balances, books.balances[0]]}), /duplicate entity/);
    assert.throws(() => reconcileCash({...books, movements: [...books.movements,
      {id: "sugar", entity: "issuer", kind: "salesReceipt", amount: 300n}]}), /duplicate movement/);
    assert.throws(() => reconcileCash({...books, budget: {...books.budget, other: 1_001n}}), /Budget/);
    assert.throws(() => reconcileCash({...books, retained: -1n}), /atomic units/);
    assert.throws(() => reconcileCash({...books, declaredCash: 1.5 as unknown as bigint}), /atomic units/);
    assert.throws(() => reconcileCash({...books, movements: [
      {id: "self", kind: "transfer", from: "issuer", to: "issuer", amount: 1n},
    ]}), /Invalid internal/);
  });
});
