import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { DataPage, MetricCard } from "../../components/DataPage";
import { fundDisplayName } from "../../lib/appData";
import { purchasesByGroupId } from "../../lib/costBasis";
import { formatUsd, formatUsdPerBtc } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import {
  runSafeWithdrawalCalculator,
  parseTaxDateToInstant,
  type SafeWithdrawalResult,
} from "../../lib/safeWithdrawalCalculator";
import {
  hasCustomTaxRates,
  hasMdStateBracketEstimate,
  isTaxProfileComplete,
  formatRatePct,
} from "../../lib/taxProfile";
import { unspentUtxos, unspentUtxosInFund } from "../../lib/taxImpactCalculator";
import { usStateName } from "../../lib/usStates";
import { useHouseholdData } from "../../lib/householdData";

const HORIZON_OPTIONS = [10, 20, 30] as const;

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function parseUsdInput(raw: string): number | null {
  const value = raw.replace(/,/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parsePctInput(raw: string): number | null {
  const value = raw.replace(/%/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function SafeWithdrawalCalculatorRoute() {
  const { funds, utxos, purchases, purchaseGroups, spends, taxProfile, loading } =
    useHouseholdData();
  const { usd: spotUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();

  const [startDateStr, setStartDateStr] = useState(todayIsoDate);
  const [fundId, setFundId] = useState<string | null>(null);
  const [annualSpendStr, setAnnualSpendStr] = useState("");
  const [priceUsdStr, setPriceUsdStr] = useState("");
  const [priceCagrStr, setPriceCagrStr] = useState("0");
  const [horizonYears, setHorizonYears] = useState<number>(30);
  const [view, setView] = useState<"chart" | "table">("table");
  const [result, setResult] = useState<SafeWithdrawalResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const profileReady = isTaxProfileComplete(taxProfile);

  useEffect(() => {
    if (spotUsd != null && !priceUsdStr) {
      setPriceUsdStr(spotUsd.toFixed(2));
    }
  }, [spotUsd, priceUsdStr]);

  const purchasesByGroup = useMemo(
    () => purchasesByGroupId(purchases, purchaseGroups),
    [purchaseGroups, purchases],
  );
  const heldUtxos = useMemo(() => unspentUtxos(utxos, spends), [utxos, spends]);
  const fundsWithUtxos = useMemo(() => {
    const ids = new Set(
      heldUtxos
        .map((utxo) => utxo.fund_id?.trim())
        .filter((id): id is string => !!id),
    );
    return funds.filter((fund) => ids.has(fund.id));
  }, [funds, heldUtxos]);

  const activeFundId = fundId ?? fundsWithUtxos[0]?.id ?? null;
  const poolUtxos = useMemo(() => {
    if (activeFundId) return unspentUtxosInFund(activeFundId, utxos, spends);
    return heldUtxos;
  }, [activeFundId, heldUtxos, spends, utxos]);

  const onCalculate = () => {
    setFormError(null);
    if (!taxProfile || !profileReady) {
      setFormError("Set up your Tax Profile before calculating.");
      return;
    }

    const annualNetSpendUsd = parseUsdInput(annualSpendStr);
    const startPriceUsd = parseUsdInput(priceUsdStr);
    const priceCagrPct = parsePctInput(priceCagrStr) ?? 0;
    const startDate = parseTaxDateToInstant(startDateStr);

    if (!annualNetSpendUsd || annualNetSpendUsd <= 0) {
      setFormError("Enter a positive annual net spend.");
      return;
    }
    if (!startPriceUsd || startPriceUsd <= 0) {
      setFormError("Enter a positive starting BTC price.");
      return;
    }
    if (!startDate) {
      setFormError("Enter a valid start date.");
      return;
    }
    if (poolUtxos.length === 0) {
      setFormError("No unspent UTXOs in the selected scope.");
      return;
    }

    const sourceLabel =
      activeFundId != null
        ? fundDisplayName(activeFundId, funds)
        : "All unspent UTXOs";

    const next = runSafeWithdrawalCalculator({
      poolUtxos,
      annualNetSpendUsd,
      horizonYears,
      priceCagrPct,
      startDate,
      startPriceUsd,
      purchasesByGroup,
      taxProfile,
      sourceLabel,
    });

    if (!next || next.schedule.length === 0) {
      setFormError("Could not model withdrawals with the current inputs.");
      return;
    }
    setResult(next);
  };

  return (
    <DataPage
      eyebrow="Insights"
      title="Safe Withdrawal Estimator"
      description="Model annual net spending from your BTC stack — gross sales, tax drag, and remaining balance year by year."
      actions={
        <Link to="/app/home/insights" className="btn-ghost text-sm">
          ← All tools
        </Link>
      }
    >
      {!profileReady ? (
        <div className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm">
          <p className="text-onSurface">
            Set up your{" "}
            <Link to="/app/home/insights/tax-profile" className="text-primary hover:underline">
              Tax Profile
            </Link>{" "}
            first.
          </p>
        </div>
      ) : (
        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm text-onSurfaceVariant">
          Using Tax Profile: {usStateName(taxProfile!.state)} ·{" "}
          {taxProfile!.filing_status === "married_joint"
            ? "Married filing jointly"
            : "Single"}
          {hasMdStateBracketEstimate(taxProfile) ? " · MD 2026 brackets" : null}
          {hasCustomTaxRates(taxProfile) ? (
            <> · State {formatRatePct(taxProfile!.state_cap_gains_rate_pct) ?? "—"}</>
          ) : null}
        </div>
      )}

      <section className="card p-5 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="label">Annual net spend (USD)</span>
            <input
              className="input"
              inputMode="decimal"
              placeholder="e.g. 80000"
              value={annualSpendStr}
              onChange={(event) =>
                setAnnualSpendStr(event.target.value.replace(/[^\d.]/g, ""))
              }
            />
          </label>
          <label className="block">
            <span className="label">Starting BTC price (USD)</span>
            <input
              className="input"
              inputMode="decimal"
              value={priceUsdStr}
              onChange={(event) =>
                setPriceUsdStr(event.target.value.replace(/[^\d.]/g, ""))
              }
            />
          </label>
          <label className="block">
            <span className="label">BTC price CAGR (% / yr)</span>
            <input
              className="input"
              inputMode="decimal"
              value={priceCagrStr}
              onChange={(event) =>
                setPriceCagrStr(event.target.value.replace(/[^\d.-]/g, ""))
              }
            />
            <p className="mt-1 text-xs text-onSurfaceVariant">
              0% = constant price (conservative). Applied to remaining stack each year.
            </p>
          </label>
          <label className="block">
            <span className="label">First withdrawal date</span>
            <input
              className="input"
              type="date"
              value={startDateStr}
              onChange={(event) => setStartDateStr(event.target.value)}
            />
          </label>
          <label className="block">
            <span className="label">Funding scope</span>
            <select
              className="input"
              value={activeFundId ?? ""}
              onChange={(event) => setFundId(event.target.value || null)}
            >
              <option value="">All unspent UTXOs</option>
              {fundsWithUtxos.map((fund) => (
                <option key={fund.id} value={fund.id}>
                  {fund.name}
                </option>
              ))}
            </select>
          </label>
          <div>
            <span className="label">Horizon</span>
            <div className="inline-flex rounded-pill border border-outline bg-bg p-0.5">
              {HORIZON_OPTIONS.map((years) => (
                <button
                  key={years}
                  type="button"
                  className={clsx(
                    "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
                    horizonYears === years
                      ? "bg-primary text-onPrimary"
                      : "text-onSurfaceVariant hover:text-onSurface",
                  )}
                  onClick={() => setHorizonYears(years)}
                >
                  {years} yr
                </button>
              ))}
            </div>
          </div>
        </div>

        {formError ? <p className="text-sm text-error">{formError}</p> : null}

        <button
          type="button"
          className="btn btn-primary"
          disabled={loading}
          onClick={onCalculate}
        >
          Run projection
        </button>
      </section>

      {result ? (
        <SafeWithdrawalResults
          result={result}
          formatAmount={formatAmount}
          view={view}
          onViewChange={setView}
        />
      ) : null}
    </DataPage>
  );
}

function SafeWithdrawalResults({
  result,
  formatAmount,
  view,
  onViewChange,
}: {
  result: SafeWithdrawalResult;
  formatAmount: (sats: number) => string;
  view: "chart" | "table";
  onViewChange: (view: "chart" | "table") => void;
}) {
  const maxValue = Math.max(
    ...result.schedule.map((row) => row.startingValueUsd),
    1,
  );

  return (
    <section className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="Starting stack"
          value={formatAmount(result.startingSats)}
          detail={formatUsd(result.startingValueUsd)}
          tone="primary"
        />
        <MetricCard
          label="Avg gross withdrawal"
          value={`${result.averageWithdrawalRatePct.toFixed(1)}%`}
          detail={`${formatUsd(result.annualNetSpendUsd)} net / yr target`}
        />
        <MetricCard
          label="Avg tax drag"
          value={`${result.averageEffectiveTaxRatePct.toFixed(1)}%`}
          detail="Of gross sales"
          tone="warn"
        />
        <MetricCard
          label={
            result.survivesHorizon ? "End of horizon" : "Depletion"
          }
          value={formatAmount(result.finalSats)}
          detail={
            result.survivesHorizon
              ? `${formatUsd(result.finalValueUsd)} remaining`
              : result.depletesInYears != null
                ? `Depleted after year ${result.depletesInYears}`
                : "Insufficient stack"
          }
          tone={result.survivesHorizon ? "success" : "warn"}
        />
      </div>

      {result.maxSustainableNetSpendUsd != null ? (
        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm">
          <p className="text-onSurface">
            Max sustainable net spend over {result.horizonYears} years (same assumptions):{" "}
            <span className="font-mono font-semibold text-primary">
              {formatUsd(result.maxSustainableNetSpendUsd)}/yr
            </span>
          </p>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-onSurface">Year-by-year path</h2>
        <div className="inline-flex rounded-pill border border-outline bg-bg p-0.5">
          <button
            type="button"
            className={clsx(
              "rounded-pill px-3 py-1 text-sm font-medium",
              view === "chart" ? "bg-primary text-onPrimary" : "text-onSurfaceVariant",
            )}
            onClick={() => onViewChange("chart")}
          >
            Chart
          </button>
          <button
            type="button"
            className={clsx(
              "rounded-pill px-3 py-1 text-sm font-medium",
              view === "table" ? "bg-primary text-onPrimary" : "text-onSurfaceVariant",
            )}
            onClick={() => onViewChange("table")}
          >
            Table
          </button>
        </div>
      </div>

      {view === "chart" ? (
        <div className="rounded-card border border-outline bg-bg/50 p-4 space-y-3">
          {result.schedule.map((row) => (
            <div key={row.year}>
              <div className="mb-1 flex items-baseline justify-between text-xs">
                <span className="text-onSurface">Year {row.year}</span>
                <span className="font-mono text-onSurfaceVariant">
                  {formatUsd(row.endingValueUsd)} · {formatAmount(row.endingSats)}
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-pill bg-outline/40">
                <div
                  className="h-full rounded-pill bg-primary"
                  style={{ width: `${(row.endingValueUsd / maxValue) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-card border border-outline">
          <table className="w-full min-w-[48rem] text-left text-xs font-mono">
            <thead className="bg-surfaceVariant text-onSurfaceVariant">
              <tr>
                <th className="px-3 py-2 font-sans font-medium">Yr</th>
                <th className="px-3 py-2">BTC price</th>
                <th className="px-3 py-2">Start value</th>
                <th className="px-3 py-2">Gross sale</th>
                <th className="px-3 py-2">Tax</th>
                <th className="px-3 py-2">Net</th>
                <th className="px-3 py-2">Sats sold</th>
                <th className="px-3 py-2">End value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline bg-surface text-onSurface">
              {result.schedule.map((row) => (
                <tr key={row.year}>
                  <td className="px-3 py-2">{row.year}</td>
                  <td className="px-3 py-2">{formatUsdPerBtc(row.btcPriceUsd)}</td>
                  <td className="px-3 py-2">{formatUsd(row.startingValueUsd)}</td>
                  <td className="px-3 py-2">{formatUsd(row.grossWithdrawalUsd)}</td>
                  <td className="px-3 py-2">{formatUsd(row.taxUsd)}</td>
                  <td className="px-3 py-2">{formatUsd(row.netWithdrawalUsd)}</td>
                  <td className="px-3 py-2">{formatAmount(row.satsSold)}</td>
                  <td className="px-3 py-2">{formatUsd(row.endingValueUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-onSurfaceVariant">
        Each year sells the minimum sats needed for your net spend target (via Net Proceeds
        logic), then applies your BTC CAGR to the remaining stack. Does not model income,
        replenishment, or lender paths — estimates only.
      </p>
    </section>
  );
}
