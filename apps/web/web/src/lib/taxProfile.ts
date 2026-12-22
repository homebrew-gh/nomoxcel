import { api } from "./api";
import { D_TAG_TAX_PROFILE, type TaxProfile } from "./appData";

const PAYLOAD_VERSION = 3;
const CURRENT_TAX_RULES_YEAR = 2026;
const MAX_RATE_PCT = 100;

type TaxProfilePayload = {
  v: number;
  updated_at: string;
  filing_status: TaxProfile["filing_status"];
  taxable_ordinary_income_usd: number;
  state: string;
  tax_rules_year: number;
  state_cap_gains_rate_pct: number | null;
  state_rate_label: string | null;
  local_cap_gains_rate_pct: number | null;
  local_rate_label: string | null;
  rate_notes: string | null;
  apply_md_cap_gains_surtax: boolean;
};

function nowIso(): string {
  return new Date().toISOString();
}

export function parseOptionalRateInput(raw: string): number | null {
  const value = raw.replace(/%/g, "").replace(/,/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(MAX_RATE_PCT, Math.max(0, parsed));
}

export function formatRatePct(rate: number | null | undefined): string | null {
  if (rate == null || !Number.isFinite(rate)) return null;
  const rounded = Math.round(rate * 1000) / 1000;
  return `${rounded}%`;
}

export function hasCustomTaxRates(profile: TaxProfile | null): boolean {
  if (!profile) return false;
  const hasStateRate =
    profile.state !== "MD" && profile.state_cap_gains_rate_pct != null;
  return hasStateRate || profile.local_cap_gains_rate_pct != null;
}

export function hasMdStateBracketEstimate(profile: TaxProfile | null): boolean {
  return profile?.state === "MD";
}

export function isTaxProfileComplete(profile: TaxProfile | null): boolean {
  if (!profile) return false;
  return (
    profile.filing_status != null &&
    profile.state.trim().length === 2 &&
    Number.isFinite(profile.taxable_ordinary_income_usd) &&
    profile.taxable_ordinary_income_usd >= 0
  );
}

export function normalizeTaxProfile(input: {
  filingStatus: TaxProfile["filing_status"];
  taxableOrdinaryIncomeUsd: number;
  state: string;
  stateCapGainsRatePct: number | null;
  stateRateLabel: string | null;
  localCapGainsRatePct: number | null;
  localRateLabel: string | null;
  rateNotes: string | null;
  applyMdCapGainsSurtax: boolean;
}): TaxProfile {
  const state = input.state.trim().toUpperCase();
  return {
    filing_status: input.filingStatus,
    taxable_ordinary_income_usd: Math.max(0, input.taxableOrdinaryIncomeUsd),
    state,
    tax_rules_year: CURRENT_TAX_RULES_YEAR,
    state_cap_gains_rate_pct: state === "MD" ? null : input.stateCapGainsRatePct,
    state_rate_label: state === "MD" ? null : input.stateRateLabel?.trim() || null,
    local_cap_gains_rate_pct: input.localCapGainsRatePct,
    local_rate_label: input.localRateLabel?.trim() || null,
    rate_notes: input.rateNotes?.trim() || null,
    apply_md_cap_gains_surtax:
      state === "MD" ? input.applyMdCapGainsSurtax : false,
  };
}

export async function publishTaxProfile(profile: TaxProfile): Promise<void> {
  const payload: TaxProfilePayload = {
    v: PAYLOAD_VERSION,
    updated_at: nowIso(),
    filing_status: profile.filing_status,
    taxable_ordinary_income_usd: profile.taxable_ordinary_income_usd,
    state: profile.state,
    tax_rules_year: profile.tax_rules_year,
    state_cap_gains_rate_pct: profile.state_cap_gains_rate_pct,
    state_rate_label: profile.state_rate_label,
    local_cap_gains_rate_pct: profile.local_cap_gains_rate_pct,
    local_rate_label: profile.local_rate_label,
    rate_notes: profile.rate_notes,
    apply_md_cap_gains_surtax: profile.apply_md_cap_gains_surtax,
  };
  await api.publishAppData({
    d_tag: D_TAG_TAX_PROFILE,
    plaintext: JSON.stringify(payload),
  });
}
