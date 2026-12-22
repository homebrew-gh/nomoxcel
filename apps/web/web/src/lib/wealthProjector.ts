import type { Purchase, Utxo } from "./appData";
import {
  addMonthsUtc,
  cagrProjectedPriceUsd,
  formatProjectionYear,
  impliedPowerLawCagrPct,
  powerLawBandPriceUsd,
  type PowerLawBand,
} from "./bitcoinPowerLaw";
import { spendableSatsFromUtxos, computeCagrPct } from "./summaryFilters";
import { unspentUtxos, unspentUtxosInFund } from "./taxImpactCalculator";

const MS_PER_DAY = 86_400_000;
const DAYS_PER_YEAR = 365.25;
const SATS_PER_BTC = 100_000_000;

export type WealthPriceModel =
  | "power_law_floor"
  | "power_law_trend"
  | "power_law_ceiling"
  | "custom_cagr"
  | "portfolio_cagr";

export type DcaFrequency = "monthly" | "weekly";

export const WEALTH_PRICE_MODEL_OPTIONS: {
  value: WealthPriceModel;
  label: string;
  description: string;
}[] = [
  {
    value: "power_law_floor",
    label: "Power law — conservative floor",
    description: "Default. Lower corridor band for long-run BTC USD path.",
  },
  {
    value: "power_law_trend",
    label: "Power law — trend",
    description: "Median log-log fit through historical daily closes.",
  },
  {
    value: "power_law_ceiling",
    label: "Power law — optimistic ceiling",
    description: "Upper corridor band; past cycle peaks have touched here.",
  },
  {
    value: "custom_cagr",
    label: "Custom BTC CAGR",
    description: "Constant annual USD appreciation rate you choose.",
  },
  {
    value: "portfolio_cagr",
    label: "Your portfolio CAGR",
    description:
      "Values your stack at your historical CAGR. Ongoing DCA buys use the conservative power-law floor price.",
  },
];

export type WealthProjectorYearRow = {
  yearOffset: number;
  calendarYear: number;
  totalSats: number;
  cumulativeDcaUsd: number;
  priceUsdFloor: number;
  priceUsdTrend: number;
  priceUsdCeiling: number;
  valueUsdFloor: number;
  valueUsdTrend: number;
  valueUsdCeiling: number;
  priceUsdSelected: number;
  valueUsdSelected: number;
};

export type WealthProjectorResult = {
  scopeLabel: string;
  startingSats: number;
  startingValueUsd: number;
  spotUsd: number;
  horizonYears: number;
  priceModel: WealthPriceModel;
  customCagrPct: number | null;
  portfolioCagrPct: number | null;
  portfolioCagrSpanDays: number | null;
  dcaUsdPerPeriod: number;
  dcaFrequency: DcaFrequency;
  totalDcaInvestedUsd: number;
  endingSats: number;
  impliedPriceCagrPct: number | null;
  endingPriceUsdSelected: number;
  endingValueUsdSelected: number;
  endingValueUsdFloor: number;
  endingValueUsdTrend: number;
  endingValueUsdCeiling: number;
  rows: WealthProjectorYearRow[];
};

function powerLawBandForModel(model: WealthPriceModel): PowerLawBand {
  switch (model) {
    case "power_law_ceiling":
      return "ceiling";
    case "power_law_trend":
      return "trend";
    default:
      return "floor";
  }
}

function valuationPriceUsd(
  atMs: number,
  model: WealthPriceModel,
  spotUsd: number,
  startMs: number,
  customCagrPct: number,
  portfolioCagrPct: number | null,
): number {
  switch (model) {
    case "power_law_floor":
    case "power_law_trend":
    case "power_law_ceiling":
      return powerLawBandPriceUsd(atMs, powerLawBandForModel(model));
    case "custom_cagr":
      return cagrProjectedPriceUsd(spotUsd, startMs, atMs, customCagrPct);
    case "portfolio_cagr":
      if (portfolioCagrPct == null) return spotUsd;
      return cagrProjectedPriceUsd(spotUsd, startMs, atMs, portfolioCagrPct);
    default:
      return spotUsd;
  }
}

/** DCA purchases always need a forward price path; portfolio CAGR only values the stack. */
function dcaPurchasePriceUsd(
  atMs: number,
  model: WealthPriceModel,
  spotUsd: number,
  startMs: number,
  customCagrPct: number,
): number {
  if (
    model === "power_law_floor" ||
    model === "power_law_trend" ||
    model === "power_law_ceiling" ||
    model === "custom_cagr"
  ) {
    return valuationPriceUsd(atMs, model, spotUsd, startMs, customCagrPct, null);
  }
  return powerLawBandPriceUsd(atMs, "floor");
}

function dcaIntervalMs(frequency: DcaFrequency): number {
  return frequency === "weekly" ? 7 * MS_PER_DAY : Math.round((365.25 / 12) * MS_PER_DAY);
}

function buildRow(
  atMs: number,
  yearOffset: number,
  sats: number,
  cumulativeDcaUsd: number,
  priceModel: WealthPriceModel,
  spotUsd: number,
  startMs: number,
  customCagrPct: number,
  portfolioCagrPct: number | null,
): WealthProjectorYearRow {
  const priceFloor = powerLawBandPriceUsd(atMs, "floor");
  const priceTrend = powerLawBandPriceUsd(atMs, "trend");
  const priceCeiling = powerLawBandPriceUsd(atMs, "ceiling");
  const priceSelected = valuationPriceUsd(
    atMs,
    priceModel,
    spotUsd,
    startMs,
    customCagrPct,
    portfolioCagrPct,
  );
  const btc = sats / SATS_PER_BTC;
  return {
    yearOffset,
    calendarYear: formatProjectionYear(atMs),
    totalSats: sats,
    cumulativeDcaUsd,
    priceUsdFloor: priceFloor,
    priceUsdTrend: priceTrend,
    priceUsdCeiling: priceCeiling,
    valueUsdFloor: btc * priceFloor,
    valueUsdTrend: btc * priceTrend,
    valueUsdCeiling: btc * priceCeiling,
    priceUsdSelected: priceSelected,
    valueUsdSelected: btc * priceSelected,
  };
}

export function runWealthProjector(input: {
  scopeLabel: string;
  startingSats: number;
  spotUsd: number;
  horizonYears: number;
  priceModel: WealthPriceModel;
  customCagrPct: number;
  portfolioCagrPct: number | null;
  portfolioCagrSpanDays: number | null;
  dcaUsdPerPeriod: number;
  dcaFrequency: DcaFrequency;
  dcaEnabled: boolean;
  asOfMs?: number;
}): WealthProjectorResult | null {
  const {
    scopeLabel,
    startingSats,
    spotUsd,
    horizonYears,
    priceModel,
    customCagrPct,
    portfolioCagrPct,
    portfolioCagrSpanDays,
    dcaUsdPerPeriod,
    dcaFrequency,
    dcaEnabled,
  } = input;

  if (startingSats <= 0 || spotUsd <= 0 || horizonYears <= 0) return null;
  if (priceModel === "portfolio_cagr" && portfolioCagrPct == null) return null;

  const startMs = input.asOfMs ?? Date.now();
  const endMs = startMs + horizonYears * DAYS_PER_YEAR * MS_PER_DAY;
  const startingValueUsd = (startingSats / SATS_PER_BTC) * spotUsd;

  let sats = startingSats;
  let cumulativeDcaUsd = 0;
  const rows: WealthProjectorYearRow[] = [
    buildRow(
      startMs,
      0,
      sats,
      cumulativeDcaUsd,
      priceModel,
      spotUsd,
      startMs,
      customCagrPct,
      portfolioCagrPct,
    ),
  ];

  let nextDcaMs =
    dcaEnabled && dcaUsdPerPeriod > 0 ? startMs + dcaIntervalMs(dcaFrequency) : Number.POSITIVE_INFINITY;
  let nextSnapshotMs = addMonthsUtc(startMs, 12);

  for (let dayMs = startMs + MS_PER_DAY; dayMs <= endMs; dayMs += MS_PER_DAY) {
    while (nextDcaMs <= dayMs && nextDcaMs <= endMs) {
      const buyPrice = dcaPurchasePriceUsd(
        nextDcaMs,
        priceModel,
        spotUsd,
        startMs,
        customCagrPct,
      );
      if (buyPrice > 0) {
        sats += (dcaUsdPerPeriod / buyPrice) * SATS_PER_BTC;
        cumulativeDcaUsd += dcaUsdPerPeriod;
      }
      nextDcaMs += dcaIntervalMs(dcaFrequency);
    }

    if (dayMs >= nextSnapshotMs || dayMs + MS_PER_DAY > endMs) {
      const yearOffset = Math.max(
        1,
        Math.round((dayMs - startMs) / (DAYS_PER_YEAR * MS_PER_DAY)),
      );
      rows.push(
        buildRow(
          Math.min(dayMs, endMs),
          yearOffset,
          sats,
          cumulativeDcaUsd,
          priceModel,
          spotUsd,
          startMs,
          customCagrPct,
          portfolioCagrPct,
        ),
      );
      nextSnapshotMs = addMonthsUtc(nextSnapshotMs, 12);
    }
  }

  const lastRow = rows[rows.length - 1]!;
  const endingPriceSelected = valuationPriceUsd(
    endMs,
    priceModel,
    spotUsd,
    startMs,
    customCagrPct,
    portfolioCagrPct,
  );

  let impliedPriceCagrPct: number | null = null;
  if (
    priceModel === "power_law_floor" ||
    priceModel === "power_law_trend" ||
    priceModel === "power_law_ceiling"
  ) {
    impliedPriceCagrPct = impliedPowerLawCagrPct(
      startMs,
      endMs,
      powerLawBandForModel(priceModel),
    );
  } else if (priceModel === "custom_cagr") {
    impliedPriceCagrPct = customCagrPct;
  } else if (priceModel === "portfolio_cagr") {
    impliedPriceCagrPct = portfolioCagrPct;
  }

  return {
    scopeLabel,
    startingSats,
    startingValueUsd,
    spotUsd,
    horizonYears,
    priceModel,
    customCagrPct: priceModel === "custom_cagr" ? customCagrPct : null,
    portfolioCagrPct,
    portfolioCagrSpanDays,
    dcaUsdPerPeriod,
    dcaFrequency,
    totalDcaInvestedUsd: cumulativeDcaUsd,
    endingSats: sats,
    impliedPriceCagrPct,
    endingPriceUsdSelected: endingPriceSelected,
    endingValueUsdSelected: lastRow.valueUsdSelected,
    endingValueUsdFloor: lastRow.valueUsdFloor,
    endingValueUsdTrend: lastRow.valueUsdTrend,
    endingValueUsdCeiling: lastRow.valueUsdCeiling,
    rows: dedupeProjectorRows(rows),
  };
}

function dedupeProjectorRows(rows: WealthProjectorYearRow[]): WealthProjectorYearRow[] {
  const byYear = new Map<number, WealthProjectorYearRow>();
  for (const row of rows) {
    byYear.set(row.calendarYear, row);
  }
  return [...byYear.values()].sort((a, b) => a.calendarYear - b.calendarYear);
}

/** ~10-year forward CAGR on the conservative power-law floor band. */
export function defaultCustomCagrPct(spotUsd: number, asOfMs = Date.now()): number {
  void spotUsd;
  const endMs = asOfMs + 10 * DAYS_PER_YEAR * MS_PER_DAY;
  return impliedPowerLawCagrPct(asOfMs, endMs, "floor") ?? 14;
}

export function wealthScopeMetrics(input: {
  utxos: Utxo[];
  spends: Parameters<typeof unspentUtxos>[1];
  purchases: Purchase[];
  fundId: string | null;
  spotUsd: number;
}): {
  startingSats: number;
  investedUsd: number;
  currentValueUsd: number;
  portfolioCagrPct: number | null;
  portfolioCagrSpanDays: number | null;
} {
  const pool = input.fundId
    ? unspentUtxosInFund(input.fundId, input.utxos, input.spends)
    : unspentUtxos(input.utxos, input.spends);
  const startingSats = spendableSatsFromUtxos(pool);
  const groupIds = new Set(
    pool
      .map((utxo) => utxo.group_id?.trim())
      .filter((id): id is string => !!id),
  );
  const scopedPurchases =
    groupIds.size > 0
      ? input.purchases.filter(
          (purchase) =>
            purchase.group_id != null && groupIds.has(purchase.group_id.trim()),
        )
      : input.purchases;
  const investedUsd = scopedPurchases.reduce(
    (sum, purchase) =>
      sum + purchase.btc_amount_sats * (purchase.btc_price_usd / SATS_PER_BTC),
    0,
  );
  const currentValueUsd = (startingSats / SATS_PER_BTC) * input.spotUsd;
  const { cagrPct, cagrSpanDays } = computeCagrPct(
    currentValueUsd,
    investedUsd,
    scopedPurchases,
  );
  return {
    startingSats,
    investedUsd,
    currentValueUsd,
    portfolioCagrPct: cagrPct,
    portfolioCagrSpanDays: cagrSpanDays,
  };
}
