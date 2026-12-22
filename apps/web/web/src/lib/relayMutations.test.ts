import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import {
  assertUtxoMutationAllowed,
  computeRecordSpendResult,
  finalizePendingTransferDestination,
  publishFinalizePendingTransferDestination,
  publishApplyTransfer,
  publishRecordSpend,
  publishUpdateSpend,
} from "./relayMutations";
import { buildTransferResult, canReverseTransfer } from "./transferMath";
import { runTaxFilingExport } from "./taxFilingExport";
import { buildProvenanceGraph } from "./provenanceGraph";
import { D_TAG_TRANSFERS, parseRelayData } from "./appData";

afterEach(() => vi.restoreAllMocks());
const txid = "ab".repeat(32);

function pendingTransfer() {
  return buildTransferResult(
    [{
      id: "a#0",
      txid: "a",
      vout: 0,
      amount_sats: 100,
      received_at: "2024-01-01T00:00:00Z",
    }],
    [],
    [],
    {
      sourceUtxoIds: ["a#0"],
      networkFeesSats: 1,
      address: "bc1qdest",
      walletId: "wallet",
      transferDate: "2026-01-01T00:00:00Z",
    },
  );
}

describe("transfer destination protections", () => {
  it("blocks generic edits and deletion", () => {
    const result = pendingTransfer();
    expect(() =>
      assertUtxoMutationAllowed(
        result.destinationUtxo.id,
        [result.transfer],
        "edit",
      ),
    ).toThrow(/cannot be edited/);
    expect(() =>
      assertUtxoMutationAllowed(
        result.destinationUtxo.id,
        [result.transfer],
        "delete",
      ),
    ).toThrow(/reversing/);
  });

  it("finalizes both transfer and active UTXO and rejects collisions", () => {
    const result = pendingTransfer();
    const finalized = finalizePendingTransferDestination(
      result.transfer,
      result.nextUtxos,
      txid,
      2,
    );
    expect(finalized.transfer.destination.utxo_id).toBe(`${txid}#2`);
    expect(finalized.utxos[0].id).toBe(`${txid}#2`);
    expect(finalized.transfer.revision).toBe(2);
    expect(() =>
      finalizePendingTransferDestination(
        result.transfer,
        [...result.nextUtxos, { id: `${txid}#2`, txid, vout: 2, amount_sats: 1 }],
        txid,
        2,
      ),
    ).toThrow(/already exists/);
    expect(() =>
      finalizePendingTransferDestination(
        result.transfer,
        result.nextUtxos,
        txid,
        -1,
      ),
    ).toThrow(/nonnegative/);
  });

  it("blocks pending dependencies, then allows spend or onward transfer after finalization", () => {
    const pending = pendingTransfer();
    expect(() =>
      buildTransferResult(
        pending.nextUtxos,
        pending.nextGroups,
        [],
        {
          sourceUtxoIds: [pending.destinationUtxo.id],
          networkFeesSats: 0,
          address: "bc1qnext",
          walletId: "wallet",
          transferDate: "2026-02-01T00:00:00Z",
        },
        [],
        [pending.transfer],
      ),
    ).toThrow(/cannot be transferred.*finalized/i);
    expect(() =>
      computeRecordSpendResult(pending.nextUtxos, pending.nextGroups, [], [], {
        disposals: [{ utxoId: pending.destinationUtxo.id, satsDisposed: 1 }],
        sellPriceUsd: 1,
        exchangeVendor: "Vendor",
      }),
    ).toThrow(/cannot be spent.*finalized/i);

    const finalized = finalizePendingTransferDestination(
      pending.transfer,
      pending.nextUtxos,
      txid,
      4,
    );
    expect(() =>
      buildTransferResult(finalized.utxos, pending.nextGroups, [], {
        sourceUtxoIds: [`${txid}#4`],
        networkFeesSats: 0,
        address: "bc1qnext",
        walletId: "wallet",
        transferDate: "2026-02-01T00:00:00Z",
        destinationTxid: "cd".repeat(32),
        destinationVout: 0,
      }),
    ).not.toThrow();
    expect(() =>
      computeRecordSpendResult(finalized.utxos, pending.nextGroups, [], [], {
        disposals: [{ utxoId: `${txid}#4`, satsDisposed: 1 }],
        sellPriceUsd: 1,
        exchangeVendor: "Vendor",
      }),
    ).not.toThrow();
  });

  it("publishes finalization with consistent graph and reverse references", async () => {
    vi.spyOn(api, "publishAppData").mockResolvedValue({ event_id: "event" });
    const pending = pendingTransfer();
    const finalized = await publishFinalizePendingTransferDestination(
      pending.nextUtxos,
      [pending.transfer],
      pending.transfer.id,
      txid,
      3,
    );
    expect(finalized.nextUtxos[0].id).toBe(`${txid}#3`);
    expect(finalized.nextTransfers[0].destination.utxo_id).toBe(`${txid}#3`);
    expect(
      canReverseTransfer(
        finalized.transfer,
        finalized.nextUtxos,
        finalized.nextTransfers,
        [],
      ).ok,
    ).toBe(true);
    const graph = buildProvenanceGraph({
      focusUtxoId: `${txid}#3`,
      purchases: [],
      groups: pending.nextGroups,
      utxos: finalized.nextUtxos,
      transfers: finalized.nextTransfers,
      spends: [],
      wallets: [],
    });
    expect(graph.nodes.some((node) => node.id === `utxo:${txid}#3`)).toBe(true);
    const retried = await publishFinalizePendingTransferDestination(
      finalized.nextUtxos,
      finalized.nextTransfers,
      pending.transfer.id,
      txid,
      3,
    );
    expect(retried.transfer.revision).toBe(finalized.transfer.revision);
    const reconciledAfterMarkerOnly =
      await publishFinalizePendingTransferDestination(
        pending.nextUtxos,
        finalized.nextTransfers,
        pending.transfer.id,
        txid,
        3,
      );
    expect(reconciledAfterMarkerOnly.nextUtxos.map((utxo) => utxo.id)).toEqual([
      `${txid}#3`,
    ]);
  });
});

describe("production spend recording", () => {
  it("publishes immutable snapshots retained after retirement and edits", async () => {
    const publish = vi
      .spyOn(api, "publishAppData")
      .mockResolvedValue({ event_id: "event" });
    const purchases = [
      {
        id: "p1",
        exchange: "A",
        purchase_date: "2022-01-02T00:00:00Z",
        btc_amount_sats: 60,
        btc_price_usd: 20_000_000,
      },
      {
        id: "p2",
        exchange: "B",
        purchase_date: "2023-03-04T00:00:00Z",
        btc_amount_sats: 40,
        btc_price_usd: 30_000_000,
      },
    ];
    const groups = [{
      id: "g",
      name: "Lots",
      purchase_ids: ["p1", "p2"],
      allocations: [
        { purchase_id: "p1", sats: 60, fees_sats: 0 },
        { purchase_id: "p2", sats: 40, fees_sats: 0 },
      ],
      created_at: "2023-03-05T00:00:00Z",
    }];
    const utxos = [{
      id: "retired#0",
      txid: "retired",
      vout: 0,
      amount_sats: 100,
      group_id: "g",
      received_at: "2023-03-05T00:00:00Z",
    }];

    const recorded = await publishRecordSpend(utxos, groups, purchases, [], {
      disposals: [{ utxoId: "retired#0", satsDisposed: 100 }],
      sellPriceUsd: 100_000,
      exchangeVendor: "Exchange",
      spendDate: "2026-07-01T00:00:00Z",
    });
    expect(recorded.nextUtxos).toEqual([]);
    expect(recorded.spend.utxo_disposals?.[0].lots).toMatchObject([
      { purchase_id: "p1", acquired_at: "2022-01-02T00:00:00.000Z", sats_disposed: 60 },
      { purchase_id: "p2", acquired_at: "2023-03-04T00:00:00.000Z", sats_disposed: 40 },
    ]);
    const originalLots = structuredClone(recorded.spend.utxo_disposals?.[0].lots);
    await publishUpdateSpend(recorded.nextSpends, {
      ...recorded.spend,
      sell_price_usd: 110_000,
      memo: "edited",
    });
    expect(recorded.spend.utxo_disposals?.[0].lots).toEqual(originalLots);

    const exported = runTaxFilingExport({
      taxYear: "2026",
      spends: recorded.nextSpends,
      utxos: [],
      purchases: [],
      purchaseGroups: [],
      transfers: [],
    });
    expect(exported.rows.map((row) => row.dateAcquiredLabel)).toEqual([
      "Jan 2, 2022",
      "Mar 4, 2023",
    ]);
    expect(exported.summary.totalBasisUsd).toBeCloseTo(24);
    expect(
      publish.mock.calls.some(([body]) => body.plaintext.includes('"utxo_disposals"')),
    ).toBe(true);
    const intentEvent = publish.mock.calls.find(([body]) =>
      body.plaintext.includes('"status":"intent"'),
    )?.[0];
    expect(intentEvent).toBeTruthy();
    const parsedIntent = parseRelayData([{
      event_id: "intent",
      d_tag: intentEvent!.d_tag,
      ciphertext: "",
      plaintext: intentEvent!.plaintext,
    }]);
    expect(parsedIntent.spends).toMatchObject([
      { id: recorded.spend.id, status: "intent" },
    ]);
    expect(parsedIntent.errors).toEqual([]);
  });

  it("recovers from failure after durable intent without losing or double applying", async () => {
    const utxos = [{
      id: "recover#0",
      txid: "recover",
      vout: 0,
      amount_sats: 100,
      received_at: "2024-01-01T00:00:00Z",
    }];
    const input = {
      disposals: [{ utxoId: "recover#0", satsDisposed: 40 }],
      sellPriceUsd: 50_000,
      exchangeVendor: "Vendor",
      spendDate: "2026-01-01T00:00:00Z",
    };
    const publish = vi
      .spyOn(api, "publishAppData")
      .mockResolvedValueOnce({ event_id: "intent" })
      .mockRejectedValueOnce(new Error("projection interrupted"));
    await expect(
      publishRecordSpend(utxos, [], [], [], input),
    ).rejects.toThrow(/projection interrupted/);
    const intentPayload = JSON.parse(
      publish.mock.calls[0][0].plaintext,
    ) as { spends: Array<Record<string, unknown>> };
    const intent = intentPayload.spends[0];
    expect(intent).toMatchObject({
      status: "intent",
      total_sats: 40,
    });
    expect(intent.source_snapshots).toBeTruthy();
    expect(intent.utxo_disposals).toBeTruthy();

    publish.mockResolvedValue({ event_id: "reconciled" });
    const recovered = await publishRecordSpend(
      utxos,
      [],
      [],
      [intent as never],
      input,
    );
    expect(recovered.nextUtxos).toMatchObject([
      { id: "recover#0", amount_sats: 60 },
    ]);
    expect(recovered.nextSpends).toHaveLength(1);
    expect(recovered.nextSpends[0]).toMatchObject({
      id: intent.id,
      operation_id: intent.operation_id,
      status: "committed",
      total_sats: 40,
    });
  });

  it("publishes a partial multi-lot disposal and onward transfer without double count", async () => {
    const publish = vi
      .spyOn(api, "publishAppData")
      .mockResolvedValue({ event_id: "event" });
    const purchases = [
      {
        id: "p1",
        exchange: "A",
        purchase_date: "2021-01-02T00:00:00Z",
        btc_amount_sats: 60,
        btc_price_usd: 20_000_000,
      },
      {
        id: "p2",
        exchange: "B",
        purchase_date: "2022-03-04T00:00:00Z",
        btc_amount_sats: 40,
        btc_price_usd: 30_000_000,
      },
    ];
    const groups = [{
      id: "g",
      name: "Lots",
      purchase_ids: ["p1", "p2"],
      allocations: [
        { purchase_id: "p1", sats: 60, fees_sats: 0 },
        { purchase_id: "p2", sats: 40, fees_sats: 0 },
      ],
      created_at: "2023-01-01T00:00:00Z",
    }];
    const source = [{
      id: "source#0",
      txid: "source",
      vout: 0,
      amount_sats: 100,
      group_id: "g",
      received_at: "2023-01-01T00:00:00Z",
    }];
    const first = buildTransferResult(source, groups, purchases, {
      sourceUtxoIds: ["source#0"],
      networkFeesSats: 0,
      address: "bc1qfirst",
      walletId: "cold",
      transferDate: "2024-01-01T00:00:00Z",
      destinationTxid: "11".repeat(32),
      destinationVout: 0,
    });
    const spent = await publishRecordSpend(
      first.nextUtxos,
      first.nextGroups,
      first.nextPurchases,
      [],
      {
        disposals: [{ utxoId: first.destinationUtxo.id, satsDisposed: 40 }],
        sellPriceUsd: 60_000,
        exchangeVendor: "Vendor",
        spendDate: "2026-01-01T00:00:00Z",
      },
    );
    const onward = await publishApplyTransfer(
      spent.nextUtxos,
      spent.nextGroups,
      spent.nextPurchases,
      [first.transfer],
      {
        sourceUtxoIds: [spent.nextUtxos[0].id],
        networkFeesSats: 0,
        address: "bc1qsecond",
        walletId: "cold",
        transferDate: "2026-02-01T00:00:00Z",
        destinationTxid: "22".repeat(32),
        destinationVout: 1,
      },
    );
    expect(onward.transfer.destination.amount_sats).toBe(60);
    expect(
      onward.transfer.destination.allocations.reduce(
        (sum, allocation) => sum + allocation.sats,
        0,
      ),
    ).toBe(60);
    expect(
      onward.transfer.destination.allocations.map((allocation) =>
        allocation.acquired_at?.slice(0, 10),
      ),
    ).toEqual(["2021-01-02", "2022-03-04"]);
    expect(
      (spent.spend.utxo_disposals?.[0].lots ?? []).reduce(
        (sum, lot) => sum + lot.sats_disposed,
        0,
      ) + onward.transfer.destination.amount_sats,
    ).toBe(100);
    const committedTransferEvent = [...publish.mock.calls]
      .reverse()
      .map(([body]) => body)
      .find(
        (body) =>
          body.d_tag === D_TAG_TRANSFERS &&
          body.plaintext.includes(onward.transfer.id) &&
          body.plaintext.includes('"status":"committed"'),
      );
    expect(committedTransferEvent).toBeTruthy();
    const parsedTransfer = parseRelayData([{
      event_id: "transfer",
      d_tag: D_TAG_TRANSFERS,
      ciphertext: "",
      plaintext: committedTransferEvent!.plaintext,
    }]);
    expect(parsedTransfer.transfers.some(
      (transfer) => transfer.id === onward.transfer.id,
    )).toBe(true);
    expect(parsedTransfer.errors).toEqual([]);
  });
});
