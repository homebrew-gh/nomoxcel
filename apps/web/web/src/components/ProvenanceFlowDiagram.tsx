import { Fragment, useMemo, useState } from "react";
import type {
  Purchase,
  PurchaseGroup,
  Spend,
  Transfer,
  Utxo,
  Wallet,
} from "../lib/appData";
import { transferWalletDisplayName } from "../lib/appData";
import { useBtcUnit } from "../lib/btcUnit";
import { formatCalendarDate, formatUsd } from "../lib/format";
import {
  buildProvenanceGraph,
  lineageNodeIds,
  type ProvenanceNode,
} from "../lib/provenanceGraph";
import { resolveSourceLots } from "../lib/transferMath";

export function ProvenanceFlowDiagram({
  focusUtxoId,
  purchases,
  purchaseGroups,
  utxos,
  transfers,
  spends,
  wallets,
  onClose,
}: {
  focusUtxoId: string;
  purchases: Purchase[];
  purchaseGroups: PurchaseGroup[];
  utxos: Utxo[];
  transfers: Transfer[];
  spends: Spend[];
  wallets: Wallet[];
  onClose?: () => void;
}) {
  const { formatAmount } = useBtcUnit();
  const graph = useMemo(
    () =>
      buildProvenanceGraph({
        focusUtxoId,
        purchases,
        groups: purchaseGroups,
        utxos,
        transfers,
        spends,
        wallets,
      }),
    [
      focusUtxoId,
      purchases,
      purchaseGroups,
      utxos,
      transfers,
      spends,
      wallets,
    ],
  );

  const [selectedId, setSelectedId] = useState(
    () => `utxo:${focusUtxoId}`,
  );
  const [query, setQuery] = useState("");

  const highlighted = useMemo(
    () => lineageNodeIds(graph, selectedId),
    [graph, selectedId],
  );

  const selected = graph.nodes.find((n) => n.id === selectedId) ?? null;

  const columns = useMemo(() => {
    const maxCol = Math.max(0, ...graph.nodes.map((n) => n.column));
    return Array.from({ length: maxCol + 1 }, (_, i) => i);
  }, [graph.nodes]);

  const searchMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    return new Set(
      graph.nodes
        .filter(
          (n) =>
            n.label.toLowerCase().includes(q) ||
            n.subtitle.toLowerCase().includes(q) ||
            (n.walletName?.toLowerCase().includes(q) ?? false) ||
            (n.utxoId?.toLowerCase().includes(q) ?? false),
        )
        .map((n) => n.id),
    );
  }, [graph.nodes, query]);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-base font-semibold text-onSurface">
            Provenance flow
          </h3>
          <p className="text-sm text-onSurfaceVariant">
            Left → right over time. Click a node for lots and wallet. Transfers
            are non-taxable; spends are disposals.
          </p>
        </div>
        <div className="flex gap-2">
          <input
            className="input text-sm sm:max-w-xs"
            placeholder="Search txid, address, wallet…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
          />
          {onClose ? (
            <button type="button" className="btn-ghost text-sm" onClick={onClose}>
              Close
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-[28rem] overflow-x-auto rounded-card border border-outline bg-bg p-4 sm:min-h-[36rem]">
        <div className="flex min-w-max gap-6">
          {columns.map((col) => {
            const colNodes = graph.nodes.filter((n) => n.column === col);
            const title =
              col === 0
                ? "Acquire"
                : colNodes.some((n) => n.kind === "spend")
                  ? "Sale"
                  : colNodes.some((n) => n.kind === "transfer")
                    ? "Transfer"
                    : `Hop ${col}`;
            return (
              <Fragment key={col}>
              <div className="w-52 shrink-0 space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-onSurfaceVariant">
                  {title}
                </div>
                {colNodes.map((node) => {
                  const dim =
                    (searchMatches && !searchMatches.has(node.id)) ||
                    (!highlighted.has(node.id) && selectedId !== node.id);
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => setSelectedId(node.id)}
                      className={[
                        "w-full rounded-card border px-3 py-2 text-left text-sm transition",
                        selectedId === node.id
                          ? "border-primary bg-primary/10"
                          : "border-outline bg-surface hover:bg-surfaceVariant/60",
                        dim ? "opacity-35" : "",
                        node.kind === "fee" ? "border-dashed" : "",
                        node.kind === "spend" ? "border-error/50" : "",
                        node.kind === "transfer" ? "border-primary/40" : "",
                      ].join(" ")}
                    >
                      <div className="font-medium text-onSurface truncate">
                        {node.label}
                      </div>
                      {node.walletName ? (
                        <div
                          className={
                            node.walletName === "Unassigned"
                              ? "mt-0.5 text-xs text-warnDot"
                              : "mt-0.5 text-xs text-onSurfaceVariant"
                          }
                        >
                          wallet: {node.walletName}
                        </div>
                      ) : null}
                      <div className="mt-0.5 text-xs text-onSurfaceVariant truncate">
                        {node.subtitle}
                      </div>
                      {node.amountSats != null ? (
                        <div className="mt-1 font-mono text-xs text-onSurface">
                          {formatAmount(node.amountSats)}
                        </div>
                      ) : null}
                      {node.isFallback ? (
                        <div className="mt-1 text-[10px] uppercase text-warnDot">
                          Unsubstantiated basis
                        </div>
                      ) : null}
                      {node.kind === "transfer" ? (
                        <div className="mt-1 text-[10px] uppercase text-primary">
                          Non-taxable
                        </div>
                      ) : null}
                      {node.kind === "spend" ? (
                        <div className="mt-1 text-[10px] uppercase text-error">
                          Disposal
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
              {col < columns.length - 1 ? (
                <div
                  className="flex w-10 shrink-0 flex-col items-center justify-center gap-1 text-primary"
                  aria-label={`Relationships from ${title}`}
                >
                  <div className="h-px w-full bg-primary/50" />
                  <span className="-mt-3 bg-bg px-1 text-lg">→</span>
                  <span className="text-[10px] text-onSurfaceVariant">
                    {
                      graph.edges.filter((edge) => {
                        const from = graph.nodes.find((node) => node.id === edge.from);
                        const to = graph.nodes.find((node) => node.id === edge.to);
                        return from?.column === col && (to?.column ?? col) > col;
                      }).length
                    }{" "}
                    link(s)
                  </span>
                </div>
              ) : null}
              </Fragment>
            );
          })}
        </div>
      </div>

      <DetailPanel
        node={selected}
        purchases={purchases}
        purchaseGroups={purchaseGroups}
        utxos={utxos}
        transfers={transfers}
        spends={spends}
        wallets={wallets}
        formatAmount={formatAmount}
      />
    </div>
  );
}

function DetailPanel({
  node,
  purchases,
  purchaseGroups,
  utxos,
  transfers,
  spends,
  wallets,
  formatAmount,
}: {
  node: ProvenanceNode | null;
  purchases: Purchase[];
  purchaseGroups: PurchaseGroup[];
  utxos: Utxo[];
  transfers: Transfer[];
  spends: Spend[];
  wallets: Wallet[];
  formatAmount: (sats: number) => string;
}) {
  if (!node) {
    return (
      <div className="rounded-card border border-outline bg-surface p-4 text-sm text-onSurfaceVariant">
        Select a node to inspect lots and basis.
      </div>
    );
  }

  if (node.kind === "purchase" && node.purchaseId) {
    const purchase = purchases.find((p) => p.id === node.purchaseId);
    return (
      <div className="rounded-card border border-outline bg-surface p-4 space-y-2 text-sm">
        <div className="font-semibold text-onSurface">Purchase</div>
        <Row label="Exchange" value={purchase?.exchange ?? "—"} />
        <Row
          label="Date"
          value={formatCalendarDate(purchase?.purchase_date ?? null)}
        />
        <Row
          label="Amount"
          value={
            purchase ? formatAmount(purchase.btc_amount_sats) : "—"
          }
        />
        <Row
          label="Price"
          value={
            purchase ? formatUsd(purchase.btc_price_usd) + " / BTC" : "—"
          }
        />
        <Row label="Reference" value={purchase?.reference_number ?? "—"} />
      </div>
    );
  }

  if (node.kind === "utxo" && node.utxoId) {
    const active = utxos.find((u) => u.id === node.utxoId);
    const transferOutput = transfers
      .flatMap((t) =>
        [t.destination, t.change].filter(
          (output): output is NonNullable<typeof output> => Boolean(output),
        ),
      )
      .find((output) => output.utxo_id === node.utxoId);
    const lots = active
      ? resolveSourceLots(active, purchaseGroups, purchases)
      : transferOutput?.allocations.map((a) => ({
          purchaseId: a.purchase_id,
          sats: a.sats,
          priceUsdPerBtc: null as number | null,
          acquiredAt: a.acquired_at ?? null,
          basisUsdTotal: a.basis_usd_total ?? null,
          isFallback: Boolean(a.is_fallback) || !a.purchase_id,
        })) ?? [];

    return (
      <div className="rounded-card border border-outline bg-surface p-4 space-y-3 text-sm">
        <div className="font-semibold text-onSurface">UTXO</div>
        <Row
          label="Transaction id"
          value={node.subtitle}
          mono
        />
        <Row label="Wallet" value={node.walletName ?? "Unassigned"} />
        <Row
          label="Amount"
          value={
            node.amountSats != null ? formatAmount(node.amountSats) : "—"
          }
        />
        <div>
          <div className="mb-1 text-onSurfaceVariant">Lots at this hop</div>
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-onSurfaceVariant">
                <th className="py-1 pr-2">Purchase</th>
                <th className="py-1 pr-2">Acquired</th>
                <th className="py-1 pr-2">Sats</th>
                <th className="py-1">Basis</th>
              </tr>
            </thead>
            <tbody>
              {lots.map((lot) => {
                const purchase = lot.purchaseId
                  ? purchases.find((p) => p.id === lot.purchaseId)
                  : null;
                const basis =
                  lot.isFallback
                    ? lot.basisUsdTotal ?? 0
                    : lot.sats *
                      ((purchase?.btc_price_usd ?? lot.priceUsdPerBtc ?? 0) /
                        100_000_000);
                return (
                  <tr key={`${lot.purchaseId}-${lot.sats}-${lot.acquiredAt}`}>
                    <td className="py-1 pr-2">
                      {purchase?.exchange ??
                        (lot.isFallback ? "Unsubstantiated ($0)" : "—")}
                    </td>
                    <td className="py-1 pr-2">
                      {formatCalendarDate(
                        purchase?.purchase_date ?? lot.acquiredAt,
                      )}
                    </td>
                    <td className="py-1 pr-2 font-mono">
                      {formatAmount(lot.sats)}
                    </td>
                    <td className="py-1 font-mono">{formatUsd(basis)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (node.kind === "transfer" && node.transferId) {
    const transfer = transfers.find((t) => t.id === node.transferId);
    if (!transfer) return null;
    return (
      <div className="rounded-card border border-outline bg-surface p-4 space-y-2 text-sm">
        <div className="font-semibold text-onSurface">
          Transfer (non-taxable)
        </div>
        <Row label="Date" value={formatCalendarDate(transfer.transfer_date)} />
        <Row label="Label" value={transfer.label ?? "—"} />
        <Row
          label="Network fees"
          value={`${transfer.network_fees_sats.toLocaleString()} sats`}
        />
        <Row
          label="Sources"
          value={transfer.sources
            .map(
              (source) =>
                `${coinName(source)} (${transferWalletDisplayName(
                  source.wallet_id,
                  source.wallet_name,
                  wallets,
                )})`,
            )
            .join(", ")}
        />
        <Row label="Destination" value={coinName(transfer.destination)} mono />
        <Row
          label="Destination wallet"
          value={transferWalletDisplayName(
            transfer.destination.wallet_id,
            transfer.destination.wallet_name,
            wallets,
          )}
        />
      </div>
    );
  }

  if (node.kind === "spend" && node.spendId) {
    const spend = spends.find((s) => s.id === node.spendId);
    if (!spend) return null;
    return (
      <div className="rounded-card border border-outline bg-surface p-4 space-y-2 text-sm">
        <div className="font-semibold text-onSurface">Spend (disposal)</div>
        <Row label="Vendor" value={spend.exchange_vendor} />
        <Row label="Date" value={formatCalendarDate(spend.spend_date ?? null)} />
        <Row
          label="Amount"
          value={formatAmount(spend.total_sats)}
        />
        <Row
          label="Sale price"
          value={formatUsd(spend.sell_price_usd) + " / BTC"}
        />
      </div>
    );
  }

  if (node.kind === "fee") {
    return (
      <div className="rounded-card border border-dashed border-outline bg-surface p-4 text-sm text-onSurfaceVariant">
        Network fee sats burned on this hop. Not recorded as a taxable sale;
        remaining lots keep original purchase prices.
      </div>
    );
  }

  return (
    <div className="rounded-card border border-outline bg-surface p-4 text-sm text-onSurfaceVariant">
      {node.label}
    </div>
  );
}

function Row({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex gap-3 justify-between">
      <span className="text-onSurfaceVariant shrink-0">{label}</span>
      <span
        className={
          mono
            ? "font-mono text-onSurface text-right break-all"
            : "text-onSurface text-right break-all"
        }
      >
        {value}
      </span>
    </div>
  );
}

/** A coin by its transaction and output: its id says nothing to a person. */
function coinName(coin: { utxo_id: string; txid: string; vout: number }): string {
  return coin.txid === "pending" ? "No transaction id" : `${coin.txid}#${coin.vout}`;
}
