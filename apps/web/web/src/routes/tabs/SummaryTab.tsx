import { HeldSatsNote } from "../../server/HeldSatsNote";
import { useMemo, useState } from "react";
import clsx from "clsx";
import { computeSales } from "../../lib/sales";
import { useWatch } from "../../server/WatchContext";
import { CompareCard, formatPercent, GoalsCard, HeldTermsCard, MiniMetric, NeedsAttention } from "../../components/HomeCards";
import { attention, heldTerms } from "../../lib/home";
import { computeSavingsGoalProgress } from "../../lib/savingsGoals";
import { AddFirstPurchase } from "../../components/AddFirstPurchase";
import { DataPage, EmptyState } from "../../components/DataPage";
import { StatusBanner } from "../../components/StatusBanner";
import { SummaryFilterBar } from "../../components/SummaryFilterBar";
import { SummaryValueChart } from "../../components/SummaryValueChart";
import { formatUsd } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import { canBuildSummaryChart, type SummaryChartContext } from "../../lib/summaryChart";
import { isShown, nothingRecorded } from "../../lib/gettingStarted";
import { GettingStartedCard } from "../../server/GettingStartedCard";
import { useGettingStarted } from "../../server/useGettingStarted";
import { useHouseholdData } from "../../lib/householdData";
import {
  availableSummaryYears,
  computeSummaryMetrics,
  filterableWallets,
  DEFAULT_SUMMARY_FILTERS,
  hasActiveSummaryFilters,
  summaryFilterLabel,
  type SummaryFilterState,
} from "../../lib/summaryFilters";

export function SummaryTab() {
  const {
    purchases,
    utxos,
    wallets,
    funds,
    purchaseGroups,
    spends,
    savingsGoals,
    transfers,
    loading,
    loadedAt,
    error,
    reload,
  } = useHouseholdData();
  const { usd: btcUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();
  const { watch } = useWatch();
  const [filters, setFilters] = useState<SummaryFilterState>(
    DEFAULT_SUMMARY_FILTERS,
  );
  const [showFilters, setShowFilters] = useState(false);

  const availableYears = useMemo(
    () => availableSummaryYears(purchases),
    [purchases],
  );

  const metrics = useMemo(
    () =>
      computeSummaryMetrics(purchases, utxos, filters, btcUsd, purchaseGroups),
    [purchases, utxos, filters, btcUsd, purchaseGroups],
  );

  const selectableWallets = useMemo(() => filterableWallets(wallets, utxos), [wallets, utxos]);
  const sales = useMemo(() => computeSales(spends, filters), [spends, filters]);
  const filterLabel = useMemo(
    () => summaryFilterLabel(filters, funds, wallets),
    [filters, funds, wallets],
  );

  const chartContext = useMemo<SummaryChartContext>(
    () => ({
      filters,
      purchases,
      purchaseGroups,
      utxos,
      spends,
    }),
    [filters, purchases, purchaseGroups, utxos, spends],
  );

  const holdings = useMemo(() => ({ purchases, purchaseGroups, utxos, wallets, funds }), [purchases, purchaseGroups, utxos, wallets, funds]);
  const terms = useMemo(() => heldTerms(holdings, filters, new Date()), [holdings, filters]);
  const todo = useMemo(() => attention(holdings, watch, formatAmount), [holdings, watch, formatAmount]);
  const goals = useMemo(
    () => savingsGoals.map((goal) => computeSavingsGoalProgress(goal, utxos, spends, btcUsd, funds, wallets)),
    [savingsGoals, utxos, spends, btcUsd, funds, wallets],
  );
  const gain = metrics.unrealizedPlUsd;
  const records = { purchases, utxos, spends, transfers };
  const started = useGettingStarted();
  const guide = isShown(started.state, records) ? (
    <GettingStartedCard state={started.state} purchased={purchases.length > 0} save={started.save} error={started.error} />
  ) : null;

  if (loadedAt && nothingRecorded(records)) {
    return (
      <DataPage eyebrow="Portfolio" title="Summary" description="What you hold, what it cost and how it has done.">
        {error ? <StatusBanner tone="error" message={error} /> : null}
        {guide ??
          (started.ready ? (
            <EmptyState title="Nothing here yet" description="Add what you bought and what you paid, and this page shows what it's worth." action={<AddFirstPurchase />} />
          ) : null)}
      </DataPage>
    );
  }

  return (
    <DataPage
      eyebrow="Portfolio"
      title="Summary"
      description="What you hold, what it cost and how it has done. Filter it by fund, wallet or year bought."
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
      {guide}
      <NeedsAttention items={todo} />

      <HeldSatsNote feesSats={metrics.networkFeesSats} />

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
          wallets={selectableWallets}
          years={availableYears}
          onChange={setFilters}
        />
      ) : null}

      <section className="card min-w-0 space-y-5 p-5 sm:p-6">
        <div>
          <p className="text-xs uppercase tracking-[0.16em] text-onSurfaceVariant">{filters.year ? `Worth today, bought in ${filters.year}` : "Worth today"}</p>
          <p className="mt-2 break-words text-3xl font-semibold tracking-tight text-primary sm:text-4xl">{formatUsd(metrics.currentValueUsd)}</p>
          <p className="mt-2 text-onSurface">{formatAmount(Math.round(metrics.totalSats))}</p>
          <p className={clsx("mt-1 text-sm", gain != null && gain < 0 ? "text-warnDot" : "text-successDot")}>
            {gain == null
              ? "The bitcoin price isn't available right now."
              : `${gain < 0 ? "Down" : "Up"} ${formatUsd(Math.abs(gain))}${metrics.returnPct != null ? ` (${formatPercent(metrics.returnPct)})` : ""} on what you paid`}
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <MiniMetric label="Cost" value={formatUsd(metrics.investedUsd > 0 ? metrics.investedUsd : null)} detail={`${metrics.purchaseCount} purchase${metrics.purchaseCount === 1 ? "" : "s"}`} />
          <MiniMetric label="Average price per BTC" value={formatUsd(metrics.costBasisAvgPerBtc)} detail={btcUsd != null ? `Now ${formatUsd(btcUsd)}` : undefined} />
          <MiniMetric
            label="Yearly return"
            value={formatPercent(metrics.cagrPct)}
            detail={
              metrics.cagrPct != null
                ? "Each purchase from its own day"
                : metrics.cagrSpanDays != null && metrics.cagrSpanDays < 365
                  ? "Shown a year after the first purchase"
                  : undefined
            }
          />
        </div>
      </section>

      <HeldTermsCard terms={terms} btcUsd={btcUsd} />
      <CompareCard holdings={holdings} filters={filters} btcUsd={btcUsd} onFilter={setFilters} />
      <GoalsCard goals={goals} />

      {canBuildSummaryChart(chartContext) ? (
        <SummaryValueChart context={chartContext} filterLabel={filterLabel} />
      ) : null}

      {spends.length > 0 ? (
        <section className="card p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-onSurface">Sold</h2>
              <p className="mt-1 text-sm text-onSurfaceVariant">
                Your sales in this filter. The tax files are under Insights.
              </p>
            </div>
          </div>
          <p className="mt-3 text-xs text-onSurfaceVariant">{filterLabel}</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MiniMetric label="Sold" value={formatAmount(sales.sats)} />
            <MiniMetric label="Proceeds after fees" value={formatUsd(sales.proceedsUsd)} />
            <MiniMetric
              label="What it cost"
              value={formatUsd(sales.basisUsd)}
            />
            <MiniMetric label="Gain or loss" value={formatUsd(sales.noBasisSats > 0 ? null : sales.proceedsUsd - sales.basisUsd)} />
          </div>
          {sales.noBasisSats > 0 ? (
            <p className="mt-4 text-xs text-warnDot">{formatAmount(sales.noBasisSats)} were sold with no cost recorded, so the gain can&apos;t be worked out.</p>
          ) : null}
        </section>
      ) : null}
      {metrics.networkFeesSats > 0 ? (
        <p className="px-1 text-sm text-onSurfaceVariant">Network fees paid for the coins you hold: {formatAmount(metrics.networkFeesSats)}.</p>
      ) : null}
    </DataPage>
  );
}
