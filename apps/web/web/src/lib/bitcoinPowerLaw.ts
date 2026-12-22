/**
 * Bitcoin power-law price model (log-log regression vs days since genesis).
 *
 * Median fit follows the empirical OLS corridor (Harold Christopher Burger, 2019;
 * coefficients in the spirit of nightly refits such as btcoak.com, May 2026).
 * Lower/upper bands use ±1.5σ shifts in log₁₀ space — the same corridor idea used
 * by bitcoinpower.law (bear/neutral/bull scenarios) and satsplanner.app (floor band).
 *
 * Formula: price ≈ A × days^n
 * Equivalent: log₁₀(price) = log₁₀(A) + n × log₁₀(days)
 *
 * Not predictive — descriptive long-run shape only. See tool disclaimers.
 */

const MS_PER_DAY = 86_400_000;
const DAYS_PER_YEAR = 365.25;

/** Bitcoin genesis block — 2009-01-03 UTC (day 0). */
export const BITCOIN_GENESIS_MS = Date.UTC(2009, 0, 3);

/** Empirical OLS constants (May 2026 corridor refit). */
export const POWER_LAW_LOG10_A = -16.4488;
export const POWER_LAW_EXPONENT_N = 5.6717;

/** Residual σ in log₁₀ space; ±1.5σ defines the historical corridor (~87% of closes). */
export const POWER_LAW_LOG10_SIGMA = 0.3024;

export const POWER_LAW_CORRIDOR_SIGMA_MULTIPLIER = 1.5;

export type PowerLawBand = "floor" | "trend" | "ceiling";

export const POWER_LAW_BAND_OPTIONS: {
  value: PowerLawBand;
  label: string;
  description: string;
}[] = [
  {
    value: "floor",
    label: "Conservative (corridor floor)",
    description:
      "Lower band (−1.5σ). Historical cycle troughs have touched here; default for planning.",
  },
  {
    value: "trend",
    label: "Trend (median)",
    description: "Center of the log-log power-law fit through daily closes.",
  },
  {
    value: "ceiling",
    label: "Optimistic (corridor ceiling)",
    description: "Upper band (+1.5σ). Past cycle peaks have reached this zone.",
  },
];

function bandLogMultiplier(band: PowerLawBand): number {
  switch (band) {
    case "floor":
      return -POWER_LAW_CORRIDOR_SIGMA_MULTIPLIER * POWER_LAW_LOG10_SIGMA;
    case "ceiling":
      return POWER_LAW_CORRIDOR_SIGMA_MULTIPLIER * POWER_LAW_LOG10_SIGMA;
    default:
      return 0;
  }
}

/** Days since genesis (minimum 1). */
export function daysSinceGenesis(asOfMs: number): number {
  return Math.max(1, Math.floor((asOfMs - BITCOIN_GENESIS_MS) / MS_PER_DAY));
}

/** Median power-law USD price at a calendar instant. */
export function powerLawTrendPriceUsd(asOfMs: number): number {
  const days = daysSinceGenesis(asOfMs);
  const logPrice =
    POWER_LAW_LOG10_A + POWER_LAW_EXPONENT_N * Math.log10(days);
  return Math.pow(10, logPrice);
}

/** Corridor band price at a calendar instant. */
export function powerLawBandPriceUsd(asOfMs: number, band: PowerLawBand): number {
  const trend = powerLawTrendPriceUsd(asOfMs);
  if (band === "trend") return trend;
  return trend * Math.pow(10, bandLogMultiplier(band));
}

/** Implied CAGR (%) from one instant to another on a given band. */
export function impliedPowerLawCagrPct(
  fromMs: number,
  toMs: number,
  band: PowerLawBand = "trend",
): number | null {
  if (toMs <= fromMs) return null;
  const p0 = powerLawBandPriceUsd(fromMs, band);
  const p1 = powerLawBandPriceUsd(toMs, band);
  if (p0 <= 0 || p1 <= 0) return null;
  const years = (toMs - fromMs) / (MS_PER_DAY * DAYS_PER_YEAR);
  if (years <= 0) return null;
  return (Math.pow(p1 / p0, 1 / years) - 1) * 100;
}

/** Fixed annual CAGR compounded from a starting spot price. */
export function cagrProjectedPriceUsd(
  spotUsd: number,
  fromMs: number,
  toMs: number,
  cagrPct: number,
): number {
  if (toMs <= fromMs || spotUsd <= 0) return spotUsd;
  const years = (toMs - fromMs) / (MS_PER_DAY * DAYS_PER_YEAR);
  return spotUsd * Math.pow(1 + cagrPct / 100, years);
}

export function addMonthsUtc(fromMs: number, months: number): number {
  const date = new Date(fromMs);
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth() + months,
    date.getUTCDate(),
  );
}

export function formatProjectionYear(asOfMs: number): number {
  return new Date(asOfMs).getUTCFullYear();
}
