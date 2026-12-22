import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { DataPage } from "../../components/DataPage";
import { formatDate, formatUsd } from "../../lib/format";
import {
  FILING_STATUS_OPTIONS,
  MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD,
  niitThresholdLabel,
} from "../../lib/taxImpactTax";
import {
  formatRatePct,
  hasCustomTaxRates,
  hasMdStateBracketEstimate,
  isTaxProfileComplete,
  normalizeTaxProfile,
  parseOptionalRateInput,
} from "../../lib/taxProfile";
import { usStateName, US_STATES } from "../../lib/usStates";
import { useRelayData } from "../../lib/useRelayData";
import type { TaxProfile } from "../../lib/appData";

function parseUsdInput(raw: string): number {
  const value = raw.replace(/,/g, "").trim();
  if (!value) return 0;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function TaxProfileRoute() {
  const { taxProfile, taxProfileUpdatedAt, saveTaxProfile, syncing, syncError } =
    useRelayData();

  const [filingStatus, setFilingStatus] = useState<TaxProfile["filing_status"]>("single");
  const [incomeStr, setIncomeStr] = useState("");
  const [state, setState] = useState("");
  const [stateRateStr, setStateRateStr] = useState("");
  const [stateRateLabel, setStateRateLabel] = useState("");
  const [localRateStr, setLocalRateStr] = useState("");
  const [localRateLabel, setLocalRateLabel] = useState("");
  const [rateNotes, setRateNotes] = useState("");
  const [applyMdCapGainsSurtax, setApplyMdCapGainsSurtax] = useState(true);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rateWarning, setRateWarning] = useState<string | null>(null);

  useEffect(() => {
    if (!taxProfile) return;
    setFilingStatus(taxProfile.filing_status);
    setIncomeStr(String(taxProfile.taxable_ordinary_income_usd));
    setState(taxProfile.state);
    setStateRateStr(
      taxProfile.state_cap_gains_rate_pct != null
        ? String(taxProfile.state_cap_gains_rate_pct)
        : "",
    );
    setStateRateLabel(taxProfile.state_rate_label ?? "");
    setLocalRateStr(
      taxProfile.local_cap_gains_rate_pct != null
        ? String(taxProfile.local_cap_gains_rate_pct)
        : "",
    );
    setLocalRateLabel(taxProfile.local_rate_label ?? "");
    setRateNotes(taxProfile.rate_notes ?? "");
    setApplyMdCapGainsSurtax(taxProfile.apply_md_cap_gains_surtax);
  }, [taxProfile]);

  const onSave = async () => {
    setError(null);
    setRateWarning(null);
    setSavedMessage(null);
    if (!state.trim()) {
      setError("Select your state of residence.");
      return;
    }

    const stateRate = parseOptionalRateInput(stateRateStr);
    const localRate = parseOptionalRateInput(localRateStr);
    if (stateRateStr.trim() && stateRate == null) {
      setError("State tax rate must be a number between 0 and 100.");
      return;
    }
    if (localRateStr.trim() && localRate == null) {
      setError("Local tax rate must be a number between 0 and 100.");
      return;
    }
    if ((stateRate ?? 0) > 20 || (localRate ?? 0) > 20) {
      setRateWarning(
        "One or more rates exceed 20%. Double-check your figures before relying on estimates.",
      );
    }

    try {
      const profile = normalizeTaxProfile({
        filingStatus,
        taxableOrdinaryIncomeUsd: parseUsdInput(incomeStr),
        state,
        stateCapGainsRatePct: stateRate,
        stateRateLabel: stateRateLabel || null,
        localCapGainsRatePct: localRate,
        localRateLabel: localRateLabel || null,
        rateNotes: rateNotes || null,
        applyMdCapGainsSurtax,
      });
      await saveTaxProfile(profile);
      setSavedMessage("Tax profile saved to your relay.");
    } catch {
      setError("Could not save tax profile.");
    }
  };

  return (
    <DataPage
      eyebrow="Insights"
      title="Tax Profile"
      description="Filing status, income, and residence — plus optional state/local rates you research yourself — synced to your relay on every device."
      actions={
        <Link to="/app/home/insights" className="btn-ghost text-sm">
          ← All tools
        </Link>
      }
    >
      <section className="card p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-onSurface">Filing status</h2>
          <div className="mt-3 flex flex-wrap gap-4">
            {FILING_STATUS_OPTIONS.map((option) => (
              <label key={option.value} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="tax-profile-filing-status"
                  checked={filingStatus === option.value}
                  onChange={() => setFilingStatus(option.value)}
                />
                {option.label}
              </label>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="label">
            Taxable ordinary income before a hypothetical sale (USD)
          </span>
          <input
            className="input"
            inputMode="decimal"
            placeholder="e.g. 120000"
            value={incomeStr}
            onChange={(event) =>
              setIncomeStr(event.target.value.replace(/[^\d.]/g, ""))
            }
          />
        </label>

        <label className="block">
          <span className="label">State of residence</span>
          <select
            className="input"
            value={state}
            onChange={(event) => {
              const next = event.target.value;
              setState(next);
              if (next.trim().toUpperCase() === "MD") {
                setApplyMdCapGainsSurtax(true);
                setStateRateStr("");
                setStateRateLabel("");
              }
            }}
          >
            <option value="">Select a state…</option>
            {US_STATES.map((entry) => (
              <option key={entry.code} value={entry.code}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>

        {state.trim().toUpperCase() === "MD" ? (
          <label className="flex items-start gap-2 rounded-card border border-outline bg-bg/50 px-3 py-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={applyMdCapGainsSurtax}
              onChange={(event) => setApplyMdCapGainsSurtax(event.target.checked)}
            />
            <span className="text-onSurfaceVariant">
              Include Maryland 2% capital gains surtax when federal AGI exceeds{" "}
              {formatUsd(MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD)}
            </span>
          </label>
        ) : null}
      </section>

      <section className="card p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-onSurface">
            {state.trim().toUpperCase() === "MD"
              ? "Maryland local tax"
              : "Optional state & local rates"}
          </h2>
          {state.trim().toUpperCase() === "MD" ? (
            <p className="mt-1 text-sm text-onSurfaceVariant">
              MD state tax is estimated from 2026 brackets. Add your county piggyback rate
              below.
            </p>
          ) : (
            <p className="mt-1 text-sm text-onSurfaceVariant">
              Optional static state rate or local piggyback rate — leave blank if unknown.
            </p>
          )}
        </div>

        {state.trim().toUpperCase() !== "MD" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="label">State effective rate — static approx. (%)</span>
              <input
                className="input"
                inputMode="decimal"
                placeholder="From prior return, e.g. 4.2"
                value={stateRateStr}
                onChange={(event) =>
                  setStateRateStr(event.target.value.replace(/[^\d.%]/g, ""))
                }
              />
            </label>
            <label className="block">
              <span className="label">State rate label (optional)</span>
              <input
                className="input"
                placeholder="e.g. CA effective"
                value={stateRateLabel}
                onChange={(event) => setStateRateLabel(event.target.value)}
              />
            </label>
          </div>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="label">Local tax rate (%)</span>
            <input
              className="input"
              inputMode="decimal"
              placeholder="e.g. 3.2"
              value={localRateStr}
              onChange={(event) =>
                setLocalRateStr(event.target.value.replace(/[^\d.%]/g, ""))
              }
            />
          </label>
          <label className="block">
            <span className="label">Local rate label (optional)</span>
            <input
              className="input"
              placeholder="e.g. State and county"
              value={localRateLabel}
              onChange={(event) => setLocalRateLabel(event.target.value)}
            />
          </label>
        </div>

        <label className="block">
          <span className="label">Notes (optional)</span>
          <textarea
            className="input min-h-[4.5rem] resize-y"
            placeholder="Where these rates came from, tax year, assumptions…"
            value={rateNotes}
            onChange={(event) => setRateNotes(event.target.value)}
          />
        </label>
      </section>

      <section className="card p-5 space-y-4">
        {error ? <p className="text-sm text-error">{error}</p> : null}
        {rateWarning ? <p className="text-sm text-warnDot">{rateWarning}</p> : null}
        {syncError ? <p className="text-sm text-error">{syncError}</p> : null}
        {savedMessage ? <p className="text-sm text-successDot">{savedMessage}</p> : null}

        <button
          type="button"
          className="btn-primary"
          disabled={syncing}
          onClick={() => void onSave()}
        >
          {syncing ? "Saving…" : "Save to relay"}
        </button>

        {isTaxProfileComplete(taxProfile) ? (
          <p className="text-xs text-onSurfaceVariant">
            Current profile:{" "}
            {FILING_STATUS_OPTIONS.find((o) => o.value === taxProfile!.filing_status)?.label}
            {" · "}
            {formatUsd(taxProfile!.taxable_ordinary_income_usd)} income
            {" · "}
            {usStateName(taxProfile!.state)}
            {hasMdStateBracketEstimate(taxProfile)
              ? " · MD state (2026 brackets)"
              : hasCustomTaxRates(taxProfile)
                ? ` · State ${formatRatePct(taxProfile!.state_cap_gains_rate_pct) ?? "—"} · Local ${formatRatePct(taxProfile!.local_cap_gains_rate_pct) ?? "—"}`
                : taxProfile!.local_cap_gains_rate_pct != null
                  ? ` · Local ${formatRatePct(taxProfile!.local_cap_gains_rate_pct) ?? "—"}`
                  : " · No local rate"}
            {taxProfile!.state === "MD" && taxProfile!.apply_md_cap_gains_surtax
              ? " · MD 2% surtax enabled"
              : null}
            {taxProfileUpdatedAt ? ` · Updated ${formatDate(taxProfileUpdatedAt)}` : null}
          </p>
        ) : (
          <p className="text-xs text-onSurfaceVariant">
            Not configured yet. Save a profile to run the Tax Impact Calculator.
          </p>
        )}
      </section>

      <details className="rounded-card border border-outline bg-bg/50 text-sm group">
        <summary className="cursor-pointer list-none px-4 py-3 text-onSurfaceVariant hover:text-onSurface [&::-webkit-details-marker]:hidden">
          <span className="inline-flex items-center gap-2">
            <span
              aria-hidden
              className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-outline text-xs font-semibold text-onSurfaceVariant"
            >
              i
            </span>
            <span className="font-medium">Estimation rules &amp; disclaimers</span>
            <span className="text-xs text-onSurfaceVariant/80 group-open:hidden">— tap to expand</span>
          </span>
        </summary>
        <div className="space-y-3 border-t border-outline px-4 py-3 text-onSurfaceVariant">
          <p>
            <span className="font-medium text-onSurface">Estimates only.</span> All calculator
            figures are simplified — not a full return. Consult a tax professional before
            making financial decisions.
          </p>
          <p>
            <span className="font-medium text-onSurface">Ordinary income</span> — Profile
            income is treated as taxable ordinary income before the hypothetical sale. It
            drives federal brackets and short-term capital gains tax.
          </p>
          <p>
            <span className="font-medium text-onSurface">NIIT (3.8%)</span> — Applies when MAGI
            exceeds {niitThresholdLabel(filingStatus)} for your filing status. We approximate
            MAGI as profile income plus scenario net capital gain. NIIT is 3.8% of the lesser
            of net capital gain or MAGI over the threshold.
          </p>
          {state.trim().toUpperCase() === "MD" ? (
            <p>
              <span className="font-medium text-onSurface">Maryland state tax</span> — 2026
              brackets stacked on profile income; effective rate is computed per scenario. The
              optional 2% surtax applies when estimated federal AGI exceeds{" "}
              {formatUsd(MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD)}. Exemptions not modeled.
            </p>
          ) : (
            <p>
              <span className="font-medium text-onSurface">State tax</span> — Bracket data
              exists for Maryland only. Other states can use an optional static effective rate
              from a prior return, or leave blank for federal-only state estimates.
            </p>
          )}
          <p>
            <span className="font-medium text-onSurface">Local tax</span> — Flat piggyback
            percentage on net capital gain when you enter a rate.
          </p>
        </div>
      </details>
    </DataPage>
  );
}
