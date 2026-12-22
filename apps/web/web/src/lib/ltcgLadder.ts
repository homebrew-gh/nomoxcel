import type { TaxProfile, Utxo } from "./appData";
import type { PurchasesByGroupId } from "./costBasis";
import {
  buildTaxLotsForUtxo,
  isLongTermOn,
  parseTaxDateToInstant,
  type TaxLotSlice,
} from "./taxLotMath";
import {
  runTaxImpactCalculator,
  unspentUtxos,
  unspentUtxosInFund,
} from "./taxImpactCalculator";
import type { Spend } from "./appData";

const MS_PER_DAY = 86_400_000;
const LONG_TERM_DAYS = 366;

export type LtcgLotRow = {
  utxoId: string;
  purchaseId: string | null;
  sats: number;
  basisUsd: number;
  acquiredAt: Date | null;
  acquiredLabel: string;
  qualifiesAt: Date | null;
  qualifiesLabel: string;
  daysUntilLongTerm: number | null;
  isLongTermNow: boolean;
  isFallbackEstimate: boolean;
};

export type LtcgMonthlyBucket = {
  monthKey: string;
  monthLabel: string;
  qualifyingSats: number;
  cumulativeFromTodaySats: number;
};

export type LtcgLadderResult = {
  asOfDateLabel: string;
  scopeLabel: string;
  totalSats: number;
  longTermSats: number;
  shortTermSats: number;
  unknownTermSats: number;
  longTermPct: number;
  shortTermPct: number;
  lots: LtcgLotRow[];
  monthlyBuckets: LtcgMonthlyBucket[];
  nextQualification: { dateLabel: string; sats: number } | null;
  shortTermTaxTodayUsd: number | null;
  sameSatsLongTermTaxUsd: number | null;
  potentialTaxSavingsUsd: number | null;
  containsFallbackEstimates: boolean;
};

function formatDateLabel(date: Date | null): string {
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function formatMonthLabel(monthKey: string): string {
  const [year, month] = monthKey.split("-");
  if (!year || !month) return monthKey;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(Number.parseInt(year, 10), Number.parseInt(month, 10) - 1, 1)));
}

function monthKeyUtc(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function addUtcDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

function qualificationDate(acquiredAt: Date): Date {
  return addUtcDays(acquiredAt, LONG_TERM_DAYS);
}

function daysUntilLongTerm(acquiredAt: Date | null, asOf: Date): number | null {
  if (!acquiredAt) return null;
  if (isLongTermOn(acquiredAt, asOf)) return 0;
  const qualifiesAt = qualificationDate(acquiredAt);
  return Math.max(
    0,
    Math.ceil((qualifiesAt.getTime() - asOf.getTime()) / MS_PER_DAY),
  );
}

function lotRow(lot: TaxLotSlice, asOf: Date): LtcgLotRow {
  const qualifiesAt = lot.acquiredAt ? qualificationDate(lot.acquiredAt) : null;
  return {
    utxoId: lot.utxoId,
    purchaseId: lot.purchaseId,
    sats: lot.sats,
    basisUsd: lot.basisUsd,
    acquiredAt: lot.acquiredAt,
    acquiredLabel: formatDateLabel(lot.acquiredAt),
    qualifiesAt,
    qualifiesLabel: formatDateLabel(qualifiesAt),
    daysUntilLongTerm: daysUntilLongTerm(lot.acquiredAt, asOf),
    isLongTermNow: isLongTermOn(lot.acquiredAt, asOf),
    isFallbackEstimate: lot.isFallbackEstimate,
  };
}

function poolForScope(
  utxos: Utxo[],
  spends: Spend[],
  fundId: string | null,
): Utxo[] {
  if (fundId) return unspentUtxosInFund(fundId, utxos, spends);
  return unspentUtxos(utxos, spends);
}

function buildMonthlyBuckets(
  lots: LtcgLotRow[],
  asOf: Date,
): LtcgMonthlyBucket[] {
  const pending = lots.filter(
    (lot) => !lot.isLongTermNow && lot.qualifiesAt != null && lot.qualifiesAt > asOf,
  );
  const byMonth = new Map<string, number>();
  for (const lot of pending) {
    const key = monthKeyUtc(lot.qualifiesAt!);
    byMonth.set(key, (byMonth.get(key) ?? 0) + lot.sats);
  }

  const sortedKeys = [...byMonth.keys()].sort();
  let cumulative = 0;
  return sortedKeys.map((monthKey) => {
    const qualifyingSats = byMonth.get(monthKey) ?? 0;
    cumulative += qualifyingSats;
    return {
      monthKey,
      monthLabel: formatMonthLabel(monthKey),
      qualifyingSats,
      cumulativeFromTodaySats: cumulative,
    };
  });
}

function nextQualification(
  lots: LtcgLotRow[],
  asOf: Date,
): { dateLabel: string; sats: number } | null {
  const pending = lots
    .filter(
      (lot) =>
        !lot.isLongTermNow && lot.qualifiesAt != null && lot.qualifiesAt > asOf,
    )
    .sort((a, b) => a.qualifiesAt!.getTime() - b.qualifiesAt!.getTime());
  if (pending.length === 0) return null;
  const nextDate = pending[0]!.qualifiesAt!;
  const sats = pending
    .filter((lot) => lot.qualifiesAt!.getTime() === nextDate.getTime())
    .reduce((sum, lot) => sum + lot.sats, 0);
  return { dateLabel: formatDateLabel(nextDate), sats };
}

function compareShortVsLongTermTax(input: {
  poolUtxos: Utxo[];
  shortTermSats: number;
  longTermSats: number;
  pricePerBtcUsd: number;
  asOf: Date;
  asOfLabel: string;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile;
  sourceLabel: string;
}): {
  shortTermTaxTodayUsd: number | null;
  sameSatsLongTermTaxUsd: number | null;
  potentialTaxSavingsUsd: number | null;
} {
  const {
    poolUtxos,
    shortTermSats,
    longTermSats,
    pricePerBtcUsd,
    asOf,
    asOfLabel,
    purchasesByGroup,
    taxProfile,
    sourceLabel,
  } = input;

  const compareSats = Math.min(shortTermSats, longTermSats);
  if (compareSats <= 0 || pricePerBtcUsd <= 0) {
    return {
      shortTermTaxTodayUsd: null,
      sameSatsLongTermTaxUsd: null,
      potentialTaxSavingsUsd: null,
    };
  }

  const shortTermPool = poolUtxos.filter((utxo) => {
    const lots = buildTaxLotsForUtxo(utxo, purchasesByGroup);
    return lots.some(
      (lot) => lot.sats > 0 && !isLongTermOn(lot.acquiredAt, asOf),
    );
  });
  const longTermPool = poolUtxos.filter((utxo) => {
    const lots = buildTaxLotsForUtxo(utxo, purchasesByGroup);
    return lots.some(
      (lot) => lot.sats > 0 && isLongTermOn(lot.acquiredAt, asOf),
    );
  });

  const shortScenario = runTaxImpactCalculator({
    poolUtxos: shortTermPool.length > 0 ? shortTermPool : poolUtxos,
    requestedSats: Math.min(compareSats, shortTermSats),
    pricePerBtcUsd,
    saleDate: asOf,
    saleDateLabel: asOfLabel,
    purchasesByGroup,
    taxProfile,
    sourceLabel,
  });
  const longScenario = runTaxImpactCalculator({
    poolUtxos: longTermPool.length > 0 ? longTermPool : poolUtxos,
    requestedSats: Math.min(compareSats, longTermSats),
    pricePerBtcUsd,
    saleDate: asOf,
    saleDateLabel: asOfLabel,
    purchasesByGroup,
    taxProfile,
    sourceLabel,
  });

  if (!shortScenario || !longScenario) {
    return {
      shortTermTaxTodayUsd: null,
      sameSatsLongTermTaxUsd: null,
      potentialTaxSavingsUsd: null,
    };
  }

  const shortTermTaxTodayUsd = shortScenario.taxEstimate.totalTax;
  const sameSatsLongTermTaxUsd = longScenario.taxEstimate.totalTax;
  return {
    shortTermTaxTodayUsd,
    sameSatsLongTermTaxUsd,
    potentialTaxSavingsUsd: Math.max(
      0,
      shortTermTaxTodayUsd - sameSatsLongTermTaxUsd,
    ),
  };
}

export function runLtcgLadder(input: {
  utxos: Utxo[];
  spends: Spend[];
  fundId: string | null;
  scopeLabel: string;
  asOf: Date;
  asOfLabel: string;
  purchasesByGroup: PurchasesByGroupId;
  taxProfile: TaxProfile | null;
  pricePerBtcUsd: number | null;
}): LtcgLadderResult | null {
  const pool = poolForScope(input.utxos, input.spends, input.fundId);
  if (pool.length === 0) return null;

  const rawLots = pool.flatMap((utxo) =>
    buildTaxLotsForUtxo(utxo, input.purchasesByGroup),
  );
  const lots = rawLots
    .filter((lot) => lot.sats > 0)
    .map((lot) => lotRow(lot, input.asOf))
    .sort((a, b) => {
      const aTime = a.qualifiesAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bTime = b.qualifiesAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      if (aTime !== bTime) return aTime - bTime;
      return b.sats - a.sats;
    });

  const totalSats = lots.reduce((sum, lot) => sum + lot.sats, 0);
  const longTermSats = lots
    .filter((lot) => lot.isLongTermNow)
    .reduce((sum, lot) => sum + lot.sats, 0);
  const shortTermSats = lots
    .filter((lot) => !lot.isLongTermNow && lot.acquiredAt != null)
    .reduce((sum, lot) => sum + lot.sats, 0);
  const unknownTermSats = lots
    .filter((lot) => !lot.isLongTermNow && lot.acquiredAt == null)
    .reduce((sum, lot) => sum + lot.sats, 0);

  let taxComparison = {
    shortTermTaxTodayUsd: null as number | null,
    sameSatsLongTermTaxUsd: null as number | null,
    potentialTaxSavingsUsd: null as number | null,
  };

  if (
    input.taxProfile &&
    input.pricePerBtcUsd != null &&
    input.pricePerBtcUsd > 0 &&
    shortTermSats > 0 &&
    longTermSats > 0
  ) {
    taxComparison = compareShortVsLongTermTax({
      poolUtxos: pool,
      shortTermSats,
      longTermSats,
      pricePerBtcUsd: input.pricePerBtcUsd,
      asOf: input.asOf,
      asOfLabel: input.asOfLabel,
      purchasesByGroup: input.purchasesByGroup,
      taxProfile: input.taxProfile,
      sourceLabel: input.scopeLabel,
    });
  }

  return {
    asOfDateLabel: input.asOfLabel,
    scopeLabel: input.scopeLabel,
    totalSats,
    longTermSats,
    shortTermSats,
    unknownTermSats,
    longTermPct: totalSats > 0 ? (longTermSats / totalSats) * 100 : 0,
    shortTermPct: totalSats > 0 ? (shortTermSats / totalSats) * 100 : 0,
    lots,
    monthlyBuckets: buildMonthlyBuckets(lots, input.asOf),
    nextQualification: nextQualification(lots, input.asOf),
    containsFallbackEstimates: lots.some((lot) => lot.isFallbackEstimate),
    ...taxComparison,
  };
}

export { parseTaxDateToInstant };
