import { expect, it } from "vitest";
import type { Utxo } from "./appData";
import { leavesALot, previewSplit } from "./splitCoin";

const coin: Utxo = { id: "c", txid: "pending", vout: 0, amount_sats: 100_000, fees_sats: 500 };
const part = (sats: string, address = "") => ({ sats, address });

it("adds up the parts and says what is left", () => {
  expect(previewSplit(coin, [part("60,000", " a "), part("40 000"), part("")])).toEqual({ parts: [{ amountSats: 60_000, address: "a" }, { amountSats: 40_000, address: null }], leftSats: 500, problem: null });
});

it("says what is wrong", () => {
  const said = (...p: { sats: string; address: string }[]) => previewSplit(coin, p).problem;
  expect(said(part("1"))).toMatch(/at least two/);
  expect(said(part("1"), part("", "a"))).toMatch(/whole sats/);
  expect(said(part("1"), part("0.5"))).toMatch(/whole sats/);
  expect(said(part("1", "a"), part("2", "a"))).toMatch(/same address/);
  expect(said(part("100000"), part("501"))).toMatch(/more than/);
  expect(said(part("100000"), part("500"))).toBeNull();
});

it("a large leftover is pointed out", () => {
  expect([leavesALot(coin, 500), leavesALot(coin, 1500), leavesALot(coin, 1501)]).toEqual([false, false, true]);
});
