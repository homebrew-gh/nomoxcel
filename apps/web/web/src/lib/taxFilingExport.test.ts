import { describe, expect, it } from "vitest";
import type { Spend } from "./appData";
import { runTaxFilingExport, shownTaxYear } from "./taxFilingExport";

type Disposal = NonNullable<Spend["utxo_disposals"]>[number];
type Lots = NonNullable<Disposal["lots"]>;

function spend(lots: Lots): Spend {
  return {
    id: "sale",
    utxo_ids: ["retired#0"],
    total_sats: lots.reduce((sum, lot) => sum + lot.sats_disposed, 0),
    sell_price_usd: 100_000,
    exchange_vendor: "Exchange",
    spend_date: "2026-07-01T00:00:00Z",
    utxo_disposals: [
      {
        utxo_id: "retired#0",
        sats_disposed: lots.reduce((sum, lot) => sum + lot.sats_disposed, 0),
        cost_basis_usd: lots.reduce((sum, lot) => sum + lot.basis_usd, 0),
        lots,
      },
    ],
  };
}

describe("tax filing immutable lots", () => {
  it("exports original dates and basis after the UTXO is retired", () => {
    const result = runTaxFilingExport({
      taxYear: "2026",
      spends: [
        spend([
          {
            purchase_id: "p1",
            acquired_at: "2022-01-02T00:00:00Z",
            sats_disposed: 60,
            basis_usd: 12,
            is_fallback: false,
          },
          {
            purchase_id: null,
            acquired_at: "2023-03-04T00:00:00Z",
            sats_disposed: 40,
            basis_usd: 8,
            is_fallback: true,
          },
        ]),
      ],
      utxos: [],
      purchases: [],
      purchaseGroups: [],
      transfers: [],
    });
    expect(result.rows.map((row) => row.dateAcquiredLabel)).toEqual([
      "Jan 2, 2022",
      "Mar 4, 2023",
    ]);
    expect(result.summary.totalBasisUsd).toBe(20);
    expect(result.rows.map((row) => row.satsDisposed)).toEqual([60, 40]);
  });

  it("uses only the disposed partial-lot basis", () => {
    const result = runTaxFilingExport({
      taxYear: "2026",
      spends: [
        spend([
          {
            purchase_id: "p1",
            acquired_at: "2024-01-01T00:00:00Z",
            sats_disposed: 40,
            basis_usd: 20,
            is_fallback: false,
          },
        ]),
      ],
      utxos: [
        {
          id: "retired#0",
          txid: "retired",
          vout: 0,
          amount_sats: 60,
          cost_basis_usd: 50_000_000,
        },
      ],
      purchases: [],
      purchaseGroups: [],
      transfers: [],
    });
    expect(result.summary.totalBasisUsd).toBe(20);
    expect(result.rows).toHaveLength(1);
  });
});

describe("the tax year shown", () => {
  it("follows the sales once they have loaded, until one is picked", () => {
    expect(shownTaxYear(null, [], "2026")).toBe("2026");
    expect(shownTaxYear(null, ["2024", "2023"], "2026")).toBe("2024");
    expect(shownTaxYear(null, ["2026", "2024"], "2026")).toBe("2026");
    expect(shownTaxYear("2023", ["2024", "2023"], "2026")).toBe("2023");
  });

  it("is always one the picker offers, even after a year's last sale is deleted", () => {
    expect(shownTaxYear("2023", ["2024"], "2026")).toBe("2024");
  });
});
