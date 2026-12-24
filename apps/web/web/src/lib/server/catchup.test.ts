import { describe, expect, it } from "vitest";
import type { Utxo } from "../appData";
import { approval, balances, lookWords, noChoices, settle, setupWords, type FoundMove, type MoveInput, type MoveOutput } from "./catchup";

const coin = (id: string, sats: number, more: Partial<Utxo> = {}): Utxo => ({ id, txid: "pending", vout: 0, amount_sats: sats, wallet_id: "old", ...more });
const input = (sats: number, more: Partial<MoveInput> = {}): MoveInput => ({ txid: "aa", vout: 0, address: "a", amount_sats: sats, match: "address", utxo_id: null, choices: [], ...more });
const output = (vout: number, sats: number, more: Partial<MoveOutput> = {}): MoveOutput => ({ vout, address: "v", amount_sats: sats, wallet_id: "vault", kind: "wallet", role: "destination", ...more });
const move = (inputs: MoveInput[], outputs: MoveOutput[], unsure: string[] = []): FoundMove => ({ txid: "t", date: "2026-01-01", network_fees_sats: 10, inputs, outputs, unsure });
const open = new Set(["vault", "old"]);

describe("settling a move", () => {
  it("a certain one is ready as it is", () => {
    const m = move([input(100, { utxo_id: "c" }), input(50, { utxo_id: "d" })], [output(0, 140)]);
    const s = settle(m, noChoices, [coin("c", 100), coin("d", 50)], open);
    expect(s.todo).toEqual([]);
    expect(approval(m, s)).toEqual({ txid: "t", coinIds: ["c", "d"], destination: { vout: 0, wallet_id: "vault", fund_id: null }, change: null });
  });

  it("a coin to choose, and the same one twice", () => {
    const m = move([input(100, { match: "choose", choices: ["c", "d"] }), input(100, { match: "choose", choices: ["c", "d"] })], [output(0, 190)], ["choose"]);
    const coins = [coin("c", 100), coin("d", 100), coin("e", 100)];
    const s = settle(m, noChoices, coins, open);
    expect([s.inputs[0]!.options.map((c) => c.id), s.todo, approval(m, s)]).toEqual([["c", "d"], ["Pick the coin for each input that has none."], null]);
    expect(settle(m, { ...noChoices, coins: { 0: "c", 1: "c" } }, coins, open).todo).toEqual(["The same coin is picked twice."]);
    expect(approval(m, settle(m, { ...noChoices, coins: { 0: "d", 1: "c" } }, coins, open))?.coinIds).toEqual(["d", "c"]);
  });

  it("an input without a match offers coins by how near their amount is, never one placed elsewhere", () => {
    const m = move([input(100, { match: "none" })], [output(0, 90)], ["no_match"]);
    const s = settle(m, noChoices, [coin("far", 500), coin("near", 101), coin("placed", 100, { txid: "bb" })], open);
    expect(s.inputs[0]!.options.map((c) => c.id)).toEqual(["near", "far"]);
    const picked = settle(m, { ...noChoices, coins: { 0: "near" } }, [coin("near", 101)], open);
    expect([picked.wrongAmounts, picked.todo]).toEqual([[{ coin: coin("near", 101), sats: 100 }], ["Correct the recorded amounts that differ from the real ones."]]);
  });

  it("an unknown output and different funds are asked for", () => {
    const m = move([input(100, { utxo_id: "c" }), input(50, { utxo_id: "d" })], [output(0, 100), output(1, 40, { wallet_id: null, kind: "unknown", role: "change" })], ["unknown_output", "funds_differ"]);
    const coins = [coin("c", 100, { fund_id: "f" }), coin("d", 50)];
    expect(settle(m, noChoices, coins, open).todo).toHaveLength(2);
    const s = settle(m, { ...noChoices, wallets: { 1: "old" }, funds: { 0: "f", 1: "" } }, coins, open);
    expect(approval(m, s)).toMatchObject({ destination: { fund_id: "f" }, change: { vout: 1, wallet_id: "old", fund_id: null } });
    expect(settle(m, { ...noChoices, wallets: { 1: "shut" }, funds: { 0: "f", 1: "" } }, coins, open).todo[0]).toMatch(/archived/);
  });

  it("what can't be settled here is never ready", () => {
    for (const why of ["unconfirmed", "waits", "gone", "too_many_outputs", "people_differ", "no_date"]) {
      const m = move([input(100, { utxo_id: "c" })], [output(0, 90)], [why]);
      expect(approval(m, settle(m, noChoices, [coin("c", 100)], open)), why).toBeNull();
    }
  });

  it("a match by amount alone is said until the person picks", () => {
    const m = move([input(100, { match: "amount", utxo_id: "c" })], [output(0, 90)], ["by_amount"]);
    const coins = [coin("c", 100), coin("d", 100)];
    expect([settle(m, noChoices, coins, open).byAmount, settle(m, { ...noChoices, coins: { 0: "d" } }, coins, open).byAmount]).toEqual([1, 0]);
  });
});

it("a wallet's balance is compared with its coins", () => {
  const look = { status: "ok", complete: true, wallets: [{ wallet_id: "vault", sats: 90, coins: 1 }, { wallet_id: "old", sats: 0, coins: 0 }], moves: [], unexplained: [] };
  expect(balances(look, [coin("c", 90, { wallet_id: "vault" }), coin("d", 5)]).map((b) => [b.recorded, b.same])).toEqual([[90, true], [5, false]]);
});

it("every answer the server gives has words", () => {
  for (const s of ["not_recognized", "private_key", "wrong_network", "needs_all_keys"]) expect(setupWords(s)).not.toBe(setupWords("?"));
  for (const s of ["no_setup", "unreadable_setup", "unreachable", "no_mempool", "unsupported", "not_local"]) expect(lookWords(s)).not.toBe(lookWords("?"));
});
