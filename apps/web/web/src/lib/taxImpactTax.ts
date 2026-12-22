import type { TaxProfile } from "./appData";
import type { NetCapitalGains } from "./taxLotMath";
import { usStateName } from "./usStates";

export type FilingStatus = TaxProfile["filing_status"];

/** Maryland net capital gains surtax (TY beginning after 2024-12-31). */
export const MD_CAP_GAINS_SURTAX_RATE = 0.02;
export const MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD = 350_000;

type TaxBracket = [ceiling: number, rate: number];

type FederalTaxConfig = {
  ordinaryBrackets: TaxBracket[];
  ltcg0Ceiling: number;
  ltcg15Ceiling: number;
  niitThreshold: number;
};

const SINGLE_ORDINARY_BRACKETS: TaxBracket[] = [
  [12_400, 0.1],
  [50_400, 0.12],
  [105_700, 0.22],
  [201_775, 0.24],
  [256_225, 0.32],
  [640_600, 0.35],
  [1e12, 0.37],
];

const MARRIED_JOINT_ORDINARY_BRACKETS: TaxBracket[] = SINGLE_ORDINARY_BRACKETS.map(
  ([ceiling, rate]) => (ceiling >= 1e12 ? [ceiling, rate] : [ceiling * 2, rate]),
);

const NIIT_RATE = 0.038;

const FEDERAL_TAX_CONFIGS: Record<FilingStatus, FederalTaxConfig> = {
  single: {
    ordinaryBrackets: SINGLE_ORDINARY_BRACKETS,
    ltcg0Ceiling: 49_450,
    ltcg15Ceiling: 545_500,
    niitThreshold: 200_000,
  },
  married_joint: {
    ordinaryBrackets: MARRIED_JOINT_ORDINARY_BRACKETS,
    ltcg0Ceiling: 98_900,
    ltcg15Ceiling: 613_700,
    niitThreshold: 250_000,
  },
};

export const FILING_STATUS_OPTIONS: { value: FilingStatus; label: string }[] = [
  { value: "single", label: "Single" },
  { value: "married_joint", label: "Married filing jointly" },
];

export function taxOrdinary(income: number, brackets: TaxBracket[]): number {
  let tax = 0;
  let prev = 0;
  for (const [ceiling, rate] of brackets) {
    if (income <= prev) break;
    tax += (Math.min(income, ceiling) - prev) * rate;
    prev = ceiling;
  }
  return tax;
}

function taxLtcgPortion(
  incomePlusStcg: number,
  ltcg: number,
  taxConfig: FederalTaxConfig,
): number {
  if (ltcg <= 0) return 0;
  const in0 = Math.max(0, Math.min(ltcg, taxConfig.ltcg0Ceiling - incomePlusStcg));
  const in15 = Math.max(
    0,
    Math.min(ltcg - in0, taxConfig.ltcg15Ceiling - incomePlusStcg - in0),
  );
  const in20 = Math.max(0, ltcg - in0 - in15);
  return in0 * 0 + in15 * 0.15 + in20 * 0.2;
}

function flatTaxOnGain(netCapitalGainUsd: number, ratePct: number | null): number {
  if (ratePct == null || netCapitalGainUsd <= 0) return 0;
  return netCapitalGainUsd * (ratePct / 100);
}

/** 2026 MD state brackets — capital gains taxed as ordinary income. */
const MD_SINGLE_BRACKETS: TaxBracket[] = [
  [1_000, 0.02],
  [2_000, 0.03],
  [3_000, 0.04],
  [100_000, 0.0475],
  [125_000, 0.05],
  [150_000, 0.0525],
  [250_000, 0.055],
  [500_000, 0.0575],
  [1_000_000, 0.0625],
  [1e12, 0.065],
];

const MD_MARRIED_JOINT_BRACKETS: TaxBracket[] = MD_SINGLE_BRACKETS.map(
  ([ceiling, rate]) => (ceiling >= 1e12 ? [ceiling, rate] : [ceiling * 2, rate]),
);

const MD_STATE_BRACKETS: Record<FilingStatus, TaxBracket[]> = {
  single: MD_SINGLE_BRACKETS,
  married_joint: MD_MARRIED_JOINT_BRACKETS,
};

export type StateTaxMethod = "none" | "static_approx" | "md_brackets";

/**
 * Incremental state tax on net capital gain. Maryland uses 2026 brackets stacked on
 * profile income (effective rate is computed per scenario). Other states without bracket
 * data can optionally use a static effective rate from the user's prior return.
 */
export function computeStateTax(
  profile: TaxProfile,
  incomeBeforeSaleUsd: number,
  netCapitalGainUsd: number,
): { tax: number; method: StateTaxMethod; effectiveRatePct: number | null } {
  if (netCapitalGainUsd <= 0) {
    return { tax: 0, method: "none", effectiveRatePct: null };
  }

  if (profile.state.trim().toUpperCase() === "MD") {
    const brackets = MD_STATE_BRACKETS[profile.filing_status];
    const incomeSafe = Math.max(0, incomeBeforeSaleUsd);
    const tax = Math.max(
      0,
      taxOrdinary(incomeSafe + netCapitalGainUsd, brackets) -
        taxOrdinary(incomeSafe, brackets),
    );
    return {
      tax,
      method: "md_brackets",
      effectiveRatePct: (tax / netCapitalGainUsd) * 100,
    };
  }

  if (profile.state_cap_gains_rate_pct != null) {
    const tax = flatTaxOnGain(netCapitalGainUsd, profile.state_cap_gains_rate_pct);
    return {
      tax,
      method: "static_approx",
      effectiveRatePct: profile.state_cap_gains_rate_pct,
    };
  }

  return { tax: 0, method: "none", effectiveRatePct: null };
}

/**
 * Simplified federal AGI for this scenario: profile income before the sale plus
 * taxable net capital gain from the hypothetical spend.
 */
export function estimateFederalAgi(
  profile: TaxProfile,
  netCapitalGainUsd: number,
): number {
  return Math.max(0, profile.taxable_ordinary_income_usd) + Math.max(0, netCapitalGainUsd);
}

/**
 * NIIT uses modified AGI. We approximate MAGI here as federal AGI for this
 * single-sale scenario (no other investment income modeled).
 */
export function estimateMagi(profile: TaxProfile, netCapitalGainUsd: number): number {
  return estimateFederalAgi(profile, netCapitalGainUsd);
}

export function computeNiit(
  magi: number,
  netCapitalGainUsd: number,
  niitThreshold: number,
): { niit: number; taxableBase: number } {
  const magiOver = Math.max(0, magi - niitThreshold);
  if (magiOver <= 0 || netCapitalGainUsd <= 0) {
    return { niit: 0, taxableBase: 0 };
  }
  const taxableBase = Math.min(Math.max(0, netCapitalGainUsd), magiOver);
  return { niit: NIIT_RATE * taxableBase, taxableBase };
}

export function computeMdCapGainsSurtax(
  profile: TaxProfile,
  federalAgi: number,
  netCapitalGainUsd: number,
): number {
  if (profile.state.trim().toUpperCase() !== "MD") return 0;
  if (!profile.apply_md_cap_gains_surtax) return 0;
  if (federalAgi <= MD_CAP_GAINS_SURTAX_AGI_THRESHOLD_USD) return 0;
  if (netCapitalGainUsd <= 0) return 0;
  return netCapitalGainUsd * MD_CAP_GAINS_SURTAX_RATE;
}

export type TaxEstimate = {
  federalLtcgTax: number;
  federalStcgTax: number;
  niit: number;
  niitThreshold: number;
  niitTaxableBase: number;
  estimatedFederalAgi: number;
  estimatedMagi: number;
  stateTax: number;
  localTax: number;
  stateTaxMethod: StateTaxMethod;
  stateEffectiveRatePct: number | null;
  mdCapGainsSurtax: number;
  mdCapGainsSurtaxApplied: boolean;
  stateRatePct: number | null;
  localRatePct: number | null;
  stateRateLabel: string;
  localRateLabel: string | null;
  totalTax: number;
};

export function estimateTaxImpact(
  profile: TaxProfile,
  netGains: NetCapitalGains,
): TaxEstimate {
  const federal = FEDERAL_TAX_CONFIGS[profile.filing_status];
  const incomeSafe = Math.max(0, profile.taxable_ordinary_income_usd);
  const gainBase = Math.max(0, netGains.netCapitalGainUsd);
  const estimatedFederalAgi = estimateFederalAgi(profile, gainBase);
  const estimatedMagi = estimateMagi(profile, gainBase);

  const federalOrdinaryBefore = taxOrdinary(incomeSafe, federal.ordinaryBrackets);
  const federalOrdinaryAfter = taxOrdinary(
    incomeSafe + netGains.taxableShortTermUsd,
    federal.ordinaryBrackets,
  );
  const federalStcgTax = Math.max(0, federalOrdinaryAfter - federalOrdinaryBefore);
  const federalLtcgTax = Math.max(
    0,
    taxLtcgPortion(
      incomeSafe + netGains.taxableShortTermUsd,
      netGains.taxableLongTermUsd,
      federal,
    ),
  );

  const { niit, taxableBase: niitTaxableBase } = computeNiit(
    estimatedMagi,
    gainBase,
    federal.niitThreshold,
  );

  const stateResult = computeStateTax(profile, incomeSafe, gainBase);
  const localTax = flatTaxOnGain(gainBase, profile.local_cap_gains_rate_pct);
  const mdCapGainsSurtax = computeMdCapGainsSurtax(profile, estimatedFederalAgi, gainBase);
  const stateRateLabel =
    profile.state_rate_label?.trim() ||
    (stateResult.method === "md_brackets"
      ? `MD state (2026 brackets)`
      : `State (${usStateName(profile.state)})`);

  return {
    federalLtcgTax,
    federalStcgTax,
    niit,
    niitThreshold: federal.niitThreshold,
    niitTaxableBase,
    estimatedFederalAgi,
    estimatedMagi,
    stateTax: stateResult.tax,
    localTax,
    stateTaxMethod: stateResult.method,
    stateEffectiveRatePct: stateResult.effectiveRatePct,
    mdCapGainsSurtax,
    mdCapGainsSurtaxApplied: mdCapGainsSurtax > 0,
    stateRatePct: profile.state_cap_gains_rate_pct,
    localRatePct: profile.local_cap_gains_rate_pct,
    stateRateLabel,
    localRateLabel: profile.local_rate_label,
    totalTax:
      federalLtcgTax +
      federalStcgTax +
      niit +
      stateResult.tax +
      localTax +
      mdCapGainsSurtax,
  };
}

export function filingStatusLabel(status: FilingStatus): string {
  return FILING_STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
}

export function niitThresholdLabel(status: FilingStatus): string {
  return status === "married_joint" ? "$250,000" : "$200,000";
}
