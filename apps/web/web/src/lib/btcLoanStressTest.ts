import type { BtcHistoryPoint } from "./api";
import type { BtcLoanCalculatorResult } from "./btcLoanCalculator";
import { ltvPct } from "./btcLoanCalculator";

const MS_PER_DAY = 86_400_000;
const DAYS_PER_MONTH = 365.25 / 12;

export type LoanStressStatus = "safe" | "margin_call" | "liquidation";

export type InstantDrawdownScenario = {
  id: string;
  label: string;
  description: string;
  /** Peak-to-trough drawdown applied to today's spot (e.g. 77 → price × 0.23). */
  drawdownPct: number;
};

/** Illustrative peak-to-trough episodes from Bitcoin history. */
export const INSTANT_DRAWDOWN_SCENARIOS: InstantDrawdownScenario[] = [
  {
    id: "2022_bear",
    label: "2022 bear market",
    description: "Nov 2021 ATH (~$69k) to Nov 2022 low (~$15.5k), ≈77% peak drawdown.",
    drawdownPct: 77,
  },
  {
    id: "2018_bear",
    label: "2018 bear market",
    description: "Dec 2017 peak to Dec 2018 low, ≈84% peak drawdown.",
    drawdownPct: 84,
  },
  {
    id: "2014_bear",
    label: "2014 bear market",
    description: "Late 2013 peak to early 2015 low, ≈85% peak drawdown.",
    drawdownPct: 85,
  },
  {
    id: "covid_2020",
    label: "COVID crash (Mar 2020)",
    description: "~50% drop over roughly two weeks from Feb 2020 local high.",
    drawdownPct: 50,
  },
  {
    id: "drop_40",
    label: "−40% stress",
    description: "Moderate single-cycle correction.",
    drawdownPct: 40,
  },
  {
    id: "drop_30",
    label: "−30% stress",
    description: "Typical bull-market correction depth.",
    drawdownPct: 30,
  },
];

export type InstantStressResult = {
  scenarioId: string;
  label: string;
  drawdownPct: number;
  stressedPriceUsd: number;
  immediateLtvPct: number;
  statusAtOrigination: LoanStressStatus;
  firstMarginCallMonth: number | null;
  firstLiquidationMonth: number | null;
  worstLtvPct: number;
  worstLtvMonth: number;
};

export type HistoricalWindowStress = {
  startMs: number;
  endMs: number;
  startLabel: string;
  endLabel: string;
  maxLtvPct: number;
  maxLtvMonth: number;
  firstMarginCallMonth: number | null;
  firstLiquidationMonth: number | null;
};

export type HistoricalReplayStressResult = {
  windowsAnalyzed: number;
  marginCallWindowRatePct: number;
  liquidationWindowRatePct: number;
  medianMaxLtvPct: number;
  worstMaxLtvPct: number;
  worstWindows: HistoricalWindowStress[];
};

function stressStatus(
  ltv: number,
  marginCallLtvPct: number,
  liquidationLtvPct: number,
): LoanStressStatus {
  if (ltv >= liquidationLtvPct) return "liquidation";
  if (ltv >= marginCallLtvPct) return "margin_call";
  return "safe";
}

function debtAtMonth(loan: BtcLoanCalculatorResult, month: number): number {
  const row = loan.schedule[month];
  if (row) return row.outstandingDebtUsd;
  return loan.schedule[loan.schedule.length - 1]?.outstandingDebtUsd ?? loan.loanPrincipalUsd;
}

export function stressedPriceFromDrawdown(spotUsd: number, drawdownPct: number): number {
  return spotUsd * Math.max(0, 1 - drawdownPct / 100);
}

export function runInstantDrawdownStress(
  loan: BtcLoanCalculatorResult,
  scenario: InstantDrawdownScenario,
): InstantStressResult {
  const stressedPriceUsd = stressedPriceFromDrawdown(loan.spotBtcUsd, scenario.drawdownPct);
  let worstLtvPct = 0;
  let worstLtvMonth = 0;
  let firstMarginCallMonth: number | null = null;
  let firstLiquidationMonth: number | null = null;

  for (let month = 0; month <= loan.termMonths; month++) {
    const debt = debtAtMonth(loan, month);
    const ltv = ltvPct(debt, loan.collateralBtc, stressedPriceUsd);
    if (ltv > worstLtvPct) {
      worstLtvPct = ltv;
      worstLtvMonth = month;
    }
    if (firstLiquidationMonth == null && ltv >= loan.liquidationLtvPct) {
      firstLiquidationMonth = month;
    }
    if (firstMarginCallMonth == null && ltv >= loan.marginCallLtvPct) {
      firstMarginCallMonth = month;
    }
  }

  const immediateLtvPct = ltvPct(
    debtAtMonth(loan, 0),
    loan.collateralBtc,
    stressedPriceUsd,
  );

  return {
    scenarioId: scenario.id,
    label: scenario.label,
    drawdownPct: scenario.drawdownPct,
    stressedPriceUsd,
    immediateLtvPct,
    statusAtOrigination: stressStatus(
      immediateLtvPct,
      loan.marginCallLtvPct,
      loan.liquidationLtvPct,
    ),
    firstMarginCallMonth,
    firstLiquidationMonth,
    worstLtvPct,
    worstLtvMonth,
  };
}

export function runAllInstantDrawdownStress(
  loan: BtcLoanCalculatorResult,
): InstantStressResult[] {
  return INSTANT_DRAWDOWN_SCENARIOS.map((scenario) =>
    runInstantDrawdownStress(loan, scenario),
  );
}

export function customDrawdownScenario(drawdownPct: number): InstantDrawdownScenario {
  const clamped = Math.min(100, Math.max(0, drawdownPct));
  return {
    id: "custom",
    label: "Custom stress",
    description: `${clamped}% peak drawdown from today's spot.`,
    drawdownPct: clamped,
  };
}

export function parseDrawdownPctInput(raw: string): number | null {
  const value = raw.replace(/%/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null;
  return parsed;
}

function formatHistoryLabel(ms: number): string {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(ms));
}

export function priceAtTime(points: BtcHistoryPoint[], tMs: number): number | null {
  if (points.length === 0) return null;
  const sorted = points;
  if (tMs < sorted[0]!.timestamp_millis) return null;
  if (tMs >= sorted[sorted.length - 1]!.timestamp_millis) {
    return sorted[sorted.length - 1]!.price_usd_per_btc;
  }

  let lo = 0;
  let hi = sorted.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    if (sorted[mid]!.timestamp_millis <= tMs) lo = mid;
    else hi = mid - 1;
  }
  return sorted[lo]!.price_usd_per_btc;
}

function analyzeHistoricalWindow(
  loan: BtcLoanCalculatorResult,
  points: BtcHistoryPoint[],
  startMs: number,
): HistoricalWindowStress | null {
  const termSpanMs = loan.termMonths * DAYS_PER_MONTH * MS_PER_DAY;
  const endMs = startMs + termSpanMs;
  const lastPointMs = points[points.length - 1]!.timestamp_millis;
  if (endMs > lastPointMs) return null;

  let maxLtvPct = 0;
  let maxLtvMonth = 0;
  let firstMarginCallMonth: number | null = null;
  let firstLiquidationMonth: number | null = null;

  for (let month = 0; month <= loan.termMonths; month++) {
    const tMs = startMs + month * DAYS_PER_MONTH * MS_PER_DAY;
    const price = priceAtTime(points, tMs);
    if (price == null || price <= 0) return null;

    const debt = debtAtMonth(loan, month);
    const ltv = ltvPct(debt, loan.collateralBtc, price);
    if (ltv > maxLtvPct) {
      maxLtvPct = ltv;
      maxLtvMonth = month;
    }
    if (firstLiquidationMonth == null && ltv >= loan.liquidationLtvPct) {
      firstLiquidationMonth = month;
    }
    if (firstMarginCallMonth == null && ltv >= loan.marginCallLtvPct) {
      firstMarginCallMonth = month;
    }
  }

  return {
    startMs,
    endMs,
    startLabel: formatHistoryLabel(startMs),
    endLabel: formatHistoryLabel(endMs),
    maxLtvPct,
    maxLtvMonth,
    firstMarginCallMonth,
    firstLiquidationMonth,
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!;
}

/** Replay every ~7-day loan start window against daily BTC history. */
export function runHistoricalReplayStress(
  loan: BtcLoanCalculatorResult,
  points: BtcHistoryPoint[],
): HistoricalReplayStressResult | null {
  if (points.length < 2) return null;

  const sorted = [...points].sort(
    (a, b) => a.timestamp_millis - b.timestamp_millis,
  );
  const stepMs = 7 * MS_PER_DAY;
  const windows: HistoricalWindowStress[] = [];

  const firstStart = sorted[0]!.timestamp_millis;
  const lastStart =
    sorted[sorted.length - 1]!.timestamp_millis -
    loan.termMonths * DAYS_PER_MONTH * MS_PER_DAY;

  for (let startMs = firstStart; startMs <= lastStart; startMs += stepMs) {
    const window = analyzeHistoricalWindow(loan, sorted, startMs);
    if (window) windows.push(window);
  }

  if (windows.length === 0) return null;

  const marginCallCount = windows.filter(
    (window) => window.firstMarginCallMonth != null,
  ).length;
  const liquidationCount = windows.filter(
    (window) => window.firstLiquidationMonth != null,
  ).length;
  const maxLtvs = windows.map((window) => window.maxLtvPct);
  const worstWindows = [...windows]
    .sort((a, b) => b.maxLtvPct - a.maxLtvPct)
    .slice(0, 5);

  return {
    windowsAnalyzed: windows.length,
    marginCallWindowRatePct: (marginCallCount / windows.length) * 100,
    liquidationWindowRatePct: (liquidationCount / windows.length) * 100,
    medianMaxLtvPct: median(maxLtvs),
    worstMaxLtvPct: Math.max(...maxLtvs),
    worstWindows,
  };
}

export function stressStatusLabel(status: LoanStressStatus): string {
  switch (status) {
    case "liquidation":
      return "Liquidation";
    case "margin_call":
      return "Margin call";
    default:
      return "Safe";
  }
}

export function stressStatusTone(
  status: LoanStressStatus,
): "default" | "warn" | "error" {
  switch (status) {
    case "liquidation":
      return "error";
    case "margin_call":
      return "warn";
    default:
      return "default";
  }
}
