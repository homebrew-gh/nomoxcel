import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { BtcLoanThresholdChart } from "../../components/BtcLoanThresholdChart";
import { BtcLoanStressTestSection } from "../../components/BtcLoanStressTestSection";
import { DataPage } from "../../components/DataPage";
import { fundDisplayName } from "../../lib/appData";
import {
  LOAN_INTEREST_MODE_OPTIONS,
  LOAN_LTV_PRESETS,
  collateralUsdFromSats,
  formatLoanTermMonths,
  loanPrincipalFromLtv,
  runBtcLoanCalculator,
  type BtcLoanCalculatorResult,
  type LoanInterestMode,
  type LoanLtvPreset,
} from "../../lib/btcLoanCalculator";
import { formatUsd, formatUsdPerBtc } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import { unspentUtxos } from "../../lib/taxImpactCalculator";
import { wealthScopeMetrics } from "../../lib/wealthProjector";
import { useHouseholdData } from "../../lib/householdData";

const TERM_OPTIONS = [
  { months: 12, label: "1 yr" },
  { months: 36, label: "3 yr" },
  { months: 60, label: "5 yr" },
] as const;

type LoanSizingMode = "ltv" | "amount";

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

export function BtcLoanCalculatorRoute() {
  const { funds, utxos, purchases, purchaseGroups, spends, loading } = useHouseholdData();
  const { usd: spotUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();

  const [fundId, setFundId] = useState<string | null>(null);
  const [ltvPreset, setLtvPreset] = useState<LoanLtvPreset>("standard_50_80");
  const [initialLtvStr, setInitialLtvStr] = useState("50");
  const [marginCallLtvStr, setMarginCallLtvStr] = useState("75");
  const [liquidationLtvStr, setLiquidationLtvStr] = useState("80");
  const [loanSizingMode, setLoanSizingMode] = useState<LoanSizingMode>("ltv");
  const [loanAmountStr, setLoanAmountStr] = useState("");
  const [aprStr, setAprStr] = useState("10");
  const [termMonths, setTermMonths] = useState(36);
  const [interestMode, setInterestMode] = useState<LoanInterestMode>("interest_only_pay");
  const [result, setResult] = useState<BtcLoanCalculatorResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [scheduleView, setScheduleView] = useState<"chart" | "table">("chart");

  const heldUtxos = useMemo(() => unspentUtxos(utxos, spends), [utxos, spends]);
  const fundsWithUtxos = useMemo(() => {
    const ids = new Set(
      heldUtxos
        .map((utxo) => utxo.fund_id?.trim())
        .filter((id): id is string => !!id),
    );
    return funds.filter((fund) => ids.has(fund.id));
  }, [funds, heldUtxos]);

  const scopeLabel =
    fundId != null ? fundDisplayName(fundId, funds) : "All unspent UTXOs";

  const scope = useMemo(() => {
    if (spotUsd == null) return null;
    return wealthScopeMetrics({
      utxos,
      spends,
      purchases,
      purchaseGroups,
      fundId,
      spotUsd,
    });
  }, [fundId, purchases, purchaseGroups, spends, spotUsd, utxos]);

  const applyPreset = (preset: LoanLtvPreset) => {
    setLtvPreset(preset);
    const config = LOAN_LTV_PRESETS[preset];
    setInitialLtvStr(String(config.initialLtvPct));
    setMarginCallLtvStr(String(config.marginCallLtvPct));
    setLiquidationLtvStr(String(config.liquidationLtvPct));
  };

  const onCalculate = () => {
    setFormError(null);
    if (spotUsd == null || spotUsd <= 0) {
      setFormError("BTC spot price is unavailable.");
      return;
    }
    if (!scope || scope.startingSats <= 0) {
      setFormError("No unspent collateral in the selected scope.");
      return;
    }

    const marginCallLtv = parsePctInput(marginCallLtvStr);
    const liquidationLtv = parsePctInput(liquidationLtvStr);
    const apr = parsePctInput(aprStr);
    const initialLtv = parsePctInput(initialLtvStr);

    if (marginCallLtv == null || liquidationLtv == null || apr == null) {
      setFormError("Enter valid percentage values for APR and LTV thresholds.");
      return;
    }
    if (liquidationLtv <= marginCallLtv) {
      setFormError("Liquidation LTV must be above margin-call LTV.");
      return;
    }

    let loanPrincipalUsd: number | null = null;
    if (loanSizingMode === "amount") {
      loanPrincipalUsd = parseUsdInput(loanAmountStr);
      if (loanPrincipalUsd == null || loanPrincipalUsd <= 0) {
        setFormError("Enter a positive loan amount in USD.");
        return;
      }
    } else if (initialLtv == null || initialLtv <= 0 || initialLtv >= 100) {
      setFormError("Enter a valid initial LTV between 0 and 100.");
      return;
    }

    const next = runBtcLoanCalculator({
      scopeLabel,
      collateralSats: scope.startingSats,
      spotBtcUsd: spotUsd,
      loanPrincipalUsd,
      initialLtvPct: initialLtv ?? 50,
      aprPct: apr,
      termMonths,
      interestMode,
      marginCallLtvPct: marginCallLtv,
      liquidationLtvPct: liquidationLtv,
    });

    if (!next) {
      setFormError(
        "Could not model this loan — check LTV limits vs collateral and loan size.",
      );
      return;
    }
    setResult(next);
  };

  const previewLoanUsd =
    scope && spotUsd != null && loanSizingMode === "ltv"
      ? loanPrincipalFromLtv(
          collateralUsdFromSats(scope.startingSats, spotUsd),
          parsePctInput(initialLtvStr) ?? 0,
        )
      : null;

  return (
    <DataPage
      eyebrow="Insights"
      title="BTC Loan Estimator"
      description="Estimate interest, payment schedule, and margin-call / liquidation BTC prices for a loan against your stack."
      actions={
        <Link to="/app/home/insights" className="btn-ghost text-sm">
          ← All tools
        </Link>
      }
    >
      {scope && scope.startingSats > 0 && spotUsd != null ? (
        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm text-onSurfaceVariant">
          Collateral: {formatAmount(scope.startingSats)} ·{" "}
          {formatUsd(scope.currentValueUsd)} at {formatUsdPerBtc(spotUsd)}
          {loanSizingMode === "ltv" && previewLoanUsd != null && previewLoanUsd > 0 ? (
            <>
              {" · "}
              ~{formatUsd(previewLoanUsd)} at {initialLtvStr}% LTV
            </>
          ) : null}
        </div>
      ) : (
        <div className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-onSurface">
          Record unspent UTXOs to model a loan against your holdings.
        </div>
      )}

      <section className="card p-5 space-y-4">
        <label className="block">
          <span className="label">Collateral scope</span>
          <select
            className="input"
            value={fundId ?? ""}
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

        <label className="block">
          <span className="label">LTV preset (edit below)</span>
          <select
            className="input"
            value={ltvPreset}
            onChange={(event) => applyPreset(event.target.value as LoanLtvPreset)}
          >
            {(Object.keys(LOAN_LTV_PRESETS) as LoanLtvPreset[]).map((key) => (
              <option key={key} value={key}>
                {LOAN_LTV_PRESETS[key].label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-onSurfaceVariant">
            {LOAN_LTV_PRESETS[ltvPreset].description}
          </p>
        </label>

        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block">
            <span className="label">Initial LTV (%)</span>
            <input
              className="input"
              inputMode="decimal"
              value={initialLtvStr}
              onChange={(event) => {
                setLtvPreset("custom");
                setInitialLtvStr(event.target.value.replace(/[^\d.]/g, ""));
              }}
              disabled={loanSizingMode === "amount"}
            />
          </label>
          <label className="block">
            <span className="label">Margin call LTV (%)</span>
            <input
              className="input"
              inputMode="decimal"
              value={marginCallLtvStr}
              onChange={(event) => {
                setLtvPreset("custom");
                setMarginCallLtvStr(event.target.value.replace(/[^\d.]/g, ""));
              }}
            />
          </label>
          <label className="block">
            <span className="label">Liquidation LTV (%)</span>
            <input
              className="input"
              inputMode="decimal"
              value={liquidationLtvStr}
              onChange={(event) => {
                setLtvPreset("custom");
                setLiquidationLtvStr(event.target.value.replace(/[^\d.]/g, ""));
              }}
            />
          </label>
        </div>

        <div>
          <span className="label">Loan size</span>
          <div className="inline-flex rounded-pill border border-outline bg-bg p-0.5">
            <button
              type="button"
              className={clsx(
                "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
                loanSizingMode === "ltv"
                  ? "bg-primary text-onPrimary"
                  : "text-onSurfaceVariant hover:text-onSurface",
              )}
              onClick={() => setLoanSizingMode("ltv")}
            >
              From LTV
            </button>
            <button
              type="button"
              className={clsx(
                "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
                loanSizingMode === "amount"
                  ? "bg-primary text-onPrimary"
                  : "text-onSurfaceVariant hover:text-onSurface",
              )}
              onClick={() => setLoanSizingMode("amount")}
            >
              Fixed USD
            </button>
          </div>
        </div>

        {loanSizingMode === "amount" ? (
          <label className="block">
            <span className="label">Loan principal (USD)</span>
            <input
              className="input"
              inputMode="decimal"
              placeholder="e.g. 50000"
              value={loanAmountStr}
              onChange={(event) =>
                setLoanAmountStr(event.target.value.replace(/[^\d.]/g, ""))
              }
            />
          </label>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="label">APR (%)</span>
            <input
              className="input"
              inputMode="decimal"
              placeholder="e.g. 10"
              value={aprStr}
              onChange={(event) => setAprStr(event.target.value.replace(/[^\d.]/g, ""))}
            />
          </label>
          <label className="block">
            <span className="label">Term</span>
            <select
              className="input"
              value={termMonths}
              onChange={(event) => setTermMonths(Number.parseInt(event.target.value, 10))}
            >
              {TERM_OPTIONS.map((option) => (
                <option key={option.months} value={option.months}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block">
          <span className="label">Interest structure</span>
          <select
            className="input"
            value={interestMode}
            onChange={(event) =>
              setInterestMode(event.target.value as LoanInterestMode)
            }
          >
            {LOAN_INTEREST_MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-onSurfaceVariant">
            {
              LOAN_INTEREST_MODE_OPTIONS.find((option) => option.value === interestMode)
                ?.description
            }
          </p>
        </label>

        {formError ? <p className="text-sm text-error">{formError}</p> : null}

        <button
          type="button"
          className="btn-primary"
          disabled={loading || spotUsd == null}
          onClick={onCalculate}
        >
          Estimate loan
        </button>
      </section>

      {result ? <BtcLoanResults result={result} scheduleView={scheduleView} onScheduleViewChange={setScheduleView} /> : null}

      <details className="rounded-card border border-outline bg-bg/50 text-sm group">
        <summary className="cursor-pointer list-none px-4 py-3 text-onSurfaceVariant hover:text-onSurface [&::-webkit-details-marker]:hidden">
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden
              className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-outline text-xs font-semibold"
            >
              i
            </span>
            <span className="font-medium">How this works &amp; disclaimer</span>
          </span>
        </summary>
        <div className="space-y-2 border-t border-outline px-4 py-3 text-onSurfaceVariant">
          <p>
            <span className="font-medium text-onSurface">LTV</span> = outstanding debt ÷
            collateral USD. When BTC falls, LTV rises. Margin-call and liquidation prices are
            the BTC spot levels where your debt hits each threshold (collateral held fixed).
          </p>
          <p>
            At 50% initial LTV and 80% liquidation, the liquidation price is 0.625× today&apos;s
            spot — a 37.5% BTC drop from origination. Capitalized interest raises debt over
            time, which <span className="font-medium text-onSurface">raises</span> those
            threshold prices even if BTC is flat.
          </p>
          <p>
            Presets are illustrative (SALT-style tiers, common 50→80% structures). Every lender
            differs. Stress tests use simplified LTV math and public price history — not
            lender-specific liquidation rules. This is not an offer, quote, or financial advice.
          </p>
        </div>
      </details>
    </DataPage>
  );
}

function BtcLoanResults({
  result: r,
  scheduleView,
  onScheduleViewChange,
}: {
  result: BtcLoanCalculatorResult;
  scheduleView: "chart" | "table";
  onScheduleViewChange: (view: "chart" | "table") => void;
}) {
  const { formatAmount } = useBtcUnit();

  return (
    <section className="card p-5 space-y-4 border-primary/30">
      <div>
        <p className="text-sm text-primary font-medium">Scope: {r.scopeLabel}</p>
        <p className="mt-1 text-xs text-onSurfaceVariant">
          {formatLoanTermMonths(r.termMonths)} · {r.aprPct}% APR ·{" "}
          {LOAN_INTEREST_MODE_OPTIONS.find((o) => o.value === r.interestMode)?.label}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label="Loan principal" value={formatUsd(r.loanPrincipalUsd)} />
        <Metric
          label="Total interest"
          value={formatUsd(r.totalInterestUsd)}
          detail={
            r.interestMode === "interest_only_pay"
              ? "Paid out of pocket"
              : r.interestMode === "interest_only_capitalize"
                ? "Added to balance"
                : "Included in payments"
          }
        />
        <Metric
          label="Ending balance"
          value={formatUsd(r.endingBalanceUsd)}
          detail={r.interestMode === "amortizing" ? "After term" : "Principal due"}
        />
        <Metric
          label="Initial LTV"
          value={`${r.initialLtvPct.toFixed(1)}%`}
          detail={`${formatAmount(r.collateralSats)} collateral`}
        />
      </div>

      <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 space-y-2">
        <p className="text-xs font-medium text-onSurface">Price thresholds at origination</p>
        <p className="font-mono text-sm text-onSurface">
          Spot: {formatUsdPerBtc(r.spotBtcUsd)}
        </p>
        <p className="font-mono text-sm text-warnDot">
          Margin call ({r.marginCallLtvPct}% LTV):{" "}
          {formatUsdPerBtc(r.initialMarginCallPriceUsd)}
          {r.initialDropToMarginCallPct != null
            ? ` · BTC −${r.initialDropToMarginCallPct.toFixed(1)}%`
            : null}
        </p>
        <p className="font-mono text-sm text-error">
          Liquidation ({r.liquidationLtvPct}% LTV):{" "}
          {formatUsdPerBtc(r.initialLiquidationPriceUsd)}
          {r.initialDropToLiquidationPct != null
            ? ` · BTC −${r.initialDropToLiquidationPct.toFixed(1)}%`
            : null}
        </p>
        {r.bufferUsdToLiquidation != null ? (
          <p className="text-xs text-onSurfaceVariant">
            Buffer to liquidation: {formatUsdPerBtc(r.bufferUsdToLiquidation)} below spot
          </p>
        ) : null}
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-onSurface">Threshold prices over term</h3>
          <div className="inline-flex rounded-pill border border-outline bg-bg p-0.5">
            <button
              type="button"
              className={clsx(
                "rounded-pill px-3 py-1 text-xs font-medium transition-colors",
                scheduleView === "chart"
                  ? "bg-primary text-onPrimary"
                  : "text-onSurfaceVariant hover:text-onSurface",
              )}
              onClick={() => onScheduleViewChange("chart")}
            >
              Graph
            </button>
            <button
              type="button"
              className={clsx(
                "rounded-pill px-3 py-1 text-xs font-medium transition-colors",
                scheduleView === "table"
                  ? "bg-primary text-onPrimary"
                  : "text-onSurfaceVariant hover:text-onSurface",
              )}
              onClick={() => onScheduleViewChange("table")}
            >
              Table
            </button>
          </div>
        </div>

        {scheduleView === "chart" ? (
          <div className="mt-3">
            <BtcLoanThresholdChart rows={r.schedule} spotBtcUsd={r.spotBtcUsd} />
          </div>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[40rem] text-left text-xs font-mono">
              <thead className="text-onSurfaceVariant">
                <tr>
                  <th className="py-1 pr-3">Mo</th>
                  <th className="py-1 pr-3">Debt</th>
                  <th className="py-1 pr-3">Interest</th>
                  <th className="py-1 pr-3">Payment</th>
                  <th className="py-1 pr-3">Cum. interest</th>
                  <th className="py-1 pr-3">Margin call</th>
                  <th className="py-1">Liquidation</th>
                </tr>
              </thead>
              <tbody className="text-onSurface">
                {r.schedule.map((row) => (
                  <tr key={row.month} className="border-t border-outline/60">
                    <td className="py-1.5 pr-3">{row.month}</td>
                    <td className="py-1.5 pr-3">{formatUsd(row.outstandingDebtUsd)}</td>
                    <td className="py-1.5 pr-3">{formatUsd(row.interestThisMonthUsd)}</td>
                    <td className="py-1.5 pr-3">{formatUsd(row.paymentThisMonthUsd)}</td>
                    <td className="py-1.5 pr-3">{formatUsd(row.cumulativeInterestUsd)}</td>
                    <td className="py-1.5 pr-3">{formatUsdPerBtc(row.marginCallPriceUsd)}</td>
                    <td className="py-1.5">{formatUsdPerBtc(row.liquidationPriceUsd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-card border border-outline bg-bg/50 px-4 py-4">
        <BtcLoanStressTestSection loan={r} />
      </div>
    </section>
  );
}

function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail?: string;
}) {
  return (
    <div className="rounded-card border border-outline bg-bg/40 px-3 py-2">
      <p className="text-xs text-onSurfaceVariant">{label}</p>
      <p className="font-mono text-base font-semibold text-onSurface">{value}</p>
      {detail ? <p className="text-xs text-onSurfaceVariant">{detail}</p> : null}
    </div>
  );
}
