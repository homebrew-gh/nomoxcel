import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { DataPage } from "../../components/DataPage";
import { WealthProjectorChart, dedupeWealthProjectorRows } from "../../components/WealthProjectorChart";
import { fundDisplayName } from "../../lib/appData";
import { formatUsd, formatUsdPerBtc } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import { impliedPowerLawCagrPct, powerLawBandPriceUsd } from "../../lib/bitcoinPowerLaw";
import {
  defaultCustomCagrPct,
  runWealthProjector,
  wealthScopeMetrics,
  WEALTH_PRICE_MODEL_OPTIONS,
  type DcaFrequency,
  type WealthPriceModel,
  type WealthProjectorResult,
} from "../../lib/wealthProjector";
import { unspentUtxos } from "../../lib/taxImpactCalculator";
import { useHouseholdData } from "../../lib/householdData";

const HORIZON_OPTIONS = [10, 20, 30] as const;

function parseUsdInput(raw: string): number | null {
  const value = raw.replace(/,/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatPercent(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function formatHoldYears(days: number | null): string {
  if (days == null) return "—";
  const years = days / 365.25;
  if (years >= 1) return `${years.toFixed(1)} yr`;
  return `${Math.round(days)} days`;
}

export function WealthProjectorRoute() {
  const { funds, utxos, purchases, purchaseGroups, spends, loading } = useHouseholdData();
  const { usd: spotUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();

  const [fundId, setFundId] = useState<string | null>(null);
  const [horizonYears, setHorizonYears] = useState<number>(20);
  const [priceModel, setPriceModel] = useState<WealthPriceModel>("power_law_floor");
  const [customCagrStr, setCustomCagrStr] = useState("");
  const [dcaEnabled, setDcaEnabled] = useState(false);
  const [dcaUsdStr, setDcaUsdStr] = useState("");
  const [dcaFrequency, setDcaFrequency] = useState<DcaFrequency>("monthly");
  const [result, setResult] = useState<WealthProjectorResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const heldUtxos = useMemo(() => unspentUtxos(utxos, spends), [utxos, spends]);

  const fundsWithUtxos = useMemo(() => {
    const ids = new Set(
      heldUtxos
        .map((utxo) => utxo.fund_id?.trim())
        .filter((id): id is string => !!id),
    );
    return funds.filter((fund) => ids.has(fund.id));
  }, [funds, heldUtxos]);

  const activeFundId = fundId;

  useEffect(() => {
    if (spotUsd != null && !customCagrStr) {
      setCustomCagrStr(defaultCustomCagrPct(spotUsd).toFixed(1));
    }
  }, [spotUsd, customCagrStr]);

  const scopeLabel =
    activeFundId != null
      ? fundDisplayName(activeFundId, funds)
      : "All unspent UTXOs";

  const scopePreview = useMemo(() => {
    if (spotUsd == null) return null;
    return wealthScopeMetrics({
      utxos,
      spends,
      purchases,
      purchaseGroups,
      fundId: activeFundId,
      spotUsd,
    });
  }, [activeFundId, purchases, purchaseGroups, spends, spotUsd, utxos]);

  const floorCagrHint = useMemo(() => {
    if (spotUsd == null) return null;
    const endMs = Date.now() + horizonYears * 365.25 * 86_400_000;
    return impliedPowerLawCagrPct(Date.now(), endMs, "floor");
  }, [horizonYears, spotUsd]);

  const onProject = () => {
    setFormError(null);
    if (spotUsd == null || spotUsd <= 0) {
      setFormError("BTC spot price is unavailable.");
      return;
    }
    const metrics = wealthScopeMetrics({
      utxos,
      spends,
      purchases,
      purchaseGroups,
      fundId: activeFundId,
      spotUsd,
    });
    if (metrics.startingSats <= 0) {
      setFormError("No unspent sats in the selected scope.");
      return;
    }
    if (priceModel === "portfolio_cagr" && metrics.portfolioCagrPct == null) {
      setFormError(
        "Portfolio CAGR needs linked purchase history in this scope. Choose a power-law model instead.",
      );
      return;
    }
    const customCagr = parseUsdInput(customCagrStr.replace(/[^\d.-]/g, "")) ?? 0;
    const dcaUsd = parseUsdInput(dcaUsdStr) ?? 0;
    if (dcaEnabled && dcaUsd <= 0) {
      setFormError("Enter a positive DCA amount or turn off DCA.");
      return;
    }

    const next = runWealthProjector({
      scopeLabel,
      startingSats: metrics.startingSats,
      spotUsd,
      horizonYears,
      priceModel,
      customCagrPct: customCagr,
      portfolioCagrPct: metrics.portfolioCagrPct,
      portfolioCagrSpanDays: metrics.portfolioCagrSpanDays,
      dcaUsdPerPeriod: dcaUsd,
      dcaFrequency,
      dcaEnabled,
    });
    if (!next) {
      setFormError("Could not run projection with the current inputs.");
      return;
    }
    setResult(next);
  };

  return (
    <DataPage
      eyebrow="Insights"
      title="Wealth Projector"
      description="Project your unspent stack with optional DCA. BTC USD path defaults to the conservative power-law corridor floor."
      actions={
        <Link to="/app/home/insights" className="btn-ghost text-sm">
          ← All tools
        </Link>
      }
    >
      {scopePreview && scopePreview.startingSats > 0 ? (
        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm text-onSurfaceVariant">
          Starting stack: {formatAmount(scopePreview.startingSats)}
          {" · "}
          {formatUsd(scopePreview.currentValueUsd)} at spot
          {scopePreview.portfolioCagrPct != null ? (
            <>
              {" · "}
              Portfolio CAGR {formatPercent(scopePreview.portfolioCagrPct)}
              {scopePreview.portfolioCagrSpanDays != null
                ? ` (${formatHoldYears(scopePreview.portfolioCagrSpanDays)})`
                : null}
            </>
          ) : null}
        </div>
      ) : (
        <div className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-onSurface">
          Assign purchases to UTXOs and record unspent holdings to project from your stack.
        </div>
      )}

      <section className="card p-5 space-y-4">
        <label className="block">
          <span className="label">Scope</span>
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

        <label className="block">
          <span className="label">BTC USD growth model</span>
          <select
            className="input"
            value={priceModel}
            onChange={(event) => setPriceModel(event.target.value as WealthPriceModel)}
          >
            {WEALTH_PRICE_MODEL_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-onSurfaceVariant">
            {WEALTH_PRICE_MODEL_OPTIONS.find((o) => o.value === priceModel)?.description}
            {priceModel.startsWith("power_law") && floorCagrHint != null ? (
              <> Implied floor CAGR over horizon: {formatPercent(floorCagrHint)}.</>
            ) : null}
          </p>
        </label>

        {priceModel === "custom_cagr" ? (
          <label className="block">
            <span className="label">Custom annual BTC CAGR (%)</span>
            <input
              className="input"
              inputMode="decimal"
              value={customCagrStr}
              onChange={(event) =>
                setCustomCagrStr(event.target.value.replace(/[^\d.-]/g, ""))
              }
            />
          </label>
        ) : null}

        <div className="rounded-card border border-outline bg-bg/50 p-4 space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={dcaEnabled}
              onChange={(event) => setDcaEnabled(event.target.checked)}
            />
            <span className="font-medium text-onSurface">Include ongoing DCA</span>
          </label>
          {dcaEnabled ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block">
                <span className="label">Amount per period (USD)</span>
                <input
                  className="input"
                  inputMode="decimal"
                  placeholder="e.g. 500"
                  value={dcaUsdStr}
                  onChange={(event) =>
                    setDcaUsdStr(event.target.value.replace(/[^\d.]/g, ""))
                  }
                />
              </label>
              <label className="block">
                <span className="label">Frequency</span>
                <select
                  className="input"
                  value={dcaFrequency}
                  onChange={(event) =>
                    setDcaFrequency(event.target.value as DcaFrequency)
                  }
                >
                  <option value="monthly">Monthly</option>
                  <option value="weekly">Weekly</option>
                </select>
              </label>
            </div>
          ) : null}
        </div>

        {formError ? <p className="text-sm text-error">{formError}</p> : null}

        <button
          type="button"
          className="btn-primary"
          disabled={loading || spotUsd == null}
          onClick={onProject}
        >
          Project
        </button>
      </section>

      {result ? <WealthProjectorResults result={result} spotUsd={spotUsd!} /> : null}

      <details className="rounded-card border border-outline bg-bg/50 text-sm group">
        <summary className="cursor-pointer list-none px-4 py-3 text-onSurfaceVariant hover:text-onSurface [&::-webkit-details-marker]:hidden">
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden
              className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-outline text-xs font-semibold"
            >
              i
            </span>
            <span className="font-medium">Power law &amp; disclaimer</span>
          </span>
        </summary>
        <div className="space-y-2 border-t border-outline px-4 py-3 text-onSurfaceVariant">
          <p>
            The default model uses the Bitcoin power-law corridor floor: median fit{" "}
            <span className="font-mono text-onSurface">price ≈ A × days^n</span> (Burger 2019
            empirical OLS; n ≈ 5.67), shifted −1.5σ in log space — the same band idea as
            bitcoinpower.law and satsplanner.app.
          </p>
          <p>
            DCA buys sats at the selected model price on each period. Your ending stack
            shows floor / trend / ceiling USD values so you can see the corridor range.
          </p>
          <p>
            Illustration only. Past patterns are not forecasts. Your personal UTXO stack and
            purchase history drive starting sats; BTC USD paths are modeled separately.
          </p>
        </div>
      </details>
    </DataPage>
  );
}

function WealthProjectorResults({
  result: r,
  spotUsd,
}: {
  result: WealthProjectorResult;
  spotUsd: number;
}) {
  const { formatAmount } = useBtcUnit();
  const [historyView, setHistoryView] = useState<"chart" | "table">("chart");
  const trendNow = powerLawBandPriceUsd(Date.now(), "trend");
  const spotVsTrend =
    trendNow > 0 ? `${Math.round((spotUsd / trendNow - 1) * 100)}% vs trend` : null;
  const showCorridor =
    r.priceModel.startsWith("power_law") || r.priceModel === "portfolio_cagr";
  const rows = dedupeWealthProjectorRows(r.rows);

  return (
    <section className="card p-5 space-y-4 border-primary/30">
      <div>
        <p className="text-sm text-primary font-medium">Scope: {r.scopeLabel}</p>
        <p className="mt-1 text-xs text-onSurfaceVariant">
          {r.horizonYears}-year horizon · Model:{" "}
          {WEALTH_PRICE_MODEL_OPTIONS.find((o) => o.value === r.priceModel)?.label}
          {r.impliedPriceCagrPct != null
            ? ` · Implied price CAGR ${formatPercent(r.impliedPriceCagrPct)}`
            : null}
          {spotVsTrend ? ` · Spot ${spotVsTrend}` : null}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="text-xs text-onSurfaceVariant">Ending stack</p>
          <p className="font-mono text-lg font-semibold text-onSurface">
            {formatAmount(r.endingSats)}
          </p>
          {r.totalDcaInvestedUsd > 0 ? (
            <p className="text-xs text-onSurfaceVariant">
              + {formatUsd(r.totalDcaInvestedUsd)} DCA invested
            </p>
          ) : null}
        </div>
        <div>
          <p className="text-xs text-onSurfaceVariant">Selected model value</p>
          <p className="font-mono text-lg font-semibold text-onSurface">
            {formatUsd(r.endingValueUsdSelected)}
          </p>
          <p className="text-xs text-onSurfaceVariant">
            @ {formatUsdPerBtc(r.endingPriceUsdSelected)}
          </p>
        </div>
      </div>

      {showCorridor ? (
        <div className="rounded-card border border-outline bg-bg/50 px-3 py-2 text-sm font-mono text-onSurfaceVariant space-y-1">
          <p className="text-xs font-sans font-medium text-onSurface">
            Corridor range at horizon (same sats)
          </p>
          <p>Floor: {formatUsd(r.endingValueUsdFloor)}</p>
          <p>Trend: {formatUsd(r.endingValueUsdTrend)}</p>
          <p>Ceiling: {formatUsd(r.endingValueUsdCeiling)}</p>
        </div>
      ) : null}

      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-onSurface">Projection over time</h3>
          <div className="inline-flex rounded-pill border border-outline bg-bg p-0.5">
            <button
              type="button"
              className={clsx(
                "rounded-pill px-3 py-1 text-xs font-medium transition-colors",
                historyView === "chart"
                  ? "bg-primary text-onPrimary"
                  : "text-onSurfaceVariant hover:text-onSurface",
              )}
              onClick={() => setHistoryView("chart")}
            >
              Graph
            </button>
            <button
              type="button"
              className={clsx(
                "rounded-pill px-3 py-1 text-xs font-medium transition-colors",
                historyView === "table"
                  ? "bg-primary text-onPrimary"
                  : "text-onSurfaceVariant hover:text-onSurface",
              )}
              onClick={() => setHistoryView("table")}
            >
              Table
            </button>
          </div>
        </div>

        {historyView === "chart" ? (
          <div className="mt-3">
            <WealthProjectorChart rows={rows} showCorridor={showCorridor} />
          </div>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[32rem] text-left text-xs font-mono">
              <thead className="text-onSurfaceVariant">
                <tr>
                  <th className="py-1 pr-3">Year</th>
                  <th className="py-1 pr-3">Stack</th>
                  <th className="py-1 pr-3">DCA in</th>
                  <th className="py-1 pr-3">Value (sel.)</th>
                  {showCorridor ? (
                    <>
                      <th className="py-1 pr-3">Floor</th>
                      <th className="py-1 pr-3">Trend</th>
                      <th className="py-1">Ceiling</th>
                    </>
                  ) : null}
                </tr>
              </thead>
              <tbody className="text-onSurface">
                {rows.map((row) => (
                  <tr key={row.calendarYear} className="border-t border-outline/60">
                    <td className="py-1.5 pr-3">{row.calendarYear}</td>
                    <td className="py-1.5 pr-3">{formatAmount(row.totalSats)}</td>
                    <td className="py-1.5 pr-3">{formatUsd(row.cumulativeDcaUsd)}</td>
                    <td className="py-1.5 pr-3">{formatUsd(row.valueUsdSelected)}</td>
                    {showCorridor ? (
                      <>
                        <td className="py-1.5 pr-3">{formatUsd(row.valueUsdFloor)}</td>
                        <td className="py-1.5 pr-3">{formatUsd(row.valueUsdTrend)}</td>
                        <td className="py-1.5">{formatUsd(row.valueUsdCeiling)}</td>
                      </>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
