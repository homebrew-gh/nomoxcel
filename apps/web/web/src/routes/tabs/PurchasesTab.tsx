import { useEffect, useMemo, useState } from "react";
import { AddPurchasePanel } from "../../components/AddPurchasePanel";
import { ImportPurchasesPanel } from "../../components/ImportPurchasesPanel";
import { ConfirmDeletePanel } from "../../components/ConfirmDeletePanel";
import { CopyableText } from "../../components/CopyableText";
import { EditPurchasePanel } from "../../components/EditPurchasePanel";
import { OverlayPanel } from "../../components/OverlayPanel";
import { StatusBanner } from "../../components/StatusBanner";
import {
  DataPage,
  DataTable,
  EmptyState,
  MetricCard,
  MutedTableRow,
} from "../../components/DataPage";
import { formatCalendarDate, formatDate, formatUsd } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { satsToUsd, useBtcPrice } from "../../lib/btcPrice";
import type { Purchase } from "../../lib/appData";
import { unassignedPurchases as listUnassignedPurchases, unassignedSatsForPurchase } from "../../lib/purchaseAllocations";
import { useRelayData } from "../../lib/useRelayData";

const PAGE_SIZE = 10;

export function PurchasesTab() {
  const {
    purchases,
    purchaseGroups,
    purchasesUpdatedAt,
    recordCount,
    decryptedCount,
    loading,
    error,
    syncing,
    reload,
    addPurchase,
    addPurchasesBulk,
    updatePurchase,
    deletePurchase,
  } = useRelayData();
  const { usd: btcUsd } = useBtcPrice();
  const { unit, formatAmount } = useBtcUnit();
  const [query, setQuery] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [selectedPurchaseId, setSelectedPurchaseId] = useState<string | null>(null);
  const [editPurchase, setEditPurchase] = useState<Purchase | null>(null);
  const [deletePurchaseId, setDeletePurchaseId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
    setSelectedPurchaseId(null);
  }, [query]);

  const filteredPurchases = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return purchases;
    return purchases.filter((purchase) =>
      [
        purchase.exchange,
        purchase.purchase_date,
        purchase.reference_number,
        purchase.group_id,
      ]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q)),
    );
  }, [purchases, query]);

  const sortedPurchases = useMemo(
    () =>
      [...filteredPurchases].sort((a, b) =>
        b.purchase_date.localeCompare(a.purchase_date),
      ),
    [filteredPurchases],
  );

  const visiblePurchases = sortedPurchases.slice(0, visibleCount);
  const hiddenCount = sortedPurchases.length - visiblePurchases.length;

  const totalSats = purchases.reduce(
    (sum, purchase) => sum + purchase.btc_amount_sats,
    0,
  );
  const totalUsd = purchases.reduce(
    (sum, purchase) =>
      sum + (purchase.btc_amount_sats / 100_000_000) * purchase.btc_price_usd,
    0,
  );
  const avgBasisUsd = totalSats > 0 ? totalUsd / (totalSats / 100_000_000) : null;
  const unassignedEntries = useMemo(
    () => listUnassignedPurchases(purchases, purchaseGroups),
    [purchases, purchaseGroups],
  );
  const unassignedCount = unassignedEntries.length;

  return (
    <>
      <DataPage
        eyebrow="Buy / Spend"
        title="Purchases"
        description="Track acquisition lots from exchanges or self-custody records, then assign them to UTXOs on the UTXO tab."
        actions={
          <div className="flex gap-2">
            <button className="btn-ghost text-sm" onClick={reload} disabled={loading || syncing}>
              {loading ? "Loading…" : syncing ? "Syncing…" : "Refresh relay"}
            </button>
            <button
              className="btn-ghost text-sm"
              onClick={() => setShowImport(true)}
              disabled={syncing}
            >
              Import CSV
            </button>
            <button
              className="btn-primary text-sm"
              onClick={() => setShowAdd(true)}
              disabled={syncing}
            >
              Add purchase
            </button>
          </div>
        }
      >
        {!loading && !error && recordCount > 0 && purchases.length === 0 ? (
          <StatusBanner
            tone="warn"
            message={`Relay returned ${recordCount} encrypted record(s) (${decryptedCount} decrypted) but no purchase lots were parsed.`}
          />
        ) : null}

        <div className="grid gap-3 sm:grid-cols-3">
          <MetricCard
            label="Tracked purchases"
            value={String(purchases.length)}
            detail={
              unassignedCount > 0
                ? `${unassignedCount} unassigned on UTXO tab`
                : purchasesUpdatedAt
                  ? `Updated ${formatDate(purchasesUpdatedAt)}`
                  : "Loaded from io.nomoxcel.utxo.purchases"
            }
            tone="primary"
          />
          <MetricCard
            label={unit === "btc" ? "Acquired BTC" : "Acquired sats"}
            value={formatAmount(totalSats)}
            detail={
              unit === "btc"
                ? "Total BTC across purchase lots"
                : "Total sats across purchase lots"
            }
          />
          <MetricCard
            label="Average basis"
            value={formatUsd(avgBasisUsd)}
            detail="Weighted price per BTC"
          />
        </div>

        <section className="card p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-onSurface">Purchase lots</h2>
              <p className="mt-1 text-sm text-onSurfaceVariant">
                Tap a row for lot value, reference, and edit/delete actions.
              </p>
            </div>
            <input
              className="input sm:max-w-xs"
              placeholder="Filter by exchange, date, or reference"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          <DataTable
            columns={[
              "Date",
              "Exchange",
              "Sats",
              "BTC price",
              "Status",
              "Current value",
            ]}
          >
            {loading ? (
              <MutedTableRow colSpan={6}>Loading purchases from relay…</MutedTableRow>
            ) : sortedPurchases.length > 0 ? (
              visiblePurchases.flatMap((purchase) => {
                const selected = selectedPurchaseId === purchase.id;
                const lotValueUsd =
                  (purchase.btc_amount_sats / 100_000_000) * purchase.btc_price_usd;
                const currentValueUsd = satsToUsd(purchase.btc_amount_sats, btcUsd);
                const rows = [
                  <tr
                    key={purchase.id}
                    className={
                      selected
                        ? "cursor-pointer bg-primary/10 hover:bg-primary/15"
                        : "cursor-pointer hover:bg-surfaceVariant/60"
                    }
                    onClick={() =>
                      setSelectedPurchaseId(selected ? null : purchase.id)
                    }
                  >
                    <td className="px-4 py-3 text-onSurface">
                      {formatCalendarDate(purchase.purchase_date)}
                    </td>
                    <td className="px-4 py-3 text-onSurface">{purchase.exchange}</td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {formatAmount(purchase.btc_amount_sats)}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {formatUsd(purchase.btc_price_usd)}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {(() => {
                        const remaining = unassignedSatsForPurchase(purchase, purchaseGroups);
                        if (remaining <= 0) return "Assigned";
                        if (remaining < purchase.btc_amount_sats) return "Partial";
                        return "Unassigned";
                      })()}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {formatUsd(currentValueUsd)}
                    </td>
                  </tr>,
                ];
                if (selected) {
                  rows.push(
                    <tr key={`${purchase.id}-detail`} className="bg-surfaceVariant/40">
                      <td colSpan={6} className="px-4 py-3">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                            <span>
                              <span className="text-onSurfaceVariant">Lot value: </span>
                              <span className="text-onSurface">{formatUsd(lotValueUsd)}</span>
                            </span>
                            <span className="flex min-w-0 items-center gap-1">
                              <span className="shrink-0 text-onSurfaceVariant">
                                Reference:{" "}
                              </span>
                              <CopyableText
                                value={purchase.reference_number}
                                className="block max-w-[16rem]"
                              />
                            </span>
                          </div>
                          <div className="flex shrink-0 gap-2">
                            <button
                              type="button"
                              className="btn-ghost text-sm"
                              disabled={syncing}
                              onClick={(event) => {
                                event.stopPropagation();
                                setEditPurchase(purchase);
                              }}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn-ghost text-sm text-error"
                              disabled={syncing}
                              onClick={(event) => {
                                event.stopPropagation();
                                setDeletePurchaseId(purchase.id);
                              }}
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>,
                  );
                }
                return rows;
              })
            ) : (
              <MutedTableRow colSpan={6}>
                <EmptyState
                  title={query ? "No purchases match your filter" : "No purchases yet"}
                  description={
                    query
                      ? "Clear the filter to see every loaded purchase lot."
                      : "Add a purchase lot to track cost basis, then assign it on the UTXO tab."
                  }
                  action={
                    <button
                      className="btn-primary text-sm"
                      onClick={() => setShowAdd(true)}
                      disabled={syncing}
                    >
                      Add first purchase
                    </button>
                  }
                />
              </MutedTableRow>
            )}
          </DataTable>

          {!loading && sortedPurchases.length > PAGE_SIZE ? (
            <div className="flex flex-wrap items-center gap-2">
              {visibleCount > PAGE_SIZE ? (
                <button
                  type="button"
                  className="btn-ghost text-sm"
                  onClick={() => setVisibleCount(PAGE_SIZE)}
                >
                  Show recent {PAGE_SIZE}
                </button>
              ) : null}
              {hiddenCount > 0 ? (
                <>
                  <button
                    type="button"
                    className="btn-ghost text-sm"
                    onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                  >
                    Show next {Math.min(PAGE_SIZE, hiddenCount)}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost text-sm"
                    onClick={() => setVisibleCount(sortedPurchases.length)}
                  >
                    Show all ({sortedPurchases.length})
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </section>
      </DataPage>

      {showImport ? (
        <OverlayPanel
          title="Import purchases from CSV"
          wide
          onClose={() => setShowImport(false)}
        >
          <ImportPurchasesPanel
            busy={syncing}
            onClose={() => setShowImport(false)}
            onSubmit={addPurchasesBulk}
          />
        </OverlayPanel>
      ) : null}

      {showAdd ? (
        <OverlayPanel title="Add purchase" onClose={() => setShowAdd(false)}>
          <AddPurchasePanel
            busy={syncing}
            onClose={() => setShowAdd(false)}
            onSubmit={addPurchase}
          />
        </OverlayPanel>
      ) : null}

      {editPurchase ? (
        <OverlayPanel title="Edit purchase" onClose={() => setEditPurchase(null)}>
          <EditPurchasePanel
            purchase={editPurchase}
            busy={syncing}
            onClose={() => setEditPurchase(null)}
            onSubmit={async (input) => {
              await updatePurchase({ id: editPurchase.id, ...input });
              setEditPurchase(null);
            }}
          />
        </OverlayPanel>
      ) : null}

      {deletePurchaseId ? (
        <OverlayPanel
          title="Delete purchase?"
          onClose={() => !deleting && setDeletePurchaseId(null)}
        >
          <ConfirmDeletePanel
            message="This will remove the purchase from the list."
            busy={deleting || syncing}
            onCancel={() => setDeletePurchaseId(null)}
            onConfirm={async () => {
              setDeleting(true);
              try {
                await deletePurchase(deletePurchaseId);
                setDeletePurchaseId(null);
              } finally {
                setDeleting(false);
              }
            }}
          />
        </OverlayPanel>
      ) : null}
    </>
  );
}
