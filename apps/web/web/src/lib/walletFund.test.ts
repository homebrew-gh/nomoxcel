import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Fund, SavingsGoal, Spend, Transfer, Utxo, Wallet } from "./appData";

const { publishAppData } = vi.hoisted(() => ({
  publishAppData: vi.fn(),
}));
vi.mock("./api", () => ({
  api: { publishAppData },
}));

import {
  archiveWallet,
  deleteFund,
  deleteWallet,
  fundReferenceReasons,
  restoreWallet,
  walletReferenceReasons,
} from "./walletFund";

const wallets: Wallet[] = [{ id: "wallet-1", name: "Cold" }];
const references = {
  utxos: [] as Utxo[],
  transfers: [] as Transfer[],
  spends: [] as Spend[],
};

describe("wallet lifecycle", () => {
  beforeEach(() => publishAppData.mockReset());

  it("blocks permanent deletion when active or historical data references the wallet", async () => {
    const active: Utxo = {
      id: "a#0",
      txid: "a",
      vout: 0,
      amount_sats: 1,
      wallet_id: "wallet-1",
    };
    expect(walletReferenceReasons("wallet-1", [active], [], [])).toEqual([
      "an active UTXO",
    ]);
    await expect(
      deleteWallet(wallets, "wallet-1", {
        ...references,
        utxos: [active],
      }),
    ).rejects.toThrow(/Archive it instead/);
    expect(publishAppData).not.toHaveBeenCalled();
  });

  it("detects transfer and spend snapshot references", () => {
    const transfer = {
      sources: [{ wallet_id: "wallet-1" }],
      destination: { wallet_id: null },
    } as Transfer;
    const spend = {
      source_snapshots: [
        {
          utxo: {
            id: "spent#0",
            txid: "spent",
            vout: 0,
            amount_sats: 1,
            wallet_id: "wallet-1",
          },
          group_snapshot: null,
        },
      ],
    } as Spend;
    expect(
      walletReferenceReasons("wallet-1", [], [transfer], [spend]),
    ).toEqual(["transfer history", "spend history"]);
  });

  it("permanently deletes an unreferenced wallet", async () => {
    await deleteWallet(wallets, "wallet-1", references);
    const payload = JSON.parse(publishAppData.mock.calls[0][0].plaintext);
    expect(payload.wallets).toEqual([]);
  });

  it("archives and restores without changing identity or name", async () => {
    await archiveWallet(wallets, "wallet-1");
    const archived = JSON.parse(
      publishAppData.mock.calls[0][0].plaintext,
    ).wallets[0] as Wallet;
    expect(archived).toMatchObject({ id: "wallet-1", name: "Cold" });
    expect(archived.archived_at).toEqual(expect.any(String));

    publishAppData.mockReset();
    await restoreWallet([archived], "wallet-1");
    const restored = JSON.parse(
      publishAppData.mock.calls[0][0].plaintext,
    ).wallets[0] as Wallet;
    expect(restored).toMatchObject({
      id: "wallet-1",
      name: "Cold",
      archived_at: null,
    });
  });
});

const funds: Fund[] = [{ id: "fund-1", name: "Emergency" }];

describe("fund lifecycle", () => {
  beforeEach(() => publishAppData.mockReset());

  it("blocks deletion when a UTXO is still assigned", async () => {
    const assigned: Utxo = {
      id: "a#0",
      txid: "a",
      vout: 0,
      amount_sats: 1,
      fund_id: "fund-1",
    };
    expect(fundReferenceReasons("fund-1", [assigned])).toEqual([
      "1 assigned UTXO",
    ]);
    await expect(
      deleteFund(funds, "fund-1", { utxos: [assigned] }),
    ).rejects.toThrow(/still has 1 assigned UTXO/);
    expect(publishAppData).not.toHaveBeenCalled();
  });

  it("blocks deletion when a savings goal still targets the fund", async () => {
    const goal = {
      id: "goal-1",
      name: "House",
      scope: "fund",
      fund_id: "fund-1",
      wallet_id: null,
      target_unit: "btc",
      target_value: 1,
    } as SavingsGoal;
    expect(fundReferenceReasons("fund-1", [], [goal])).toEqual([
      "a savings goal",
    ]);
    await expect(
      deleteFund(funds, "fund-1", { utxos: [], savingsGoals: [goal] }),
    ).rejects.toThrow(/savings goal/);
    expect(publishAppData).not.toHaveBeenCalled();
  });

  it("deletes a fund with no assigned coins", async () => {
    await deleteFund(funds, "fund-1", { utxos: [] });
    const payload = JSON.parse(publishAppData.mock.calls[0][0].plaintext);
    expect(payload.funds).toEqual([]);
  });
});
