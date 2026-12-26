import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {numberToHex, parseEther, zeroAddress, zeroHash} from "viem";
import {preparePresaleBook, type PresaleBookInput} from "../scripts/preparePresaleBook.js";
import example from "../config/presale-book.example.json" with {type: "json"};

const input = example as PresaleBookInput;
describe("Offline presale book", () => {
  it("reconstructs old round switches in log order and retains exact 18-decimal cash quantities", () => {
    const book = preparePresaleBook({...input, logs: [...input.logs].reverse()});
    assert.deepEqual(book.totals, ["10", "0", "2.25", "0", "100"].map(n => parseEther(n)));
    assert.equal(book.rows.length, 4);
    assert.equal(book.keys.length, 3);
    const second = {...input.cash[0], businessId: numberToHex(100, {size: 32}),
      paymentRef: numberToHex(101, {size: 32}), amountTokens: "0.000000000000000001"};
    const another = preparePresaleBook({...input, cash: [...input.cash, second]});
    assert.equal(another.totals[2], parseEther("2.25") + 1n);
    assert.equal(another.keys.length, 3);
  });
  it("rejects missing coverage, stale snapshots, repeated payments and invalid cash imports", () => {
    assert.throws(() => preparePresaleBook({...input, logs: input.logs.slice(1)}), /Missing round/);
    assert.throws(() => preparePresaleBook({...input, blockNumber: "53"}), /log source/);
    assert.throws(() => preparePresaleBook({...input, logs: input.logs.slice(0, 3)}), /sales mismatch/);
    assert.throws(() => preparePresaleBook({...input, fifthSources: []}), /log source/);
    const collision = preparePresaleBook(input).rows[0].paymentRef;
    for (const change of [{amountTokens: "-1"}, {amountTokens: "0.0000000000000000001"},
      {amountTokens: "50000001"}, {beneficiary: zeroAddress}, {paymentRef: collision},
      {businessId: zeroHash}, {round: 6}]) {
      assert.throws(() => preparePresaleBook({...input, cash: [{...input.cash[0], ...change}]}));
    }
  });
  it("prepares pure offline purchases without pretending there was an old on-chain sale", () => {
    const book = preparePresaleBook({...input, original: zeroAddress, fifthSources: [], logs: [],
      onlineTotals: [0n, 0n, 0n, 0n, 0n]});
    assert.equal(book.legacySnapshot.blockNumber, 0n);
    assert.equal(book.snapshotBlock, 100n);
    assert.equal(book.totals[2], parseEther("2.25"));
    assert.equal(book.rows[0].offline, true);
  });
});
