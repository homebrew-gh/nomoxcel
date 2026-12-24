import { describe, expect, it } from "vitest";
import {
  activeWallets,
  transferWalletDisplayName,
  walletDisplayName,
  type SavingsGoal,
  type Spend,
  type Transfer,
  type Utxo,
} from "./appData";
import { fundReferenceReasons, walletReferenceReasons } from "./walletFund";

const coin = (over: Partial<Utxo>): Utxo => ({ id: "a#0", txid: "a", vout: 0, amount_sats: 1, ...over });

describe("wallets", () => {
  it("one with a coin in it can't be deleted", () => {
    expect(walletReferenceReasons("wallet-1", [coin({ wallet_id: "wallet-1" })], [], [])).toEqual(["an active UTXO"]);
  });

  it("nor one that a move or a sale came from", () => {
    const transfer = { sources: [{ wallet_id: "wallet-1" }], destination: { wallet_id: null } } as Transfer;
    const spend = { source_snapshots: [{ utxo: coin({ id: "spent#0", wallet_id: "wallet-1" }), group_snapshot: null }] } as Spend;
    expect(walletReferenceReasons("wallet-1", [], [transfer], [spend])).toEqual(["transfer history", "spend history"]);
  });

  it("one that nothing uses can", () => {
    expect(walletReferenceReasons("wallet-1", [coin({ wallet_id: "wallet-2" })], [], [])).toEqual([]);
  });

  it("an archived one keeps its name but isn't offered", () => {
    const wallets = [
      { id: "active", name: "Active" },
      { id: "archived", name: "Historical", archived_at: "2026-01-01T00:00:00Z" },
    ];
    expect(activeWallets(wallets).map((w) => w.id)).toEqual(["active"]);
    expect(transferWalletDisplayName("archived", undefined, wallets)).toBe("Historical");
    expect(walletDisplayName("archived", wallets)).toBe("Historical");
  });
});

describe("funds", () => {
  it("one with a coin or a savings goal can't be deleted, one with neither can", () => {
    const goal = { id: "goal-1", name: "House", scope: "fund", fund_id: "fund-1", wallet_id: null, target_unit: "btc", target_value: 1 } as SavingsGoal;
    expect(fundReferenceReasons("fund-1", [coin({ fund_id: "fund-1" })])).toEqual(["1 assigned UTXO"]);
    expect(fundReferenceReasons("fund-1", [], [goal])).toEqual(["a savings goal"]);
    expect(fundReferenceReasons("fund-1", [], [])).toEqual([]);
  });
});
