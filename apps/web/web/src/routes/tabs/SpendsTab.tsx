import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ConfirmDeletePanel } from "../../components/ConfirmDeletePanel";
import { EditSpendPanel } from "../../components/EditSpendPanel";
import { OverlayPanel } from "../../components/OverlayPanel";
import { ProvenanceFlowDiagram } from "../../components/ProvenanceFlowDiagram";
import { RecordSpendPanel } from "../../components/RecordSpendPanel";
import {
  DataPage,
  DataTable,
  EmptyState,
  MetricCard,
  MutedTableRow,
} from "../../components/DataPage";
import { formatCalendarDate, formatDate, formatUsd } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import type { Spend } from "../../lib/appData";
import { useHouseholdData } from "../../lib/householdData";

const PAGE_SIZE = 10;


export function SpendsTab() {
  const {
    spends,
    spendsUpdatedAt,
    loading,
    loadedAt,
    syncing,
    reload,
    updateSpend,
    recordSpend,
    deleteSpend,
    purchases,
    purchaseGroups,
    utxos,
    transfers,
    wallets,
  } = useHouseholdData();
  const { formatAmount } = useBtcUnit();
  const [editSpend, setEditSpend] = useState<Spend | null>(null);
  const [deleteSpendId, setDeleteSpendId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [provenanceUtxoId, setProvenanceUtxoId] = useState<string | null>(null);
  const [showRecordSpend, setShowRecordSpend] = useState(false);

  const sortedSpends = useMemo(
    () =>
      [...spends].sort((a, b) =>
        (b.spend_date ?? "").localeCompare(a.spend_date ?? ""),
      ),
    [spends],
  );

  const visibleSpends = sortedSpends.slice(0, visibleCount);
  const hiddenCount = sortedSpends.length - visibleSpends.length;

  const totals = useMemo(() => {
    let proceedsUsd = 0;
    let basisUsd = 0;
    let gainUsd = 0;
    let withBasis = 0;
    for (const spend of spends) {
      const proceeds = spendProceedsUsd(spend);
      const basis = spendBasisUsd(spend);
      proceedsUsd += proceeds;
      if (basis != null) {
        basisUsd += basis;
        gainUsd += proceeds - basis;
        withBasis += 1;
      }
    }
    return { proceedsUsd, basisUsd, gainUsd, withBasis };
  }, [spends]);

  const none = loadedAt !== null && spends.length === 0;

  return (
    <>
      <DataPage
        eyebrow="Buy / Spend"
        title="Spends"
        description="Sales and disposals with proceeds, cost basis, and gain/loss. Use Tax Filing Export for Form 8949 output."
        actions={none ? undefined : (
          <div className="flex gap-2">
            <button
              type="button"
              className="btn-primary text-sm"
              onClick={() => setShowRecordSpend(true)}
              disabled={syncing || utxos.length === 0}
            >
              Record spend
            </button>
            <button className="btn-ghost text-sm" onClick={reload} disabled={loading || syncing}>
              {loading ? "Loading…" : syncing ? "Syncing…" : "Refresh"}
            </button>
            <Link to="/app/home/insights/tax-filing-export" className="btn-ghost text-sm">
              Tax export →
            </Link>
          </div>
        )}
      >
        {none ? (
          utxos.length > 0 ? (
            <EmptyState
              title="No spends yet"
              description="Record one when you sell or spend bitcoin."
              action={
                <button type="button" className="btn-primary text-sm" onClick={() => setShowRecordSpend(true)} disabled={syncing}>
                  Record spend
                </button>
              }
            />
          ) : (
            <EmptyState title="No spends yet" description="Once you have a coin, record it here when you sell or spend bitcoin." />
          )
        ) : <>
        <div className="grid gap-3 sm:grid-cols-3">
          <MetricCard
            label="Spend records"
            value={String(spends.length)}
            detail={
              spendsUpdatedAt
                ? `Updated ${formatDate(spendsUpdatedAt)}`
                : "None yet"
            }
            tone="primary"
          />
          <MetricCard
            label="Total proceeds"
            value={formatUsd(totals.proceedsUsd)}
            detail="Net of sale fees where recorded"
          />
          <MetricCard
            label="Total gain / loss"
            value={formatUsd(totals.withBasis > 0 ? totals.gainUsd : null)}
            detail={
              totals.withBasis > 0
                ? `Basis on ${totals.withBasis} record(s)`
                : "Basis available when disposals include cost basis"
            }
            tone={totals.gainUsd >= 0 ? "success" : "warn"}
          />
        </div>

        <section className="card p-5 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-onSurface">Spend history</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              Record a sale here to snapshot immutable purchase lots and retire the selected
              outputs. Edits preserve those original lot snapshots.
            </p>
          </div>

          <DataTable
            columns={["Date", "Vendor", "Sats", "Proceeds", "Basis", "Gain / loss", ""]}
          >
            {loading ? (
              <MutedTableRow colSpan={7}>Loading spends…</MutedTableRow>
            ) : sortedSpends.length > 0 ? (
              visibleSpends.map((spend) => {
                const proceeds = spendProceedsUsd(spend);
                const basis = spendBasisUsd(spend);
                const gain = basis != null ? proceeds - basis : null;
                return (
                  <tr key={spend.id} className="hover:bg-surfaceVariant/60">
                    <td className="px-4 py-3 text-onSurface">
                      {formatCalendarDate(spend.spend_date)}
                    </td>
                    <td className="px-4 py-3 text-onSurface">{spend.exchange_vendor}</td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {formatAmount(spend.total_sats)}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {formatUsd(proceeds)}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">{formatUsd(basis)}</td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {gain != null ? formatUsd(gain) : "—"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          className="btn-ghost text-sm"
                          disabled={!spend.utxo_disposals?.[0]?.utxo_id}
                          onClick={() =>
                            setProvenanceUtxoId(
                              spend.utxo_disposals?.[0]?.utxo_id ?? null,
                            )
                          }
                        >
                          Provenance
                        </button>
                        <button
                          type="button"
                          className="btn-ghost text-sm"
                          disabled={syncing}
                          onClick={() => setEditSpend(spend)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="btn-ghost text-sm text-error"
                          disabled={syncing || !spend.utxo_disposals?.length}
                          title={
                            spend.utxo_disposals?.length
                              ? undefined
                              : "Cannot delete a spend without per-UTXO disposals"
                          }
                          onClick={() => setDeleteSpendId(spend.id)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            ) : (
              <MutedTableRow colSpan={7}>
                No spends.
              </MutedTableRow>
            )}
          </DataTable>

          {!loading && sortedSpends.length > PAGE_SIZE ? (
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
                    onClick={() => setVisibleCount(sortedSpends.length)}
                  >
                    Show all ({sortedSpends.length})
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </section>
        </>}
      </DataPage>

      {provenanceUtxoId ? (
        <OverlayPanel
          title="Spent UTXO provenance"
          size="xl"
          onClose={() => setProvenanceUtxoId(null)}
        >
          <ProvenanceFlowDiagram
            focusUtxoId={provenanceUtxoId}
            purchases={purchases}
            purchaseGroups={purchaseGroups}
            utxos={utxos}
            transfers={transfers}
            spends={spends}
            wallets={wallets}
            onClose={() => setProvenanceUtxoId(null)}
          />
        </OverlayPanel>
      ) : null}

      {showRecordSpend ? (
        <OverlayPanel
          title="Record spend"
          onClose={() => !syncing && setShowRecordSpend(false)}
        >
          <RecordSpendPanel
            utxos={utxos}
            purchases={purchases}
            purchaseGroups={purchaseGroups}
            busy={syncing}
            onClose={() => setShowRecordSpend(false)}
            onSubmit={recordSpend}
          />
        </OverlayPanel>
      ) : null}

      {editSpend ? (
        <OverlayPanel title="Edit spend" onClose={() => setEditSpend(null)}>
          <EditSpendPanel
            spend={editSpend}
            busy={syncing}
            onClose={() => setEditSpend(null)}
            onSubmit={async (input) => {
              await updateSpend({ id: editSpend.id, ...input });
              setEditSpend(null);
            }}
          />
        </OverlayPanel>
      ) : null}

      {deleteSpendId ? (
        <OverlayPanel
          title="Delete this spend?"
          onClose={() => !deleting && setDeleteSpendId(null)}
        >
          <ConfirmDeletePanel
            message={
              "This undoes the sale: its coins come back exactly as they were, with their purchase lots, wallet and labels."
            }
            busy={deleting || syncing}
            onCancel={() => setDeleteSpendId(null)}
            onConfirm={async () => {
              setDeleting(true);
              try {
                await deleteSpend(deleteSpendId);
                setDeleteSpendId(null);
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

function spendProceedsUsd(spend: Spend): number {
  const gross = spend.total_sats * (spend.sell_price_usd / 100_000_000);
  return spend.sale_fees_usd != null ? gross - spend.sale_fees_usd : gross;
}

function spendBasisUsd(spend: Spend): number | null {
  const disposals = spend.utxo_disposals;
  if (!disposals?.length) return null;
  const total = disposals.reduce((sum, disposal) => sum + (disposal.cost_basis_usd ?? 0), 0);
  return total > 0 ? total : null;
}
