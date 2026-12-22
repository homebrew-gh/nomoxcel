import type { TaxProfile, Utxo } from "./appData";
import type { PurchasesByGroupId } from "./costBasis";
import { parseTaxDateToInstant } from "./taxLotMath";
import { runNetProceedsForPoolSats } from "./netProceedsCalculator";

export type SafeWithdrawalYearRow = {
  year: number;
  saleDateLabel: string;
  btcPriceUsd: number;
  startingSats: number;
  startingValueUsd: number;
  grossWithdrawalUsd: number;
  taxUsd: number;
  netWithdrawalUsd: number;
  satsSold: number;
  endingSats: number;
  endingValueUsd: number;
  withdrawalRatePct: number;
};

export type SafeWithdrawalResult = {
  annualNetSpendUsd: number;
  horizonYears: number;
  priceCagrPct: number;
  sourceLabel: string;
  startingSats: number;
  startingValueUsd: number;
  schedule: SafeWithdrawalYearRow[];
  depletesInYears: number | null;
  survivesHorizon: boolean;
  averageEffectiveTaxRatePct: number;
  averageWithdrawalRatePct: number;
  finalSats: number;
  finalValueUsd: number;
  maxSustainableNetSpendUsd: number | null;
};

function addYearsUtc(date: Date, years: number): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear() + years,
      date.getUTCMonth(),
      date.getUTCDate(),
    ),
  );
}

function isoDateLabel(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function poolSats(pool: Utxo[]): number {
  return pool.reduce((sum, utxo) => sum + utxo.amount_sats, 0);
}

export function runSafeWithdrawalCalculator(input: {
  poolUtxos: Utxo[];
  annualNetSpendUsd: number;
  horizonYears: number;
  priceCagrPct: number;
  startDate: Date;
  startPriceUsd: number;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile;
  sourceLabel: string;
}): SafeWithdrawalResult | null {
  const core = runSafeWithdrawalCore(input);
  if (!core) return null;
  return {
    ...core,
    maxSustainableNetSpendUsd: estimateMaxSustainableNetSpend(input),
  };
}

function runSafeWithdrawalCore(input: {
  poolUtxos: Utxo[];
  annualNetSpendUsd: number;
  horizonYears: number;
  priceCagrPct: number;
  startDate: Date;
  startPriceUsd: number;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile;
  sourceLabel: string;
}): Omit<SafeWithdrawalResult, "maxSustainableNetSpendUsd"> | null {
  const {
    annualNetSpendUsd,
    horizonYears,
    priceCagrPct,
    startDate,
    startPriceUsd,
  } = input;

  if (
    annualNetSpendUsd <= 0 ||
    horizonYears <= 0 ||
    startPriceUsd <= 0 ||
    input.poolUtxos.length === 0
  ) {
    return null;
  }

  let pool = input.poolUtxos.map((utxo) => ({ ...utxo }));
  const startingSats = poolSats(pool);
  if (startingSats <= 0) return null;

  const schedule: SafeWithdrawalYearRow[] = [];
  let totalTax = 0;
  let totalGross = 0;
  let totalWithdrawalRate = 0;
  let depletesInYears: number | null = null;

  for (let year = 1; year <= horizonYears; year += 1) {
    const saleDate = addYearsUtc(startDate, year - 1);
    const saleDateLabel = isoDateLabel(saleDate);
    const btcPriceUsd = startPriceUsd * (1 + priceCagrPct / 100) ** (year - 1);
    const startingYearSats = poolSats(pool);
    if (startingYearSats <= 0) {
      depletesInYears = year - 1;
      break;
    }

    const startingValueUsd = (startingYearSats / 100_000_000) * btcPriceUsd;
    const withdrawal = runNetProceedsForPoolSats({
      poolUtxos: pool,
      targetNetUsd: annualNetSpendUsd,
      pricePerBtcUsd: btcPriceUsd,
      saleDate,
      saleDateLabel,
      purchasesByGroup: input.purchasesByGroup,
      taxProfile: input.taxProfile,
      sourceLabel: input.sourceLabel,
    });

    if (!withdrawal) {
      depletesInYears = year - 1;
      break;
    }

    pool = withdrawal.remainingPool;
    const { result } = withdrawal;
    const endingSats = poolSats(pool);
    const endingValueUsd = (endingSats / 100_000_000) * btcPriceUsd;
    const withdrawalRatePct =
      startingValueUsd > 0 ? (result.grossProceedsUsd / startingValueUsd) * 100 : 0;

    schedule.push({
      year,
      saleDateLabel,
      btcPriceUsd,
      startingSats: startingYearSats,
      startingValueUsd,
      grossWithdrawalUsd: result.grossProceedsUsd,
      taxUsd: result.totalTaxUsd,
      netWithdrawalUsd: result.netProceedsUsd,
      satsSold: result.satsToSell,
      endingSats,
      endingValueUsd,
      withdrawalRatePct,
    });

    totalTax += result.totalTaxUsd;
    totalGross += result.grossProceedsUsd;
    totalWithdrawalRate += withdrawalRatePct;
  }

  const finalSats = poolSats(pool);
  const finalYearPrice =
    startPriceUsd * (1 + priceCagrPct / 100) ** Math.max(0, schedule.length - 1);
  const finalValueUsd = (finalSats / 100_000_000) * finalYearPrice;
  const startingValueUsd = (startingSats / 100_000_000) * startPriceUsd;

  return {
    annualNetSpendUsd,
    horizonYears,
    priceCagrPct,
    sourceLabel: input.sourceLabel,
    startingSats,
    startingValueUsd,
    schedule,
    depletesInYears,
    survivesHorizon: schedule.length === horizonYears && finalSats > 0,
    averageEffectiveTaxRatePct:
      totalGross > 0 ? (totalTax / totalGross) * 100 : 0,
    averageWithdrawalRatePct:
      schedule.length > 0 ? totalWithdrawalRate / schedule.length : 0,
    finalSats,
    finalValueUsd,
  };
}

function estimateMaxSustainableNetSpend(input: {
  poolUtxos: Utxo[];
  horizonYears: number;
  priceCagrPct: number;
  startDate: Date;
  startPriceUsd: number;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile;
  sourceLabel: string;
}): number | null {
  const startingSats = poolSats(input.poolUtxos);
  if (startingSats <= 0) return null;

  const startingValueUsd = (startingSats / 100_000_000) * input.startPriceUsd;
  let lo = 0;
  let hi = startingValueUsd;
  let best = 0;

  for (let iteration = 0; iteration < 24; iteration += 1) {
    const mid = (lo + hi) / 2;
    const result = runSafeWithdrawalCore({
      ...input,
      annualNetSpendUsd: mid,
    });
    if (result?.survivesHorizon) {
      best = mid;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return best > 0 ? Math.floor(best) : null;
}

export { parseTaxDateToInstant };
