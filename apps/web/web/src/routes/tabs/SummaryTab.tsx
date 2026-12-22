import { useMemo, useState } from "react";
import clsx from "clsx";
import { DataPage, MetricCard } from "../../components/DataPage";
import { SummaryFilterBar } from "../../components/SummaryFilterBar";
import { SummaryValueChart } from "../../components/SummaryValueChart";
import { formatDate, formatUsd, formatUsdPerBtc } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { walletDisplayName } from "../../lib/appData";
import { useBtcPrice } from "../../lib/btcPrice";
import { canBuildSummaryChart, type SummaryChartContext } from "../../lib/summaryChart";
import { useRelayData } from "../../lib/useRelayData";
import {
  availableSummaryYears,
  computeSummaryMetrics,
  DEFAULT_SUMMARY_FILTERS,
  hasActiveSummaryFilters,
  summaryFilterLabel,
  type SummaryFilterState,
} from "../../lib/summaryFilters";

export function SummaryTab() {
  const {
    purchases,
    purchasesUpdatedAt,
    utxos,
    utxosUpdatedAt,
    wallets,
    funds,
    purchaseGroups,
    spends,
    loading,
    error,
    errors,
    reload,
  } = useRelayData();
  const { usd: btcUsd } = useBtcPrice();
  const { unit, formatAmount } = useBtcUnit();
  const [filters, setFilters] = useState<SummaryFilterState>(
    DEFAULT_SUMMARY_FILTERS,
  );
  const [showFilters, setShowFilters] = useState(false);

  const availableYears = useMemo(
    () => availableSummaryYears(purchases, utxos),
    [purchases, utxos],
  );

  const metrics = useMemo(
    () =>
      computeSummaryMetrics(purchases, utxos, filters, btcUsd, purchaseGroups),
    [purchases, utxos, filters, btcUsd, purchaseGroups],
  );

  const filterLabel = useMemo(
    () => summaryFilterLabel(filters, funds, wallets),
    [filters, funds, wallets],
  );

  const chartContext = useMemo<SummaryChartContext>(
    () => ({
      filters,
      purchases,
      utxos,
      spends,
    }),
    [filters, purchases, utxos, spends],
  );

  const filteredUtxos = useMemo(() => {
    let result = utxos;
    if (filters.fundId) {
      result = result.filter((utxo) => utxo.fund_id === filters.fundId);
    }
    if (filters.walletId) {
      result = result.filter((utxo) => utxo.wallet_id === filters.walletId);
    }
    return result;
  }, [filters.fundId, filters.walletId, utxos]);

  const walletRows = useMemo(() => {
    const byWallet = new Map<string, number>();
    for (const utxo of filteredUtxos) {
      const walletId = utxo.wallet_id ?? "";
      const spendable = Math.max(0, utxo.amount_sats - (utxo.fees_sats ?? 0));
      byWallet.set(walletId, (byWallet.get(walletId) ?? 0) + spendable);
    }
    const totalSats = metrics.totalSats;
    return Array.from(byWallet.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([walletId, sats]) => ({
        walletId,
        label: walletDisplayName(walletId || null, wallets),
        sats,
        percent: totalSats > 0 ? `${Math.round((sats / totalSats) * 100)}%` : "0%",
      }));
  }, [filteredUtxos, metrics.totalSats, wallets]);

  const metricsDetailSuffix = hasActiveSummaryFilters(filters)
    ? filterLabel
    : "All purchases and UTXOs";

  const investedDetail =
    metrics.mode === "year"
      ? `${metrics.purchaseCount} purchase lot(s) in ${filters.year}`
      : metrics.purchaseCount > 0
        ? `${metrics.purchaseCount} purchase lot(s) · ${metricsDetailSuffix}`
        : purchasesUpdatedAt
          ? `Updated ${formatDate(purchasesUpdatedAt)} · ${metricsDetailSuffix}`
          : metricsDetailSuffix;

  const totalSatsDetail =
    metrics.mode === "year"
      ? `Purchases in ${filters.year} · ${metricsDetailSuffix}`
      : [
          `${metrics.utxoCount} UTXO(s)`,
          utxosUpdatedAt ? `updated ${formatDate(utxosUpdatedAt)}` : null,
          metricsDetailSuffix,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <DataPage
      eyebrow="Portfolio"
      title="Summary"
      description="Portfolio totals with optional fund, wallet, and year filters. Defaults to all data."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={clsx(
              "btn-ghost text-sm",
              showFilters && "border-primary text-primary",
            )}
            onClick={() => setShowFilters((open) => !open)}
          >
            {showFilters ? "Hide filters" : "Filter"}
          </button>
          <button className="btn-ghost text-sm" onClick={reload} disabled={loading}>
            {loading ? "Loading…" : "Refresh data"}
          </button>
        </div>
      }
    >
      {error ? <StatusBanner tone="error" message={error} /> : null}
      {errors.length > 0 ? (
        <StatusBanner
          tone="warn"
          message={`${errors.length} relay record(s) could not be decrypted or parsed.`}
        />
      ) : null}

      {hasActiveSummaryFilters(filters) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
          <span className="text-onSurface">
            Showing: <span className="font-medium">{filterLabel}</span>
          </span>
          <button
            type="button"
            className="text-primary hover:underline"
            onClick={() => setFilters(DEFAULT_SUMMARY_FILTERS)}
          >
            Clear filters
          </button>
        </div>
      ) : null}

      {showFilters ? (
        <SummaryFilterBar
          filters={filters}
          funds={funds}
          wallets={wallets}
          years={availableYears}
          onChange={setFilters}
        />
      ) : null}

      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13.5rem),1fr))]">
        <MetricCard
          label={
            metrics.mode === "year"
              ? unit === "btc"
                ? "BTC purchased"
                : "Sats purchased"
              : unit === "btc"
                ? "Spendable BTC"
                : "Spendable sats"
          }
          value={formatAmount(metrics.totalSats)}
          detail={totalSatsDetail}
          tone="primary"
        />
        <MetricCard
          label="Current value"
          value={formatUsd(metrics.currentValueUsd)}
          detail={
            btcUsd != null
              ? `At ${formatUsdPerBtc(btcUsd)} spot · ${metricsDetailSuffix}`
              : "BTC price unavailable"
          }
        />
        <MetricCard
          label="Invested (USD)"
          value={formatUsd(metrics.investedUsd > 0 ? metrics.investedUsd : null)}
          detail={investedDetail}
        />
        <MetricCard
          label="Avg buy price ($/BTC)"
          value={formatUsd(metrics.costBasisAvgPerBtc)}
          detail="Invested USD ÷ BTC in this set"
        />
        <MetricCard
          label="Unrealized P/L"
          labelDetail={
            metrics.returnPct != null
              ? `${formatPercent(metrics.returnPct)} total return`
              : undefined
          }
          value={formatUsd(metrics.unrealizedPlUsd)}
          detail={
            metrics.returnPct == null ? "Mark-to-market vs purchase lots" : undefined
          }
          tone={
            metrics.unrealizedPlUsd != null && metrics.unrealizedPlUsd < 0
              ? "warn"
              : "default"
          }
        />
        <MetricCard
          label="CAGR"
          value={formatPercent(metrics.cagrPct)}
          detail={
            metrics.cagrSpanDays != null
              ? `Since first purchase · ${formatHoldPeriod(metrics.cagrSpanDays)}`
              : btcUsd != null
                ? "Purchase lots in active filter"
                : "BTC price unavailable"
          }
          tone={
            metrics.cagrPct != null && metrics.cagrPct < 0 ? "warn" : "default"
          }
        />
        {metrics.mode === "all_time" ? (
          <MetricCard
            label={unit === "btc" ? "Network fees (BTC)" : "Network fees (sats)"}
            value={formatAmount(metrics.networkFeesSats)}
            detail="On-chain fees paid · for tax"
          />
        ) : null}
      </div>

      <section className="card p-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-onSurface">By Wallet</h2>
            <p className="mt-1 text-sm text-onSurfaceVariant">
              {metrics.mode === "year"
                ? "Wallet allocation applies when viewing UTXO totals, not year purchases."
                : unit === "btc"
                  ? "Allocation of BTC within the active filter."
                  : "Allocation of sats within the active filter."}
            </p>
          </div>
          <span className="rounded-pill bg-primaryContainer px-3 py-1 text-xs text-onPrimaryContainer">
            {filteredUtxos.length} UTXOs
          </span>
        </div>
        <div className="mt-6 space-y-3">
          {metrics.mode === "year" ? (
            <p className="rounded-card border border-outline bg-bg p-4 text-sm text-onSurfaceVariant">
              Select All years to see wallet allocation, or clear the year filter.
            </p>
          ) : walletRows.length > 0 ? (
            walletRows.map((row) => (
              <AllocationRow
                key={row.walletId || "unassigned"}
                label={row.label}
                value={formatAmount(row.sats)}
                percent={row.percent}
                percentValue={
                  metrics.totalSats > 0 ? row.sats / metrics.totalSats : 0
                }
              />
            ))
          ) : (
            <p className="rounded-card border border-outline bg-bg p-4 text-sm text-onSurfaceVariant">
              No wallet allocation for this filter.
            </p>
          )}
        </div>
      </section>

      {canBuildSummaryChart(chartContext) ? (
        <SummaryValueChart context={chartContext} filterLabel={filterLabel} />
      ) : null}

      {spends.length > 0 ? (
        <section className="card p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-onSurface">Tax Snapshot</h2>
              <p className="mt-1 text-sm text-onSurfaceVariant">
                Realized gains, proceeds, and basis for the active filter.
              </p>
            </div>
          </div>
          <p className="mt-3 text-xs text-onSurfaceVariant">{filterLabel}</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <MiniMetric label="Proceeds" value={formatUsd(null)} />
            <MiniMetric
              label="Invested"
              value={formatUsd(metrics.investedUsd > 0 ? metrics.investedUsd : null)}
            />
            <MiniMetric label="Fees" value={formatUsd(null)} />
          </div>
          <p className="mt-4 text-xs text-onSurfaceVariant">
            Proceeds and fees reflect spend records from Buy/Spend when available.
          </p>
        </section>
      ) : null}
    </DataPage>
  );
}

function formatPercent(value: number | null): string {
  if (value == null || Number.isNaN(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function formatHoldPeriod(days: number): string {
  const years = days / 365.25;
  if (years >= 1) return `${years.toFixed(1)} yr`;
  if (days >= 30) return `${Math.round(days / 30)} mo`;
  return `${Math.round(days)} d`;
}

function AllocationRow({
  label,
  value,
  percent,
  percentValue,
}: {
  label: string;
  value: string;
  percent: string;
  percentValue: number;
}) {
  return (
    <div>
      <div className="flex items-center justify-between text-sm">
        <span className="text-onSurface">{label}</span>
        <span className="text-onSurfaceVariant">{value}</span>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-pill bg-bg">
        <div
          className="h-full rounded-pill bg-primary"
          style={{ width: `${Math.max(2, Math.round(percentValue * 100))}%` }}
        />
      </div>
      <p className="mt-1 text-right text-xs text-onSurfaceVariant">{percent}</p>
    </div>
  );
}

function MiniMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card border border-outline bg-bg px-3 py-3">
      <p className="text-xs text-onSurfaceVariant">{label}</p>
      <p className="mt-2 font-semibold text-onSurface">{value}</p>
    </div>
  );
}

function StatusBanner({
  tone,
  message,
}: {
  tone: "error" | "warn";
  message: string;
}) {
  return (
    <div
      className={
        tone === "error"
          ? "rounded-card border border-error/40 bg-error/10 px-4 py-3 text-sm text-error"
          : "rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-warnDot"
      }
    >
      {message}
    </div>
  );
}
