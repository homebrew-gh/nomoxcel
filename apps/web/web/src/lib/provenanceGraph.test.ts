import { describe, expect, it } from "vitest";
import type { Purchase, PurchaseGroup, Transfer, Utxo } from "./appData";
import { buildProvenanceGraph, lineageNodeIds } from "./provenanceGraph";
import { buildTransferResult } from "./transferMath";
import { buildTaxLotsForUtxo } from "./taxLotMath";
import { purchasesByGroupId } from "./costBasis";

const purchases: Purchase[] = [
  {
    id: "p1",
    exchange: "Swan",
    purchase_date: "2024-01-10T00:00:00Z",
    btc_amount_sats: 500_000,
    btc_price_usd: 45_000,
  },
  {
    id: "p2",
    exchange: "Strike",
    purchase_date: "2024-06-15T00:00:00Z",
    btc_amount_sats: 500_000,
    btc_price_usd: 52_000,
  },
];

const groups: PurchaseGroup[] = [
  {
    id: "g1",
    name: "A",
    purchase_ids: ["p1"],
    allocations: [{ purchase_id: "p1", sats: 500_000, fees_sats: 0 }],
  },
  {
    id: "g2",
    name: "B",
    purchase_ids: ["p2"],
    allocations: [{ purchase_id: "p2", sats: 500_000, fees_sats: 0 }],
  },
];

const utxos: Utxo[] = [
  {
    id: "txidA#0",
    txid: "txidA",
    vout: 0,
    amount_sats: 500_000,
    wallet_id: "cold",
    address: "bc1qaaa",
    group_id: "g1",
    cost_basis_usd: 45_000,
  },
  {
    id: "txidB#0",
    txid: "txidB",
    vout: 0,
    amount_sats: 500_000,
    wallet_id: "cold",
    address: "bc1qbbb",
    group_id: "g2",
    cost_basis_usd: 52_000,
  },
];

describe("provenanceGraph", () => {
  it("builds L→R graph with purchases, transfer hub, fee, and dest wallet labels", () => {
    const applied = buildTransferResult(utxos, groups, purchases, {
      sourceUtxoIds: ["txidA#0", "txidB#0"],
      networkFeesSats: 1_200,
      address: "bc1qccc",
      walletId: "hot",
      transferDate: "2025-03-01T00:00:00Z",
      label: "Consolidate",
    });

    const graph = buildProvenanceGraph({
      focusUtxoId: applied.destinationUtxo.id,
      purchases,
      groups: applied.nextGroups,
      utxos: applied.nextUtxos,
      transfers: [applied.transfer],
      spends: [],
      wallets: [
        { id: "cold", name: "Cold storage" },
        { id: "hot", name: "Hot wallet" },
      ],
    });

    expect(graph.nodes.some((n) => n.kind === "purchase")).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "transfer")).toBe(true);
    expect(graph.nodes.some((n) => n.kind === "fee")).toBe(true);
    const dest = graph.nodes.find(
      (n) => n.kind === "utxo" && n.utxoId === applied.destinationUtxo.id,
    );
    expect(dest?.walletName).toBe("Hot wallet");

    const lineage = lineageNodeIds(graph, `utxo:${applied.destinationUtxo.id}`);
    expect(lineage.has("purchase:p1")).toBe(true);
    expect(lineage.has("purchase:p2")).toBe(true);
  });

  it("keeps a multi-hop lineage viewable after the destination is spent", () => {
    const first = buildTransferResult(utxos, groups, purchases, {
      sourceUtxoIds: ["txidA#0", "txidB#0"],
      networkFeesSats: 100,
      address: "bc1qhop1",
      walletId: "cold",
      transferDate: "2025-01-01T00:00:00Z",
      destinationTxid: "11".repeat(32),
      destinationVout: 0,
    });
    const second = buildTransferResult(
      first.nextUtxos,
      first.nextGroups,
      first.nextPurchases,
      {
        sourceUtxoIds: [first.destinationUtxo.id],
        networkFeesSats: 100,
        address: "bc1qhop2",
        walletId: "hot",
        transferDate: "2025-02-01T00:00:00Z",
        destinationTxid: "22".repeat(32),
        destinationVout: 0,
      },
    );
    const graph = buildProvenanceGraph({
      focusUtxoId: second.destinationUtxo.id,
      purchases,
      groups: second.nextGroups,
      utxos: [],
      transfers: [first.transfer, second.transfer],
      spends: [
        {
          id: "sale",
          utxo_ids: [second.destinationUtxo.id],
          total_sats: second.destinationUtxo.amount_sats,
          sell_price_usd: 100_000,
          exchange_vendor: "Exchange",
          spend_date: "2026-01-01T00:00:00Z",
        },
      ],
      wallets: [
        { id: "cold", name: "Cold" },
        { id: "hot", name: "Hot" },
      ],
    });
    expect(graph.nodes.filter((node) => node.kind === "transfer")).toHaveLength(2);
    expect(graph.nodes.some((node) => node.kind === "spend")).toBe(true);
    expect(graph.nodes.some((node) => node.id === "purchase:p1")).toBe(true);
  });
});

describe("tax lots after transfer", () => {
  it("keeps original purchase dates and ignores transfer as a spend", () => {
    const applied = buildTransferResult(utxos, groups, purchases, {
      sourceUtxoIds: ["txidA#0", "txidB#0"],
      networkFeesSats: 1_200,
      address: "bc1qccc",
      walletId: "hot",
      transferDate: "2025-03-01T00:00:00Z",
    });

    const byGroup = purchasesByGroupId(applied.nextPurchases, applied.nextGroups);
    const lots = buildTaxLotsForUtxo(applied.destinationUtxo, byGroup);
    const p1 = lots.find((l) => l.purchaseId === "p1");
    const p2 = lots.find((l) => l.purchaseId === "p2");
    expect(p1?.acquiredAt?.toISOString().startsWith("2024-01-10")).toBe(true);
    expect(p2?.acquiredAt?.toISOString().startsWith("2024-06-15")).toBe(true);

    // Transfer records are not spends — filing export only iterates spends.
    const transfers: Transfer[] = [applied.transfer];
    expect(transfers[0].network_fees_sats).toBe(1_200);
    expect(applied.nextUtxos).toHaveLength(1);
  });
});
