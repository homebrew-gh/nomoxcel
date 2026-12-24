import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { DataPage, MetricCard } from "../../components/DataPage";
import { fundDisplayName } from "../../lib/appData";
import { purchasesByGroupId } from "../../lib/costBasis";
import {
  formatUsd,
  formatUsdPerBtc,
  formatUtxoPrimaryLabel,
} from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import {
  runNetProceedsCalculator,
  type NetProceedsResult,
} from "../../lib/netProceedsCalculator";
import { parseTaxDateToInstant } from "../../lib/taxLotMath";
import {
  hasCustomTaxRates,
  hasMdStateBracketEstimate,
  isTaxProfileComplete,
  formatRatePct,
} from "../../lib/taxProfile";
import {
  unspentUtxos,
  unspentUtxosInFund,
} from "../../lib/taxImpactCalculator";
import { usStateName } from "../../lib/usStates";
import { useHouseholdData } from "../../lib/householdData";

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function parseUsdInput(raw: string): number | null {
  const value = raw.replace(/,/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function NetProceedsCalculatorRoute() {
  const { funds, utxos, purchases, purchaseGroups, spends, taxProfile, loading } =
    useHouseholdData();
  const { usd: spotUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();

  const [saleDateStr, setSaleDateStr] = useState(todayIsoDate);
  const [fundId, setFundId] = useState<string | null>(null);
  const [targetNetStr, setTargetNetStr] = useState("");
  const [priceUsdStr, setPriceUsdStr] = useState("");
  const [result, setResult] = useState<NetProceedsResult | null>(null);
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

    const targetNetUsd = parseUsdInput(targetNetStr);
    const price = parseUsdInput(priceUsdStr);
    const saleDate = parseTaxDateToInstant(saleDateStr);

    if (!targetNetUsd || targetNetUsd <= 0) {
      setFormError("Enter a positive net USD target.");
      return;
    }
    if (!price || price <= 0) {
      setFormError("Enter a positive BTC price.");
      return;
    }
    if (!saleDate) {
      setFormError("Enter a valid sale date.");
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

    const next = runNetProceedsCalculator({
      poolUtxos,
      targetNetUsd,
      pricePerBtcUsd: price,
      saleDate,
      saleDateLabel: saleDateStr,
      purchasesByGroup,
      taxProfile,
      sourceLabel,
    });

    if (!next) {
      setFormError(
        "Target exceeds what this scope can provide after tax at the current price.",
      );
      return;
    }
    setResult(next);
  };

  return (
    <DataPage
      eyebrow="Insights"
      title="Net Proceeds Calculator"
      description="Work backward from cash you need after tax — see gross sale proceeds, sats to spend, and estimated tax drag."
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
            <span className="label">Net cash needed (USD)</span>
            <input
              className="input"
              inputMode="decimal"
              placeholder="e.g. 50000"
              value={targetNetStr}
              onChange={(event) =>
                setTargetNetStr(event.target.value.replace(/[^\d.]/g, ""))
              }
            />
          </label>
          <label className="block">
            <span className="label">Sale date</span>
            <input
              className="input"
              type="date"
              value={saleDateStr}
              onChange={(event) => setSaleDateStr(event.target.value)}
            />
          </label>
          <label className="block">
            <span className="label">BTC price (USD)</span>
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
        </div>

        {formError ? <p className="text-sm text-error">{formError}</p> : null}

        <button
          type="button"
          className="btn btn-primary"
          disabled={loading}
          onClick={onCalculate}
        >
          Calculate
        </button>
      </section>

      {result ? (
        <section className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              label="Gross proceeds"
              value={formatUsd(result.grossProceedsUsd)}
              detail={`Target net ${formatUsd(result.targetNetUsd)}`}
              tone="primary"
            />
            <MetricCard
              label="Estimated tax"
              value={formatUsd(result.totalTaxUsd)}
              detail={`${result.effectiveTaxRatePct.toFixed(1)}% of gross`}
              tone="warn"
            />
            <MetricCard
              label="Sats to sell"
              value={formatAmount(result.satsToSell)}
              detail={formatUsdPerBtc(result.priceUsd)}
            />
            <MetricCard
              label="Net proceeds"
              value={formatUsd(result.netProceedsUsd)}
              detail={result.sourceLabel}
              tone="success"
            />
          </div>

          <div className="rounded-card border border-outline bg-bg/50 p-4 space-y-2">
            <h2 className="text-sm font-semibold text-onSurface">Suggested UTXOs</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] text-left text-xs font-mono">
                <thead className="text-onSurfaceVariant">
                  <tr>
                    <th className="py-1 pr-3 font-sans font-medium">UTXO</th>
                    <th className="py-1 pr-3">Used</th>
                    <th className="py-1 pr-3">Proceeds</th>
                    <th className="py-1 pr-3">Gain</th>
                    <th className="py-1">Term</th>
                  </tr>
                </thead>
                <tbody className="text-onSurface">
                  {result.taxImpact.selectedUtxos.map((row) => (
                    <tr key={row.utxo.id} className="border-t border-outline/60">
                      <td className="py-2 pr-3 font-sans">
                        {formatUtxoPrimaryLabel(row.utxo)}
                      </td>
                      <td className="py-2 pr-3">{formatAmount(row.usedSats)}</td>
                      <td className="py-2 pr-3">{formatUsd(row.proceedsUsd)}</td>
                      <td className="py-2 pr-3">{formatUsd(row.gainUsd)}</td>
                      <td className="py-2">{row.termLabel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <p className="text-xs text-onSurfaceVariant">
            Uses tax-advantageous lot selection (same as Tax Impact Calculator). Estimates
            only — not tax advice.
          </p>
        </section>
      ) : null}
    </DataPage>
  );
}
