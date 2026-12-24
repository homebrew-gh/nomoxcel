import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { DataPage } from "../../components/DataPage";
import { fundDisplayName } from "../../lib/appData";
import { purchasesByGroupId } from "../../lib/costBasis";
import {
  formatUsd,
  formatUsdPerBtc,
  formatUtxoPrimaryLabel,
} from "../../lib/format";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import { isTaxProfileComplete, hasCustomTaxRates, hasMdStateBracketEstimate, formatRatePct } from "../../lib/taxProfile";
import {
  runTaxImpactCalculator,
  unspentUtxos,
  unspentUtxosInFund,
  type TaxImpactCalculatorResult,
} from "../../lib/taxImpactCalculator";
import {
  MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD,
  niitThresholdLabel,
} from "../../lib/taxImpactTax";
import { parseTaxDateToInstant } from "../../lib/taxLotMath";
import { usStateName } from "../../lib/usStates";
import { useHouseholdData } from "../../lib/householdData";

type SourceMode = "fund" | "custom";

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function parseUsdInput(raw: string): number | null {
  const value = raw.replace(/,/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseSatsInput(raw: string): number | null {
  const value = raw.replace(/\D/g, "");
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function effectiveRate(tax: number, base: number): string {
  if (base <= 0 || tax <= 0) return "0%";
  return `${Math.round((tax / base) * 100)}%`;
}

export function TaxImpactCalculatorRoute() {
  const { funds, utxos, purchases, purchaseGroups, spends, taxProfile, loading } =
    useHouseholdData();
  const { usd: spotUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();

  const [saleDateStr, setSaleDateStr] = useState(todayIsoDate);
  const [sourceMode, setSourceMode] = useState<SourceMode>("fund");
  const [selectedFundId, setSelectedFundId] = useState<string | null>(null);
  const [selectedUtxoIds, setSelectedUtxoIds] = useState<Set<string>>(new Set());
  const [amountSatsStr, setAmountSatsStr] = useState("");
  const [priceUsdStr, setPriceUsdStr] = useState("");
  const [result, setResult] = useState<TaxImpactCalculatorResult | null>(null);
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

  const heldUtxos = useMemo(
    () => unspentUtxos(utxos, spends),
    [utxos, spends],
  );

  const fundsWithUtxos = useMemo(() => {
    const fundIds = new Set(
      heldUtxos
        .map((utxo) => utxo.fund_id?.trim())
        .filter((id): id is string => !!id),
    );
    return funds.filter((fund) => fundIds.has(fund.id));
  }, [funds, heldUtxos]);

  const utxosByFund = useMemo(() => {
    const groups = new Map<string, typeof heldUtxos>();
    for (const utxo of heldUtxos) {
      const key = utxo.fund_id?.trim() || "";
      const list = groups.get(key) ?? [];
      list.push(utxo);
      groups.set(key, list);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => formatUtxoPrimaryLabel(a).localeCompare(formatUtxoPrimaryLabel(b)));
    }
    return groups;
  }, [heldUtxos]);

  const activeFundId = selectedFundId ?? fundsWithUtxos[0]?.id ?? null;

  const poolUtxos = useMemo(() => {
    if (sourceMode === "fund") {
      if (!activeFundId) return [];
      return unspentUtxosInFund(activeFundId, utxos, spends);
    }
    return heldUtxos.filter((utxo) => selectedUtxoIds.has(utxo.id));
  }, [activeFundId, heldUtxos, selectedUtxoIds, sourceMode, spends, utxos]);

  const maxPoolSats = useMemo(
    () => poolUtxos.reduce((sum, utxo) => sum + utxo.amount_sats, 0),
    [poolUtxos],
  );

  const onCalculate = () => {
    setFormError(null);
    if (!taxProfile || !profileReady) {
      setFormError("Set up your Tax Profile before calculating.");
      return;
    }

    const requestedSats = parseSatsInput(amountSatsStr);
    const price = parseUsdInput(priceUsdStr);
    const saleDate = parseTaxDateToInstant(saleDateStr);

    if (!requestedSats || requestedSats <= 0) {
      setFormError("Enter a positive amount in sats.");
      return;
    }
    if (!price || price <= 0) {
      setFormError("Enter a positive BTC price in USD.");
      return;
    }
    if (!saleDate) {
      setFormError("Enter a valid sale date (YYYY-MM-DD).");
      return;
    }
    if (sourceMode === "fund" && !activeFundId) {
      setFormError("Choose a fund with unspent UTXOs.");
      return;
    }
    if (sourceMode === "custom" && selectedUtxoIds.size === 0) {
      setFormError("Select at least one UTXO for the custom pool.");
      return;
    }

    const sourceLabel =
      sourceMode === "fund"
        ? fundDisplayName(activeFundId, funds)
        : `${selectedUtxoIds.size} UTXO(s) across ${new Set(poolUtxos.map((u) => u.fund_id?.trim() || "")).size} fund(s)`;

    const next = runTaxImpactCalculator({
      poolUtxos,
      requestedSats,
      pricePerBtcUsd: price,
      saleDate,
      saleDateLabel: saleDateStr,
      purchasesByGroup,
      taxProfile,
      sourceLabel,
    });

    if (!next) {
      setFormError("Could not run the calculator with the current inputs.");
      return;
    }
    setResult(next);
  };

  const toggleUtxo = (utxoId: string, selected: boolean) => {
    setSelectedUtxoIds((current) => {
      const next = new Set(current);
      if (selected) next.add(utxoId);
      else next.delete(utxoId);
      return next;
    });
  };

  const selectFundUtxos = (fundId: string) => {
    const ids = utxosByFund.get(fundId) ?? [];
    setSelectedUtxoIds((current) => {
      const next = new Set(current);
      for (const utxo of ids) next.add(utxo.id);
      return next;
    });
  };

  const clearFundUtxos = (fundId: string) => {
    const ids = new Set((utxosByFund.get(fundId) ?? []).map((utxo) => utxo.id));
    setSelectedUtxoIds((current) => {
      const next = new Set(current);
      for (const id of ids) next.delete(id);
      return next;
    });
  };

  return (
    <DataPage
      eyebrow="Insights"
      title="Tax Impact Calculator"
      description="Estimate capital gains tax when spending sats from your UTXOs, using tax-advantageous lot selection."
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
            first — filing status, income, and state are kept on your server for use on any device.
          </p>
        </div>
      ) : (
        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm text-onSurfaceVariant">
          Using Tax Profile:{" "}
          {taxProfile!.filing_status === "married_joint"
            ? "Married filing jointly"
            : "Single"}
          {" · "}
          {usStateName(taxProfile!.state)}
          {hasMdStateBracketEstimate(taxProfile) ? (
            " · MD state (2026 brackets)"
          ) : hasCustomTaxRates(taxProfile) ? (
            <>
              {" · "}
              State {formatRatePct(taxProfile!.state_cap_gains_rate_pct) ?? "—"}
              {" · "}
              Local {formatRatePct(taxProfile!.local_cap_gains_rate_pct) ?? "—"}
            </>
          ) : taxProfile!.state === "MD" ? (
            " · MD bracket estimate (no custom state rate)"
          ) : taxProfile!.local_cap_gains_rate_pct != null ? (
            <> · Local {formatRatePct(taxProfile!.local_cap_gains_rate_pct) ?? "—"}</>
          ) : (
            " · Federal only (no local rate)"
          )}
          {" · "}
          <Link to="/app/home/insights/tax-profile" className="text-primary hover:underline">
            Edit profile
          </Link>
        </div>
      )}

      <section className="card p-5 space-y-4">
        <label className="block">
          <span className="label">Sale / disposal date</span>
          <input
            className="input"
            type="date"
            value={saleDateStr}
            onChange={(event) => setSaleDateStr(event.target.value)}
          />
        </label>
      </section>

      <section className="card p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-onSurface">Funding source</h2>
          <p className="mt-1 text-sm text-onSurfaceVariant">
            Pick a whole fund or build a custom pool from individual UTXOs — including
            UTXOs in other funds — to compare tax outcomes.
          </p>
        </div>

        <div className="inline-flex rounded-pill border border-outline bg-bg p-0.5">
          <button
            type="button"
            className={clsx(
              "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
              sourceMode === "fund"
                ? "bg-primary text-onPrimary"
                : "text-onSurfaceVariant hover:text-onSurface",
            )}
            onClick={() => setSourceMode("fund")}
          >
            Whole fund
          </button>
          <button
            type="button"
            className={clsx(
              "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
              sourceMode === "custom"
                ? "bg-primary text-onPrimary"
                : "text-onSurfaceVariant hover:text-onSurface",
            )}
            onClick={() => setSourceMode("custom")}
          >
            Pick UTXOs
          </button>
        </div>

        {sourceMode === "fund" ? (
          fundsWithUtxos.length === 0 ? (
            <p className="text-sm text-error">
              No funds with unspent UTXOs. Assign UTXOs to a fund first.
            </p>
          ) : (
            <div className="space-y-2">
              {fundsWithUtxos.map((fund) => {
                const fundUtxos = unspentUtxosInFund(fund.id, utxos, spends);
                const fundSats = fundUtxos.reduce((sum, utxo) => sum + utxo.amount_sats, 0);
                return (
                  <label
                    key={fund.id}
                    className="flex items-center gap-3 rounded-card border border-outline px-3 py-2 text-sm"
                  >
                    <input
                      type="radio"
                      name="fund-source"
                      checked={activeFundId === fund.id}
                      onChange={() => setSelectedFundId(fund.id)}
                    />
                    <span className="flex-1 text-onSurface">{fund.name}</span>
                    <span className="text-onSurfaceVariant">{formatAmount(fundSats)}</span>
                  </label>
                );
              })}
            </div>
          )
        ) : (
          <div className="space-y-4">
            {Array.from(utxosByFund.entries()).map(([fundId, fundUtxos]) => (
              <div key={fundId || "unassigned"} className="rounded-card border border-outline">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline px-3 py-2">
                  <span className="text-sm font-medium text-onSurface">
                    {fundId ? fundDisplayName(fundId, funds) : "Unassigned fund"}
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="text-xs text-primary hover:underline"
                      onClick={() => selectFundUtxos(fundId)}
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="text-xs text-onSurfaceVariant hover:underline"
                      onClick={() => clearFundUtxos(fundId)}
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="divide-y divide-outline">
                  {fundUtxos.map((utxo) => (
                    <label
                      key={utxo.id}
                      className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-surfaceVariant/40"
                    >
                      <input
                        type="checkbox"
                        checked={selectedUtxoIds.has(utxo.id)}
                        onChange={(event) => toggleUtxo(utxo.id, event.target.checked)}
                      />
                      <span className="flex-1 text-onSurface">
                        {formatUtxoPrimaryLabel(utxo)}
                      </span>
                      <span className="text-onSurfaceVariant">{formatAmount(utxo.amount_sats)}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
            {heldUtxos.length === 0 ? (
              <p className="text-sm text-onSurfaceVariant">No unspent UTXOs available.</p>
            ) : null}
            <p className="text-xs text-onSurfaceVariant">
              {selectedUtxoIds.size} UTXO(s) selected · {formatAmount(maxPoolSats)} in pool
            </p>
          </div>
        )}
      </section>

      <section className="card p-5 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="label mb-0">Amount to spend (sats)</span>
              <button
                type="button"
                className="text-xs text-primary hover:underline disabled:opacity-50"
                disabled={maxPoolSats <= 0}
                onClick={() => setAmountSatsStr(String(maxPoolSats))}
              >
                All ({formatAmount(maxPoolSats)})
              </button>
            </div>
            <input
              className="input"
              inputMode="numeric"
              placeholder="e.g. 1000000"
              value={amountSatsStr}
              onChange={(event) =>
                setAmountSatsStr(event.target.value.replace(/\D/g, ""))
              }
            />
          </label>
          <label className="block">
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="label mb-0">Hypothetical BTC price (USD)</span>
              {spotUsd != null ? (
                <button
                  type="button"
                  className="text-xs text-primary hover:underline"
                  onClick={() => setPriceUsdStr(spotUsd.toFixed(2))}
                >
                  Use spot ({formatUsdPerBtc(spotUsd)})
                </button>
              ) : null}
            </div>
            <input
              className="input"
              inputMode="decimal"
              placeholder="e.g. 100000"
              value={priceUsdStr}
              onChange={(event) =>
                setPriceUsdStr(event.target.value.replace(/[^\d.]/g, ""))
              }
            />
          </label>
        </div>

        {formError ? <p className="text-sm text-error">{formError}</p> : null}

        <button
          type="button"
          className="btn-primary w-full sm:w-auto"
          disabled={loading || !profileReady}
          onClick={onCalculate}
        >
          Calculate
        </button>
      </section>

      {result ? <TaxImpactResults result={result} /> : null}
    </DataPage>
  );
}

function TaxImpactResults({ result: r }: { result: TaxImpactCalculatorResult }) {
  const { formatAmount } = useBtcUnit();
  const netAfterTax = r.totalProceedsUsd - Math.abs(r.taxEstimate.totalTax);
  const te = r.taxEstimate;
  const magiOverNiit = Math.max(0, te.estimatedMagi - te.niitThreshold);
  const showMdSurtaxRow = r.stateLabel === "MD" && r.applyMdCapGainsSurtax;

  return (
    <section className="space-y-4">
      <p className="text-xs text-onSurfaceVariant">
        <span className="font-medium text-onSurface">Estimates only.</span> Federal uses 2026
        brackets. NIIT and Maryland surtax use simplified MAGI/AGI proxies — not a full Form
        8960 or Maryland return. Consult a tax professional.
      </p>

      <div className="card p-5 space-y-4 border-primary/30">
        <div>
          <p className="text-sm text-primary font-medium">Funding source: {r.sourceLabel}</p>
          <p className="mt-1 text-xs text-onSurfaceVariant">
            Filing: {r.filingStatusLabel} · Sale date: {r.saleDate}
          </p>
        </div>

        {r.totalSelectedSats < r.requestedSats ? (
          <p className="text-sm text-error">
            Insufficient UTXOs in the selected pool. Only {formatAmount(r.totalSelectedSats)}{" "}
            available ({formatAmount(r.requestedSats)} requested).
          </p>
        ) : null}

        {r.containsFallbackEstimates ? (
          <p className="text-sm text-warnDot">
            Some selected sats use fallback UTXO-level basis/date because linked purchase
            lots were unavailable.
          </p>
        ) : null}

        <div>
          <h3 className="text-sm font-semibold text-primary">Total sale (gross proceeds)</h3>
          <p className="mt-1 text-2xl font-semibold text-onSurface font-mono">
            {formatUsd(r.totalProceedsUsd)}
          </p>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-primary">Tax breakdown</h3>
          <ul className="mt-2 space-y-1 text-sm font-mono text-onSurface">
            <li>
              Federal (LTCG) ({effectiveRate(r.taxEstimate.federalLtcgTax, r.taxableLongTermUsd)}):{" "}
              {formatUsd(r.taxEstimate.federalLtcgTax)}
            </li>
            <li>
              Federal (STCG) ({effectiveRate(te.federalStcgTax, r.taxableShortTermUsd)}):{" "}
              {formatUsd(te.federalStcgTax)}
            </li>
            <li>
              Federal (NIIT) (3.8%): {formatUsd(te.niit)}
              {te.niit <= 0 && magiOverNiit <= 0 ? (
                <span className="text-onSurfaceVariant">
                  {" "}
                  — MAGI below {formatUsd(te.niitThreshold)} threshold
                </span>
              ) : null}
            </li>
            {showMdSurtaxRow ? (
              <li>
                MD cap gains surtax (2%): {formatUsd(te.mdCapGainsSurtax)}
                {!te.mdCapGainsSurtaxApplied ? (
                  <span className="text-onSurfaceVariant">
                    {" "}
                    — federal AGI below {formatUsd(MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD)}
                  </span>
                ) : null}
              </li>
            ) : null}
            {te.stateTax > 0 || te.stateTaxMethod === "md_brackets" ? (
              <li>
                {te.stateRateLabel}
                {te.stateTaxMethod === "static_approx" && te.stateRatePct != null ? (
                  <> (static approx. {te.stateRatePct}% from profile)</>
                ) : te.stateTaxMethod === "md_brackets" && te.stateEffectiveRatePct != null ? (
                  <> (~{te.stateEffectiveRatePct.toFixed(2)}% effective on this gain)</>
                ) : null}
                : {formatUsd(te.stateTax)}
              </li>
            ) : null}
            {te.localRatePct != null ? (
              <li>
                {te.localRateLabel?.trim() || "Local"} (your rate {te.localRatePct}%):{" "}
                {formatUsd(te.localTax)}
              </li>
            ) : null}
          </ul>
          <p className="mt-3 font-mono text-sm font-semibold text-onSurface">
            Total estimated tax: {formatUsd(Math.abs(te.totalTax))}
          </p>
        </div>

        <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm text-onSurfaceVariant space-y-2">
          <h3 className="text-sm font-semibold text-onSurface">Estimation assumptions</h3>
          <p>
            Estimated federal AGI: {formatUsd(te.estimatedFederalAgi)} (profile income + net
            capital gain)
          </p>
          <p>
            Estimated MAGI: {formatUsd(te.estimatedMagi)} · NIIT threshold:{" "}
            {formatUsd(te.niitThreshold)} ({niitThresholdLabel(r.filingStatus)})
          </p>
          {magiOverNiit > 0 ? (
            <p>
              MAGI over threshold: {formatUsd(magiOverNiit)} · NIIT base:{" "}
              {formatUsd(te.niitTaxableBase)} (lesser of net gain and MAGI over threshold)
            </p>
          ) : null}
          {showMdSurtaxRow ? (
            <p>
              MD surtax applies when federal AGI exceeds{" "}
              {formatUsd(MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD)}. Exemptions not modeled.
            </p>
          ) : null}
          {te.stateTaxMethod === "md_brackets" ? (
            <p>
              MD state tax estimated from 2026 brackets on profile income + net capital gain
              (incremental tax, not flat 5.75% on the whole gain).
            </p>
          ) : te.stateTaxMethod === "static_approx" && te.stateRatePct != null ? (
            <p>
              State tax uses your profile&apos;s static {te.stateRatePct}% effective rate — it
              does not adjust for this scenario&apos;s gain size. Bracket-based estimate not
              available for {r.stateLabel}.
            </p>
          ) : te.localRatePct != null ? (
            <p>Local line uses your flat {te.localRatePct}% rate on net capital gain.</p>
          ) : (
            <p>No state or local rate configured for this profile.</p>
          )}
          {te.localRatePct != null && te.stateTaxMethod !== "none" ? (
            <p>
              Local ({te.localRateLabel?.trim() || "county/city"}): flat {te.localRatePct}%
              on net capital gain.
            </p>
          ) : null}
        </div>

        <div>
          <h3 className="text-sm font-semibold text-primary">Net after taxes (spendable)</h3>
          <p className="mt-1 text-2xl font-semibold text-onSurface font-mono">
            {formatUsd(netAfterTax)}
          </p>
          <p className="mt-1 text-xs text-onSurfaceVariant">
            Total sale minus all taxes above — amount you can spend after setting aside tax.
          </p>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-primary">
            Selected UTXOs (tax-advantageous order)
          </h3>
          <ul className="mt-3 space-y-3">
            {r.selectedUtxos.map((row) => (
              <li key={row.utxo.id} className="rounded-card border border-outline bg-bg px-3 py-2">
                <p className="font-mono text-sm text-onSurface">
                  {formatUtxoPrimaryLabel(row.utxo)} · {formatAmount(row.usedSats)} ·{" "}
                  {row.termLabel}
                </p>
                <p className="mt-1 font-mono text-xs text-onSurfaceVariant">
                  Basis: {formatUsdPerBtc(row.costBasisPerBtcUsd)} ·{" "}
                  {row.gainUsd >= 0 ? "+" : "−"}
                  {formatUsd(Math.abs(row.gainUsd))}
                </p>
                {row.slices.length > 1 ? (
                  <p className="mt-1 font-mono text-xs text-onSurfaceVariant">
                    Lots: {row.slices.length} · LTCG{" "}
                    {formatAmount(
                      row.slices
                        .filter((slice) => slice.term === "long_term")
                        .reduce((sum, slice) => sum + slice.satsDisposed, 0),
                    )}{" "}
                    · STCG{" "}
                    {formatAmount(
                      row.slices
                        .filter((slice) => slice.term === "short_term")
                        .reduce((sum, slice) => sum + slice.satsDisposed, 0),
                    )}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>

        <div className="font-mono text-xs text-onSurfaceVariant space-y-1">
          <p>Raw LTCG: {formatUsd(r.longTermGainUsd)}</p>
          <p>Raw STCG: {formatUsd(r.shortTermGainUsd)}</p>
          <p>Taxable net capital gain after ST/LT netting: {formatUsd(r.netCapitalGainUsd)}</p>
        </div>
      </div>
    </section>
  );
}
