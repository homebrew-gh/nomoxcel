import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { DataPage, MetricCard } from "../../components/DataPage";
import { fundDisplayName } from "../../lib/appData";
import { purchasesByGroupId } from "../../lib/costBasis";
import { formatUsd } from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import {
  runLtcgLadder,
  parseTaxDateToInstant,
  type LtcgLadderResult,
} from "../../lib/ltcgLadder";
import {
  hasCustomTaxRates,
  hasMdStateBracketEstimate,
  isTaxProfileComplete,
  formatRatePct,
} from "../../lib/taxProfile";
import { unspentUtxos } from "../../lib/taxImpactCalculator";
import { usStateName } from "../../lib/usStates";
import { useHouseholdData } from "../../lib/householdData";

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function LtcgLadderRoute() {
  const { funds, utxos, purchases, purchaseGroups, spends, taxProfile, loading } =
    useHouseholdData();
  const { usd: spotUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();

  const [asOfStr, setAsOfStr] = useState(todayIsoDate);
  const [fundId, setFundId] = useState<string | null>(null);
  const [result, setResult] = useState<LtcgLadderResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const profileReady = isTaxProfileComplete(taxProfile);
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

  const onCalculate = () => {
    setFormError(null);
    const asOf = parseTaxDateToInstant(asOfStr);
    if (!asOf) {
      setFormError("Enter a valid as-of date.");
      return;
    }

    const scopeLabel =
      fundId != null ? fundDisplayName(fundId, funds) : "All unspent UTXOs";

    const next = runLtcgLadder({
      utxos,
      spends,
      fundId,
      scopeLabel,
      asOf,
      asOfLabel: asOfStr,
      purchasesByGroup,
      taxProfile: profileReady ? taxProfile : null,
      pricePerBtcUsd: spotUsd,
    });

    if (!next) {
      setFormError("No unspent UTXOs in the selected scope.");
      return;
    }
    setResult(next);
  };

  return (
    <DataPage
      eyebrow="Insights"
      title="Long-Term Qualification Ladder"
      description="See when your tax lots cross the one-year LTCG threshold and how your stack splits between short- and long-term holdings."
      actions={
        <Link to="/app/home/insights" className="btn-ghost text-sm">
          ← All tools
        </Link>
      }
    >
      {!profileReady ? (
        <div className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm">
          <p className="text-onSurface">
            Optional: set up your{" "}
            <Link to="/app/home/insights/tax-profile" className="text-primary hover:underline">
              Tax Profile
            </Link>{" "}
            to estimate tax savings from waiting for LTCG qualification.
          </p>
        </div>
      ) : (
        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm text-onSurfaceVariant">
          Tax comparison uses {usStateName(taxProfile!.state)} ·{" "}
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
            <span className="label">As-of date</span>
            <input
              className="input"
              type="date"
              value={asOfStr}
              onChange={(event) => setAsOfStr(event.target.value)}
            />
          </label>
          <label className="block">
            <span className="label">Scope</span>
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
        </div>

        {formError ? <p className="text-sm text-error">{formError}</p> : null}

        <button
          type="button"
          className="btn btn-primary"
          disabled={loading}
          onClick={onCalculate}
        >
          Build ladder
        </button>
      </section>

      {result ? <LtcgLadderResults result={result} formatAmount={formatAmount} /> : null}
    </DataPage>
  );
}

function LtcgLadderResults({
  result,
  formatAmount,
}: {
  result: LtcgLadderResult;
  formatAmount: (sats: number) => string;
}) {
  const maxBucketSats = Math.max(
    ...result.monthlyBuckets.map((bucket) => bucket.qualifyingSats),
    1,
  );

  return (
    <section className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="Long-term now"
          value={formatAmount(result.longTermSats)}
          detail={`${result.longTermPct.toFixed(1)}% of scope`}
          tone="success"
        />
        <MetricCard
          label="Short-term now"
          value={formatAmount(result.shortTermSats)}
          detail={`${result.shortTermPct.toFixed(1)}% of scope`}
          tone="warn"
        />
        <MetricCard
          label="Unknown hold period"
          value={formatAmount(result.unknownTermSats)}
          detail="Missing acquisition dates"
        />
        <MetricCard
          label="Next qualification"
          value={
            result.nextQualification
              ? formatAmount(result.nextQualification.sats)
              : "—"
          }
          detail={result.nextQualification?.dateLabel ?? "All dated lots are LTCG"}
        />
      </div>

      {result.potentialTaxSavingsUsd != null ? (
        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm space-y-1">
          <p className="font-medium text-onSurface">Tax timing comparison (same sats amount)</p>
          <p className="text-onSurfaceVariant">
            Selling from short-term lots today:{" "}
            <span className="font-mono text-onSurface">
              {formatUsd(result.shortTermTaxTodayUsd ?? 0)}
            </span>
            {" · "}
            Selling from long-term lots:{" "}
            <span className="font-mono text-onSurface">
              {formatUsd(result.sameSatsLongTermTaxUsd ?? 0)}
            </span>
          </p>
          <p className="text-successDot">
            Potential savings by waiting for LTCG qualification: up to{" "}
            {formatUsd(result.potentialTaxSavingsUsd)}
          </p>
        </div>
      ) : null}

      {result.containsFallbackEstimates ? (
        <p className="text-xs text-warnDot">
          Some lots use estimated cost basis — assign purchases to UTXOs for better accuracy.
        </p>
      ) : null}

      {result.monthlyBuckets.length > 0 ? (
        <div className="rounded-card border border-outline bg-bg/50 p-4 space-y-3">
          <h2 className="text-base font-semibold text-onSurface">
            Sats qualifying for LTCG by month
          </h2>
          <div className="space-y-3">
            {result.monthlyBuckets.map((bucket) => (
              <div key={bucket.monthKey}>
                <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
                  <span className="text-onSurface">{bucket.monthLabel}</span>
                  <span className="font-mono text-xs text-onSurfaceVariant">
                    {formatAmount(bucket.qualifyingSats)} · cumulative{" "}
                    {formatAmount(bucket.cumulativeFromTodaySats)}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-pill bg-outline/40">
                  <div
                    className="h-full rounded-pill bg-primary"
                    style={{
                      width: `${(bucket.qualifyingSats / maxBucketSats) * 100}%`,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-card border border-outline">
        <table className="w-full min-w-[40rem] text-left text-xs font-mono">
          <thead className="bg-surfaceVariant text-onSurfaceVariant">
            <tr>
              <th className="px-3 py-2 font-sans font-medium">Acquired</th>
              <th className="px-3 py-2 font-sans font-medium">Qualifies</th>
              <th className="px-3 py-2">Sats</th>
              <th className="px-3 py-2">Days left</th>
              <th className="px-3 py-2 font-sans font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline bg-surface text-onSurface">
            {result.lots.slice(0, 100).map((lot, index) => (
              <tr key={`${lot.utxoId}-${lot.purchaseId ?? "x"}-${index}`}>
                <td className="px-3 py-2">{lot.acquiredLabel}</td>
                <td className="px-3 py-2">{lot.qualifiesLabel}</td>
                <td className="px-3 py-2">{formatAmount(lot.sats)}</td>
                <td className="px-3 py-2">
                  {lot.daysUntilLongTerm == null
                    ? "—"
                    : lot.daysUntilLongTerm === 0
                      ? "0"
                      : lot.daysUntilLongTerm}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={clsx(
                      "rounded-pill px-2 py-0.5 text-[10px] font-sans uppercase",
                      lot.isLongTermNow
                        ? "bg-successDot/10 text-successDot"
                        : lot.acquiredAt
                          ? "bg-warnDot/10 text-warnDot"
                          : "bg-outline/40 text-onSurfaceVariant",
                    )}
                  >
                    {lot.isLongTermNow ? "LTCG" : lot.acquiredAt ? "STCG" : "Unknown"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {result.lots.length > 100 ? (
          <p className="px-3 py-2 text-xs text-onSurfaceVariant">
            Showing first 100 of {result.lots.length} lot slices.
          </p>
        ) : null}
      </div>
    </section>
  );
}
