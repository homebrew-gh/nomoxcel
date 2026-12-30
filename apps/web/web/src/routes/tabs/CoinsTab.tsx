import { SplitCoinPanel } from "../../server/SplitCoinPanel";
import { useWatch, WatchNews } from "../../server/WatchContext";
import { markWords } from "../../lib/server/watch";
import { coinsToShow, satsWithoutPurchase } from "../../lib/home";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AddFirstPurchase } from "../../components/AddFirstPurchase";
import { AssignPurchasesPanel } from "../../components/AssignPurchasesPanel";
import { ConfirmDeletePanel } from "../../components/ConfirmDeletePanel";
import { CopyableText } from "../../components/CopyableText";
import { EditUtxoPanel } from "../../components/EditUtxoPanel";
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
  type Utxo,
} from "../../lib/appData";
import {
  compareUtxosByReceivedDate,
  purchasesByGroupId,
  utxoCostBasisPerBtc,
  utxoCostBasisUsdTotal,
} from "../../lib/costBasis";
import { unassignedPurchases as listUnassignedPurchases } from "../../lib/purchaseAllocations";
import { useHouseholdData } from "../../lib/householdData";
import {
  canReverseTransfer,
  isPendingUtxo,
  transferCreatingUtxo,
} from "../../lib/transferMath";

export function CoinsTab() {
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
    loadedAt,
    syncing,
    reload,
    assignPurchasesToUtxo,
    updateUtxo,
    deleteUtxo,
    applyTransfer,
    reverseTransferById,
  } = useHouseholdData();
  const { unit, formatAmount } = useBtcUnit();
  const { watch, marks } = useWatch();
  const [query, setQuery] = useState("");
  const [walletFilter, setWalletFilter] = useState("all");
  const [selectedPurchaseIds, setSelectedPurchaseIds] = useState<Set<string>>(new Set());
  const [showAssign, setShowAssign] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [editUtxo, setEditUtxo] = useState<Utxo | null>(null);
  const [deleteConfirmUtxoId, setDeleteConfirmUtxoId] = useState<string | null>(null);
  const [splitUtxo, setSplitUtxo] = useState<Utxo | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [selectedUtxoId, setSelectedUtxoId] = useState<string | null>(null);
  const [transferSelection, setTransferSelection] = useState<Set<string>>(new Set());
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [provenanceUtxoId, setProvenanceUtxoId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedUtxoId(null);
  }, [query, walletFilter]);

  const purchasesByGroup = useMemo(
    () => purchasesByGroupId(purchases, purchaseGroups),
    [purchases, purchaseGroups],
  );

  // A link from Home shows only the coins it is about.
  const [params, setParams] = useSearchParams();
  const only = useMemo(
    () => coinsToShow(params.get("show"), utxos, purchasesByGroup, watch),
    [params, utxos, purchasesByGroup, watch],
  );
  const noticeRef = useRef<HTMLDivElement>(null);
  const show = only && !loading ? params.get("show") : null;
  useEffect(() => {
    if (!show || !only) return;
    noticeRef.current?.scrollIntoView();
    if (only.ids.size === 1) setSelectedUtxoId([...only.ids][0]);
    // Only on arriving: a change to the records must not move the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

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
      return walletMatches && queryMatches && (!only || only.ids.has(utxo.id));
    });
  }, [only, funds, query, utxos, walletFilter, wallets]);

  const sortedUtxos = useMemo(
    () =>
      [...filteredUtxos].sort((a, b) =>
        compareUtxosByReceivedDate(a, b, "newest"),
      ),
    [filteredUtxos],
  );

  const totalSats = utxos.reduce((sum, utxo) => sum + utxo.amount_sats, 0);
  const assignedBasisUsd = utxos.reduce(
    (sum, utxo) => sum + utxoCostBasisUsdTotal(utxo, purchasesByGroup),
    0,
  );
  const togglePurchase = (id: string, selected: boolean) => {
    setSelectedPurchaseIds((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const toggleTransferSelect = (id: string, selected: boolean) => {
    setTransferSelection((current) => {
      const next = new Set(current);
      if (selected) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const selectedForTransfer = useMemo(
    () => utxos.filter((utxo) => transferSelection.has(utxo.id)),
    [transferSelection, utxos],
  );

  const allVisibleSelected =
    sortedUtxos.length > 0 &&
    sortedUtxos.every((utxo) => transferSelection.has(utxo.id));

  // Before the first coin there is one thing to do: add a purchase, then assign it.
  const first = loadedAt === null || utxos.length > 0 ? null : purchases.length === 0 ? "buy" : unassignedPurchases.length > 0 ? "assign" : null;
  const filtering = Boolean(query || walletFilter !== "all" || only);

  return (
    <>
      {assigning || deleting || transferring ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 pointer-events-auto">
          <div className="card px-6 py-5 text-center">
            <p className="text-onSurface font-medium">
              {assigning
                ? "Assigning purchases…"
                : transferring
                  ? "Recording transfer…"
                  : "Deleting UTXO…"}
            </p>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              Saving to your server.
            </p>
          </div>
        </div>
      ) : null}

      <DataPage
        eyebrow="Coins"
        title="UTXOs"
        description="Assign purchase lots to coins, and move coins between wallets."
        actions={
          <button className="btn-ghost text-sm" onClick={reload} disabled={loading || syncing}>
            {loading ? "Loading…" : syncing ? "Syncing…" : "Refresh"}
          </button>
        }
      >
        <WatchNews />

        {first === "buy" ? (
          <EmptyState title="No coins yet" description="They are made from your purchases, so add one first." action={<AddFirstPurchase />} />
        ) : null}

        {first ? null : <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            label="Tracked UTXOs"
            value={String(utxos.length)}
            detail={
              utxosUpdatedAt
                ? `Updated ${formatDate(utxosUpdatedAt)}`
                : "None yet"
            }
            tone="primary"
          />
          <MetricCard
            label={unit === "btc" ? "Total BTC" : "Total sats"}
            value={formatAmount(totalSats)}
            detail={"Every sat in your coins"}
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
        </div>}

        {first === "buy" ? null : <section className="card p-5 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-onSurface">{first ? "No coins yet" : "Unassigned purchases"}</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              {first
                ? "Choose the purchases that make up a coin in your wallet."
                : "Select purchase lots, specify how many sats from each go into this UTXO, then assign. Partial assignments stay in this list until fully allocated."}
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
        </section>}

        {first ? null : <section className="card p-5 space-y-4">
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
                disabled={sortedUtxos.length === 0}
                onClick={() => {
                  if (allVisibleSelected) {
                    setTransferSelection(new Set());
                    return;
                  }
                  setTransferSelection(
                    new Set(sortedUtxos.map((utxo) => utxo.id)),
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

          {only ? (
            <div ref={noticeRef} className="flex scroll-mt-36 flex-wrap items-center justify-between gap-2 rounded-card border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
              <span className="text-onSurface">{only.ids.size > 0 ? `Showing only ${only.about}.` : `There are no ${only.about} any more.`}</span>
              <button type="button" className="text-primary hover:underline" onClick={() => setParams({}, { replace: true })}>
                Show all coins
              </button>
            </div>
          ) : null}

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
              <MutedTableRow colSpan={7}>Loading UTXOs…</MutedTableRow>
            ) : sortedUtxos.length > 0 ? (
              sortedUtxos.flatMap((utxo) => {
                const selected = selectedUtxoId === utxo.id;
                const checkedForTransfer = transferSelection.has(utxo.id);
                const createdByTransfer = transferCreatingUtxo(
                  transfers,
                  utxo.id,
                );
                const lotBasisUsd = utxoCostBasisUsdTotal(utxo, purchasesByGroup);
                const bareSats = satsWithoutPurchase(utxo, purchasesByGroup);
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
                          title="Select this UTXO to consolidate or move"
                          onChange={(event) =>
                            toggleTransferSelect(utxo.id, event.target.checked)
                          }
                          aria-label={`Select ${formatUtxoPrimaryLabel(utxo)} for transfer`}
                        />
                      </label>
                    </td>
                    <td className="px-4 py-3 text-onSurface">
                      <div className="font-medium">{formatUtxoPrimaryLabel(utxo)}</div>
                      {isPendingUtxo(utxo) ? (
                        <div className="text-xs text-warnDot">No transaction id</div>
                      ) : null}
                      {bareSats > 0 ? (
                        <div className="text-xs text-warnDot">
                          {bareSats < utxo.amount_sats ? `${formatAmount(bareSats)} without a purchase` : "Needs purchases"}
                        </div>
                      ) : null}
                      {markWords(marks.get(utxo.id), formatAmount) ? (
                        <div className="text-xs text-warnDot">{markWords(marks.get(utxo.id), formatAmount)}</div>
                      ) : null}
                      {watch?.unwatched.includes(utxo.id) ? (
                        <div className="text-xs text-onSurfaceVariant">Not watched: no address</div>
                      ) : null}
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
                        {bareSats > 0 ? (
                          <p className="mb-3 max-w-2xl text-sm text-warnDot">
                            {bareSats < utxo.amount_sats
                              ? `The purchases behind this coin add up to ${formatAmount(utxo.amount_sats - bareSats)}, but it holds ${formatAmount(utxo.amount_sats)}. The other ${formatAmount(bareSats)} count as costing nothing.`
                              : "No purchase is recorded for this coin, so it counts as costing nothing."}{" "}
                            Provenance shows where it came from.
                          </p>
                        ) : null}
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
                            ) : null}
                            {(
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
                                {createdByTransfer || !isPendingUtxo(utxo) ? null : (
                                  <button
                                    type="button"
                                    className="btn-ghost text-sm"
                                    disabled={syncing}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setSplitUtxo(utxo);
                                    }}
                                  >
                                    Split
                                  </button>
                                )}
                                {createdByTransfer ? null : (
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
                                )}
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
                {filtering ? (
                  <EmptyState
                    title="No coins match your filters"
                    description="Every coin is still here."
                    action={
                      <button
                        type="button"
                        className="btn-ghost text-sm"
                        onClick={() => {
                          setQuery("");
                          setWalletFilter("all");
                          setParams({}, { replace: true });
                        }}
                      >
                        Clear filters
                      </button>
                    }
                  />
                ) : (
                  <EmptyState title="You hold no coins now" description="Those you had were sold or moved on." />
                )}
              </MutedTableRow>
            )}
          </DataTable>
        </section>}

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

      {splitUtxo ? (
        <OverlayPanel title="Split into the real coins" onClose={() => setSplitUtxo(null)}>
          <SplitCoinPanel coin={splitUtxo} onClose={() => setSplitUtxo(null)} />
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
