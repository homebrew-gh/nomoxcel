import { useEffect, useMemo, useState } from "react";
import { AssignPurchasesPanel } from "../../components/AssignPurchasesPanel";
import { ConfirmDeletePanel } from "../../components/ConfirmDeletePanel";
import { CopyableText } from "../../components/CopyableText";
import { EditUtxoPanel } from "../../components/EditUtxoPanel";
import { FinalizeTransferPanel } from "../../components/FinalizeTransferPanel";
import { OverlayPanel } from "../../components/OverlayPanel";
import { ProvenanceFlowDiagram } from "../../components/ProvenanceFlowDiagram";
import { TransferPanel } from "../../components/TransferPanel";
import {
  DataPage,
  DataTable,
  EmptyState,
  MetricCard,
  MutedTableRow,
} from "../../components/DataPage";
import {
  formatCalendarDate,
  formatDate,
  formatUsd,
  formatUsdPerBtc,
  formatUtxoPrimaryLabel,
} from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import {
  fundDisplayName,
  walletDisplayName,
  type Transfer,
  type Utxo,
} from "../../lib/appData";
import {
  compareUtxosByReceivedDate,
  purchasesByGroupId,
  utxoCostBasisPerBtc,
  utxoCostBasisUsdTotal,
} from "../../lib/costBasis";
import { unassignedPurchases as listUnassignedPurchases } from "../../lib/purchaseAllocations";
import { useRelayData } from "../../lib/useRelayData";
import {
  canReverseTransfer,
  canSelectUtxoForTransfer,
  transferCreatingUtxo,
} from "../../lib/transferMath";

export function UtxoTab() {
  const {
    purchases,
    purchaseGroups,
    utxos,
    utxosUpdatedAt,
    wallets,
    funds,
    transfers,
    spends,
    loading,
    error,
    errors,
    syncing,
    syncError,
    reload,
    assignPurchasesToUtxo,
    updateUtxo,
    deleteUtxo,
    applyTransfer,
    reverseTransferById,
    finalizeTransferDestination,
    clearSyncError,
  } = useRelayData();
  const { unit, formatAmount } = useBtcUnit();
  const [query, setQuery] = useState("");
  const [walletFilter, setWalletFilter] = useState("all");
  const [selectedPurchaseIds, setSelectedPurchaseIds] = useState<Set<string>>(new Set());
  const [showAssign, setShowAssign] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [editUtxo, setEditUtxo] = useState<Utxo | null>(null);
  const [deleteConfirmUtxoId, setDeleteConfirmUtxoId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedUtxoId, setSelectedUtxoId] = useState<string | null>(null);
  const [transferSelection, setTransferSelection] = useState<Set<string>>(new Set());
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [provenanceUtxoId, setProvenanceUtxoId] = useState<string | null>(null);
  const [finalizeTransfer, setFinalizeTransfer] = useState<Transfer | null>(null);

  useEffect(() => {
    setSelectedUtxoId(null);
  }, [query, walletFilter]);

  const purchasesByGroup = useMemo(
    () => purchasesByGroupId(purchases, purchaseGroups),
    [purchases, purchaseGroups],
  );

  const unassignedPurchases = useMemo(
    () => listUnassignedPurchases(purchases, purchaseGroups),
    [purchases, purchaseGroups],
  );

  const selectedAssignRows = useMemo(
    () =>
      unassignedPurchases.filter((entry) => selectedPurchaseIds.has(entry.purchase.id)),
    [selectedPurchaseIds, unassignedPurchases],
  );

  const walletOptions = useMemo(() => {
    const ids = new Set(
      utxos.map((utxo) => utxo.wallet_id).filter(Boolean) as string[],
    );
    return wallets
      .filter((wallet) => ids.has(wallet.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [utxos, wallets]);

  const filteredUtxos = useMemo(() => {
    const q = query.trim().toLowerCase();
    return utxos.filter((utxo) => {
      const walletMatches =
        walletFilter === "all" ||
        (walletFilter === "unassigned" && !utxo.wallet_id) ||
        utxo.wallet_id === walletFilter;
      const walletName = walletDisplayName(utxo.wallet_id, wallets);
      const fundName = fundDisplayName(utxo.fund_id, funds);
      const queryMatches =
        !q ||
        [
          utxo.txid,
          String(utxo.vout),
          utxo.label,
          utxo.address,
          walletName,
          fundName,
        ]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(q));
      return walletMatches && queryMatches;
    });
  }, [funds, query, utxos, walletFilter, wallets]);

  const sortedUtxos = useMemo(
    () =>
      [...filteredUtxos].sort((a, b) =>
        compareUtxosByReceivedDate(a, b, "newest"),
      ),
    [filteredUtxos],
  );

  const walletBreakdown = useMemo(() => {
    const totals = new Map<string, number>();
    for (const utxo of utxos) {
      const key = utxo.wallet_id ?? "";
      totals.set(key, (totals.get(key) ?? 0) + utxo.amount_sats);
    }
    return Array.from(totals.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([walletId, sats]) => ({
        walletId,
        label: walletDisplayName(walletId || null, wallets),
        sats,
      }));
  }, [utxos, wallets]);

  const totalSats = utxos.reduce((sum, utxo) => sum + utxo.amount_sats, 0);
  const assignedBasisUsd = utxos.reduce(
    (sum, utxo) => sum + utxoCostBasisUsdTotal(utxo, purchasesByGroup),
    0,
  );
  const unassignedSats = utxos
    .filter((utxo) => utxoCostBasisUsdTotal(utxo, purchasesByGroup) <= 0)
    .reduce((sum, utxo) => sum + utxo.amount_sats, 0);

  const togglePurchase = (id: string, selected: boolean) => {
    setSelectedPurchaseIds((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleTransferSelect = (id: string, selected: boolean) => {
    const utxo = utxos.find((candidate) => candidate.id === id);
    if (utxo && !canSelectUtxoForTransfer(utxo, transfers)) return;
    setTransferSelection((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectableForTransfer = useMemo(
    () =>
      sortedUtxos.filter((utxo) => canSelectUtxoForTransfer(utxo, transfers)),
    [sortedUtxos, transfers],
  );

  const selectedForTransfer = useMemo(
    () =>
      utxos.filter(
        (utxo) =>
          transferSelection.has(utxo.id) &&
          canSelectUtxoForTransfer(utxo, transfers),
      ),
    [transferSelection, transfers, utxos],
  );

  const allVisibleSelected =
    selectableForTransfer.length > 0 &&
    selectableForTransfer.every((utxo) => transferSelection.has(utxo.id));

  return (
    <>
      {assigning || deleting || transferring ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 pointer-events-auto">
          <div className="card px-6 py-5 text-center">
            <p className="text-onSurface font-medium">
              {assigning
                ? "Assigning purchases…"
                : transferring
                  ? "Publishing transfer…"
                  : "Deleting UTXO…"}
            </p>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              {assigning
                ? "Publishing UTXO, group, and purchase updates to relay."
                : transferring
                  ? "Publishing transfer, UTXO, and purchase group updates to relay."
                  : "Publishing UTXO and purchase updates to relay."}
            </p>
          </div>
        </div>
      ) : null}

      <DataPage
        eyebrow="Coins"
        title="UTXOs"
        description="Assign unassigned purchase lots to tracked coins. Pending coins use a placeholder txid until linked on-chain."
        actions={
          <button className="btn-ghost text-sm" onClick={reload} disabled={loading || syncing}>
            {loading ? "Loading…" : syncing ? "Syncing…" : "Refresh relay"}
          </button>
        }
      >
        {error ? <StatusBanner tone="error" message={error} /> : null}
        {syncError ? (
          <StatusBanner
            tone="error"
            message={syncError}
            action={
              <button type="button" className="btn-ghost text-sm" onClick={clearSyncError}>
                Dismiss
              </button>
            }
          />
        ) : null}
        {errors.length > 0 ? (
          <StatusBanner
            tone="warn"
            message={`${errors.length} relay record(s) could not be decrypted or parsed.`}
          />
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            label="Tracked UTXOs"
            value={String(utxos.length)}
            detail={
              utxosUpdatedAt
                ? `Updated ${formatDate(utxosUpdatedAt)}`
                : "Loaded from io.nomoxcel.utxo.utxos"
            }
            tone="primary"
          />
          <MetricCard
            label={unit === "btc" ? "Total BTC" : "Total sats"}
            value={formatAmount(totalSats)}
            detail="Spendable tracked balance"
          />
          <MetricCard
            label="Assigned basis"
            value={formatUsd(assignedBasisUsd || null)}
            detail="Purchase lots mapped"
          />
          <MetricCard
            label="Unassigned lots"
            value={String(unassignedPurchases.length)}
            detail={
              unassignedPurchases.length > 0
                ? formatAmount(
                    unassignedPurchases.reduce(
                      (sum, entry) => sum + entry.unassignedSats,
                      0,
                    ),
                  )
                : "All purchases assigned"
            }
            tone={unassignedPurchases.length > 0 ? "warn" : "default"}
          />
        </div>

        <section className="card p-5 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-onSurface">Unassigned purchases</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              Select purchase lots, specify how many sats from each go into this UTXO, then assign.
              Partial assignments stay in this list until fully allocated.
            </p>
          </div>
          {unassignedPurchases.length === 0 ? (
            <p className="text-sm text-onSurfaceVariant">
              No unassigned purchases. Add purchases on the Purchases tab.
            </p>
          ) : (
            <>
              <button
                type="button"
                className="btn-ghost text-sm"
                onClick={() =>
                  setSelectedPurchaseIds(
                    new Set(unassignedPurchases.map((entry) => entry.purchase.id)),
                  )
                }
              >
                Select all
              </button>
              <div className="space-y-2">
                {unassignedPurchases.map((entry) => (
                  <label
                    key={entry.purchase.id}
                    className="flex items-center gap-3 rounded-card border border-outline bg-bg px-3 py-2 text-sm cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedPurchaseIds.has(entry.purchase.id)}
                      onChange={(event) =>
                        togglePurchase(entry.purchase.id, event.target.checked)
                      }
                    />
                    <span className="text-onSurface">
                      {entry.purchase.exchange} — {formatAmount(entry.unassignedSats)} unassigned
                      {entry.unassignedSats < entry.purchase.btc_amount_sats
                        ? ` of ${formatAmount(entry.purchase.btc_amount_sats)}`
                        : ""}{" "}
                      — {formatCalendarDate(entry.purchase.purchase_date)}
                    </span>
                  </label>
                ))}
              </div>
              <button
                type="button"
                className="btn-primary text-sm"
                disabled={selectedPurchaseIds.size === 0 || syncing}
                onClick={() => setShowAssign(true)}
              >
                Assign purchases
              </button>
            </>
          )}
        </section>

        <section className="card p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold text-onSurface">Coin List</h2>
              <p className="mt-1 text-sm text-onSurfaceVariant">
                Select coins to transfer/consolidate (non-taxable). Tap a row for
                edit, provenance, and delete. Cost basis is the weighted average
                from assigned purchase lots.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className="btn-ghost text-sm"
                disabled={selectableForTransfer.length === 0}
                onClick={() => {
                  if (allVisibleSelected) {
                    setTransferSelection(new Set());
                    return;
                  }
                  setTransferSelection(
                    new Set(selectableForTransfer.map((utxo) => utxo.id)),
                  );
                }}
              >
                {allVisibleSelected ? "Clear selection" : "Select all visible"}
              </button>
              <button
                type="button"
                className="btn-primary text-sm"
                disabled={
                  syncing ||
                  wallets.length === 0 ||
                  selectedForTransfer.length === 0
                }
                title={
                  wallets.length === 0
                    ? "Add a wallet in Settings before transferring."
                    : selectedForTransfer.length === 0
                      ? "Select one or more UTXOs to consolidate or move."
                      : undefined
                }
                onClick={() => setShowTransfer(true)}
              >
                Transfer / consolidate
                {selectedForTransfer.length > 0
                  ? ` (${selectedForTransfer.length})`
                  : ""}
              </button>
              <select
                className="input w-auto min-w-32 text-sm"
                value={walletFilter}
                onChange={(event) => setWalletFilter(event.target.value)}
              >
                <option value="all">All wallets</option>
                <option value="unassigned">Unassigned wallet</option>
                {walletOptions.map((wallet) => (
                  <option key={wallet.id} value={wallet.id}>
                    {wallet.name}
                  </option>
                ))}
              </select>
              <input
                className="input sm:max-w-xs"
                placeholder="Filter label or txid"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
          </div>

          <DataTable
            columns={[
              "Select",
              "Coin",
              "Sats",
              "Wallet",
              "Fund",
              "Cost basis ($/BTC)",
              "Received",
            ]}
          >
            {loading ? (
              <MutedTableRow colSpan={7}>Loading UTXOs from relay…</MutedTableRow>
            ) : sortedUtxos.length > 0 ? (
              sortedUtxos.flatMap((utxo) => {
                const selected = selectedUtxoId === utxo.id;
                const checkedForTransfer = transferSelection.has(utxo.id);
                const transferSelectable = canSelectUtxoForTransfer(
                  utxo,
                  transfers,
                );
                const createdByTransfer = transferCreatingUtxo(
                  transfers,
                  utxo.id,
                );
                const lotBasisUsd = utxoCostBasisUsdTotal(utxo, purchasesByGroup);
                const basisPerBtc = utxoCostBasisPerBtc(utxo, purchasesByGroup);
                const rows = [
                  <tr
                    key={utxo.id}
                    className={
                      checkedForTransfer
                        ? "cursor-pointer bg-primary/15 hover:bg-primary/20"
                        : selected
                          ? "cursor-pointer bg-primary/10 hover:bg-primary/15"
                          : "cursor-pointer hover:bg-surfaceVariant/60"
                    }
                    onClick={() => setSelectedUtxoId(selected ? null : utxo.id)}
                  >
                    <td
                      className="px-4 py-3"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <label className="flex h-8 w-8 cursor-pointer items-center justify-center">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-primary"
                          checked={checkedForTransfer}
                          disabled={!transferSelectable}
                          title={
                            transferSelectable
                              ? "Select this UTXO to consolidate or move"
                              : "Finalize the original transfer destination before transferring onward."
                          }
                          onChange={(event) =>
                            toggleTransferSelect(utxo.id, event.target.checked)
                          }
                          aria-label={`Select ${utxo.id} for transfer`}
                        />
                      </label>
                    </td>
                    <td className="px-4 py-3 text-onSurface">
                      <div className="font-medium">{formatUtxoPrimaryLabel(utxo)}</div>
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {formatAmount(utxo.amount_sats)}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {walletDisplayName(utxo.wallet_id, wallets)}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {fundDisplayName(utxo.fund_id, funds)}
                    </td>
                    <td
                      className="px-4 py-3 font-mono text-onSurfaceVariant"
                      title={
                        lotBasisUsd > 0
                          ? `Total lot basis: ${formatUsd(lotBasisUsd)}`
                          : "No purchase lots assigned to this coin"
                      }
                    >
                      {formatUsdPerBtc(basisPerBtc)}
                    </td>
                    <td className="px-4 py-3 text-onSurfaceVariant">
                      {formatCalendarDate(utxo.received_at)}
                    </td>
                  </tr>,
                ];
                if (selected) {
                  rows.push(
                    <tr key={`${utxo.id}-detail`} className="bg-surfaceVariant/40">
                      <td colSpan={7} className="px-4 py-3">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                            {lotBasisUsd > 0 ? (
                              <span>
                                <span className="text-onSurfaceVariant">Total lot basis: </span>
                                <span className="text-onSurface">{formatUsd(lotBasisUsd)}</span>
                              </span>
                            ) : null}
                            {utxo.address ? (
                              <span className="flex min-w-0 max-w-full items-center gap-1">
                                <span className="shrink-0 text-onSurfaceVariant">Address: </span>
                                <CopyableText
                                  value={utxo.address}
                                  className="block max-w-md font-mono text-sm"
                                />
                              </span>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 flex-wrap gap-2">
                            <button
                              type="button"
                              className="btn-ghost text-sm"
                              disabled={syncing}
                              onClick={(event) => {
                                event.stopPropagation();
                                setProvenanceUtxoId(utxo.id);
                              }}
                            >
                              Provenance
                            </button>
                            {createdByTransfer ? (
                              <button
                                type="button"
                                className="btn-ghost text-sm text-error"
                                disabled={
                                  syncing ||
                                  !canReverseTransfer(
                                    createdByTransfer,
                                    utxos,
                                    transfers,
                                    spends,
                                  ).ok
                                }
                                title={
                                  canReverseTransfer(
                                    createdByTransfer,
                                    utxos,
                                    transfers,
                                    spends,
                                  ).ok
                                    ? "Restore sources and remove this destination"
                                    : (
                                        canReverseTransfer(
                                          createdByTransfer,
                                          utxos,
                                          transfers,
                                          spends,
                                        ) as { ok: false; reason: string }
                                      ).reason
                                }
                                onClick={async (event) => {
                                  event.stopPropagation();
                                  await reverseTransferById(createdByTransfer.id);
                                }}
                              >
                                Reverse transfer
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="btn-ghost text-sm"
                                  disabled={syncing}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setEditUtxo(utxo);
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
                                    setDeleteConfirmUtxoId(utxo.id);
                                  }}
                                >
                                  Delete
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>,
                  );
                }
                return rows;
              })
            ) : (
              <MutedTableRow colSpan={7}>
                <EmptyState
                  title={
                    query || walletFilter !== "all"
                      ? "No UTXOs match your filters"
                      : "No UTXOs yet"
                  }
                  description={
                    query || walletFilter !== "all"
                      ? "Clear filters to see every loaded UTXO."
                      : "Assign unassigned purchases above to create your first pending UTXO."
                  }
                />
              </MutedTableRow>
            )}
          </DataTable>
        </section>

        <section className="card p-5 space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-onSurface">Transfer history</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              Open active or fully spent transfer lineages and inspect reversal blockers.
            </p>
          </div>
          {transfers.length === 0 ? (
            <p className="text-sm text-onSurfaceVariant">No transfers recorded.</p>
          ) : (
            <div className="space-y-2">
              {[...transfers].reverse().map((transfer) => {
                const reversal = canReverseTransfer(
                  transfer,
                  utxos,
                  transfers,
                  spends,
                );
                return (
                  <div
                    key={transfer.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-outline bg-bg px-4 py-3 text-sm"
                  >
                    <div>
                      <div className="font-medium text-onSurface">
                        {transfer.label || "Transfer"} · {formatAmount(transfer.destination.amount_sats)}
                      </div>
                      <div className="text-onSurfaceVariant">
                        {formatCalendarDate(transfer.transfer_date)} · {transfer.sources.length} input(s)
                      </div>
                      {!reversal.ok ? (
                        <div className="text-xs text-warnDot">{reversal.reason}</div>
                      ) : null}
                    </div>
                    <div className="flex gap-2">
                      {transfer.destination.txid === "pending" ? (
                        <button
                          type="button"
                          className="btn-primary text-sm"
                          disabled={syncing}
                          onClick={() => setFinalizeTransfer(transfer)}
                        >
                          Finalize outpoint
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="btn-ghost text-sm"
                        onClick={() =>
                          setProvenanceUtxoId(transfer.destination.utxo_id)
                        }
                      >
                        View provenance
                      </button>
                      <button
                        type="button"
                        className="btn-ghost text-sm text-error"
                        disabled={!reversal.ok || syncing}
                        onClick={() => reverseTransferById(transfer.id)}
                      >
                        Reverse
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card p-5">
            <h2 className="text-lg font-semibold text-onSurface">Wallet Allocation</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              {unit === "btc" ? "BTC" : "Sats"} grouped by the wallet names from Settings.
            </p>
            <div className="mt-5 space-y-3">
              {walletBreakdown.length > 0 ? (
                walletBreakdown.map((row) => (
                  <div
                    key={row.walletId || "unassigned"}
                    className="flex items-center justify-between rounded-card border border-outline bg-bg px-4 py-3 text-sm"
                  >
                    <span className="text-onSurface">{row.label}</span>
                    <span className="font-mono text-onSurfaceVariant">
                      {formatAmount(row.sats)}
                    </span>
                  </div>
                ))
              ) : (
                <div className="rounded-card border border-outline bg-bg p-4 text-sm text-onSurfaceVariant">
                  No wallet allocation yet.
                </div>
              )}
            </div>
          </section>
          <section className="card p-5">
            <h2 className="text-lg font-semibold text-onSurface">Lot Assignment</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              Shows whether each UTXO has enough purchase basis assigned.
            </p>
            <div className="mt-5 rounded-card border border-outline bg-bg p-4 text-sm text-onSurfaceVariant">
              {unassignedSats > 0
                ? `${formatAmount(unassignedSats)} in tracked coins still need cost-basis assignment.`
                : unassignedPurchases.length > 0
                  ? `${unassignedPurchases.length} purchase lot(s) waiting to be assigned.`
                  : "No assignment gaps detected."}
            </div>
          </section>
        </div>
      </DataPage>

      {showAssign ? (
        <OverlayPanel title="Assign purchases to new UTXO" onClose={() => setShowAssign(false)}>
          <AssignPurchasesPanel
            rows={selectedAssignRows}
            wallets={wallets}
            funds={funds}
            busy={assigning || syncing}
            onClose={() => setShowAssign(false)}
            onSubmit={async (input) => {
              setAssigning(true);
              try {
                await assignPurchasesToUtxo(input);
                setSelectedPurchaseIds(new Set());
                setShowAssign(false);
              } finally {
                setAssigning(false);
              }
            }}
          />
        </OverlayPanel>
      ) : null}

      {finalizeTransfer ? (
        <OverlayPanel
          title="Finalize transfer destination"
          onClose={() => !syncing && setFinalizeTransfer(null)}
        >
          <FinalizeTransferPanel
            busy={syncing}
            onClose={() => setFinalizeTransfer(null)}
            onSubmit={(txid, vout) =>
              finalizeTransferDestination(finalizeTransfer.id, txid, vout)
            }
          />
        </OverlayPanel>
      ) : null}

      {showTransfer ? (
        <OverlayPanel
          title="Transfer / consolidate"
          size="wide"
          onClose={() => !transferring && setShowTransfer(false)}
        >
          <TransferPanel
            selectedUtxos={selectedForTransfer}
            purchases={purchases}
            purchaseGroups={purchaseGroups}
            wallets={wallets}
            funds={funds}
            busy={transferring || syncing}
            onClose={() => setShowTransfer(false)}
            onSubmit={async (input) => {
              setTransferring(true);
              try {
                await applyTransfer(input);
                setTransferSelection(new Set());
                setShowTransfer(false);
              } finally {
                setTransferring(false);
              }
            }}
          />
        </OverlayPanel>
      ) : null}

      {provenanceUtxoId ? (
        <OverlayPanel
          title="UTXO provenance"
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

      {editUtxo ? (
        <OverlayPanel title="Edit UTXO" onClose={() => setEditUtxo(null)}>
          <EditUtxoPanel
            utxo={editUtxo}
            wallets={wallets}
            funds={funds}
            busy={syncing}
            onClose={() => setEditUtxo(null)}
            onSubmit={async (input) => {
              await updateUtxo({ id: editUtxo.id, ...input });
              setEditUtxo(null);
            }}
          />
        </OverlayPanel>
      ) : null}

      {deleteConfirmUtxoId ? (
        <OverlayPanel
          title="Delete UTXO?"
          onClose={() => !deleting && setDeleteConfirmUtxoId(null)}
        >
          <ConfirmDeletePanel
            message="This will remove the UTXO. Assigned purchases will be unassigned."
            busy={deleting || syncing}
            onCancel={() => setDeleteConfirmUtxoId(null)}
            onConfirm={async () => {
              setDeleting(true);
              try {
                await deleteUtxo(deleteConfirmUtxoId);
                setDeleteConfirmUtxoId(null);
                setSelectedUtxoId(null);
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

function StatusBanner({
  tone,
  message,
  action,
}: {
  tone: "error" | "warn";
  message: string;
  action?: React.ReactNode;
}) {
  return (
    <div
      className={
        tone === "error"
          ? "rounded-card border border-error/40 bg-error/10 px-4 py-3 text-sm text-error flex items-center justify-between gap-3"
          : "rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-warnDot"
      }
    >
      <span>{message}</span>
      {action}
    </div>
  );
}
