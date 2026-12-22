const SATS_PER_BTC = 100_000_000;
const DAYS_PER_MONTH = 365.25 / 12;

export type LoanInterestMode =
  | "interest_only_pay"
  | "interest_only_capitalize"
  | "amortizing";

export const LOAN_INTEREST_MODE_OPTIONS: {
  value: LoanInterestMode;
  label: string;
  description: string;
}[] = [
  {
    value: "interest_only_pay",
    label: "Interest-only (pay monthly)",
    description: "Principal unchanged; you pay interest each period out of pocket.",
  },
  {
    value: "interest_only_capitalize",
    label: "Interest-only (capitalize)",
    description: "Unpaid interest adds to balance — LTV rises even if BTC is flat.",
  },
  {
    value: "amortizing",
    label: "Amortizing",
    description: "Fixed payment; principal and interest paid down over the term.",
  },
];

export type LoanLtvPreset = "custom" | "standard_50_80" | "salt_example" | "conservative_30";

export const LOAN_LTV_PRESETS: Record<
  LoanLtvPreset,
  {
    label: string;
    description: string;
    initialLtvPct: number;
    marginCallLtvPct: number;
    liquidationLtvPct: number;
  }
> = {
  standard_50_80: {
    label: "Standard (50% → 80% liq.)",
    description: "Common retail structure: 50% origination, ~80% liquidation.",
    initialLtvPct: 50,
    marginCallLtvPct: 75,
    liquidationLtvPct: 80,
  },
  salt_example: {
    label: "SALT-style example tiers",
    description: "Illustrative SALT 2026 warning / margin / liquidation LTVs at 50% start.",
    initialLtvPct: 50,
    marginCallLtvPct: 83.33,
    liquidationLtvPct: 90.91,
  },
  conservative_30: {
    label: "Conservative (30% start)",
    description: "Lower origination LTV with earlier warning thresholds.",
    initialLtvPct: 30,
    marginCallLtvPct: 70,
    liquidationLtvPct: 75,
  },
  custom: {
    label: "Custom thresholds",
    description: "Enter your lender's LTV limits from your loan agreement.",
    initialLtvPct: 50,
    marginCallLtvPct: 75,
    liquidationLtvPct: 80,
  },
};

export type BtcLoanScheduleRow = {
  month: number;
  outstandingDebtUsd: number;
  interestThisMonthUsd: number;
  paymentThisMonthUsd: number;
  cumulativeInterestUsd: number;
  cumulativePaidUsd: number;
  ltvPctAtSpot: number;
  marginCallPriceUsd: number | null;
  liquidationPriceUsd: number | null;
  priceDropToMarginCallPct: number | null;
  priceDropToLiquidationPct: number | null;
};

export type BtcLoanCalculatorResult = {
  scopeLabel: string;
  collateralSats: number;
  collateralBtc: number;
  collateralUsdAtSpot: number;
  spotBtcUsd: number;
  loanPrincipalUsd: number;
  initialLtvPct: number;
  aprPct: number;
  termMonths: number;
  interestMode: LoanInterestMode;
  marginCallLtvPct: number;
  liquidationLtvPct: number;
  totalInterestUsd: number;
  totalPaidUsd: number;
  endingBalanceUsd: number;
  monthlyPaymentUsd: number | null;
  initialMarginCallPriceUsd: number | null;
  initialLiquidationPriceUsd: number | null;
  initialDropToMarginCallPct: number | null;
  initialDropToLiquidationPct: number | null;
  bufferUsdToMarginCall: number | null;
  bufferUsdToLiquidation: number | null;
  schedule: BtcLoanScheduleRow[];
};

export function collateralUsdFromSats(sats: number, btcPriceUsd: number): number {
  return (sats / SATS_PER_BTC) * btcPriceUsd;
}

export function loanPrincipalFromLtv(collateralUsd: number, initialLtvPct: number): number {
  return collateralUsd * (initialLtvPct / 100);
}

export function ltvPct(outstandingDebtUsd: number, collateralBtc: number, btcPriceUsd: number): number {
  const collateralUsd = collateralBtc * btcPriceUsd;
  if (collateralUsd <= 0) return Number.POSITIVE_INFINITY;
  return (outstandingDebtUsd / collateralUsd) * 100;
}

/** BTC price where LTV equals the given threshold (holding collateral fixed). */
export function thresholdBtcPriceUsd(
  outstandingDebtUsd: number,
  collateralBtc: number,
  ltvThresholdPct: number,
): number | null {
  if (collateralBtc <= 0 || ltvThresholdPct <= 0 || outstandingDebtUsd <= 0) return null;
  return (outstandingDebtUsd * 100) / (collateralBtc * ltvThresholdPct);
}

export function priceDropPct(fromPriceUsd: number, thresholdPriceUsd: number | null): number | null {
  if (thresholdPriceUsd == null || fromPriceUsd <= 0) return null;
  return ((fromPriceUsd - thresholdPriceUsd) / fromPriceUsd) * 100;
}

function amortizingMonthlyPayment(principalUsd: number, aprPct: number, termMonths: number): number {
  if (termMonths <= 0) return 0;
  const monthlyRate = aprPct / 100 / 12;
  if (monthlyRate <= 0) return principalUsd / termMonths;
  const factor = Math.pow(1 + monthlyRate, termMonths);
  return (principalUsd * monthlyRate * factor) / (factor - 1);
}

function buildScheduleRow(
  month: number,
  balance: number,
  interestThisMonth: number,
  paymentThisMonth: number,
  cumulativeInterest: number,
  cumulativePaid: number,
  collateralBtc: number,
  spotBtcUsd: number,
  marginCallLtvPct: number,
  liquidationLtvPct: number,
): BtcLoanScheduleRow {
  const marginCallPriceUsd = thresholdBtcPriceUsd(balance, collateralBtc, marginCallLtvPct);
  const liquidationPriceUsd = thresholdBtcPriceUsd(balance, collateralBtc, liquidationLtvPct);
  return {
    month,
    outstandingDebtUsd: balance,
    interestThisMonthUsd: interestThisMonth,
    paymentThisMonthUsd: paymentThisMonth,
    cumulativeInterestUsd: cumulativeInterest,
    cumulativePaidUsd: cumulativePaid,
    ltvPctAtSpot: ltvPct(balance, collateralBtc, spotBtcUsd),
    marginCallPriceUsd,
    liquidationPriceUsd,
    priceDropToMarginCallPct: priceDropPct(spotBtcUsd, marginCallPriceUsd),
    priceDropToLiquidationPct: priceDropPct(spotBtcUsd, liquidationPriceUsd),
  };
}

export function runBtcLoanCalculator(input: {
  scopeLabel: string;
  collateralSats: number;
  spotBtcUsd: number;
  loanPrincipalUsd: number | null;
  initialLtvPct: number;
  aprPct: number;
  termMonths: number;
  interestMode: LoanInterestMode;
  marginCallLtvPct: number;
  liquidationLtvPct: number;
}): BtcLoanCalculatorResult | null {
  const {
    scopeLabel,
    collateralSats,
    spotBtcUsd,
    initialLtvPct,
    aprPct,
    termMonths,
    interestMode,
    marginCallLtvPct,
    liquidationLtvPct,
  } = input;

  if (collateralSats <= 0 || spotBtcUsd <= 0 || termMonths <= 0 || aprPct < 0) return null;
  if (marginCallLtvPct <= 0 || liquidationLtvPct <= 0) return null;
  if (liquidationLtvPct <= initialLtvPct) return null;

  const collateralBtc = collateralSats / SATS_PER_BTC;
  const collateralUsdAtSpot = collateralBtc * spotBtcUsd;
  const loanPrincipalUsd =
    input.loanPrincipalUsd != null && input.loanPrincipalUsd > 0
      ? input.loanPrincipalUsd
      : loanPrincipalFromLtv(collateralUsdAtSpot, initialLtvPct);

  if (loanPrincipalUsd <= 0 || loanPrincipalUsd >= collateralUsdAtSpot) return null;

  const effectiveInitialLtv = (loanPrincipalUsd / collateralUsdAtSpot) * 100;
  if (effectiveInitialLtv >= liquidationLtvPct) return null;

  const monthlyRate = aprPct / 100 / 12;
  const schedule: BtcLoanScheduleRow[] = [];
  let balance = loanPrincipalUsd;
  let cumulativeInterest = 0;
  let cumulativePaid = 0;
  let totalInterest = 0;

  const fixedPayment =
    interestMode === "amortizing"
      ? amortizingMonthlyPayment(loanPrincipalUsd, aprPct, termMonths)
      : null;

  schedule.push(
    buildScheduleRow(
      0,
      balance,
      0,
      0,
      0,
      0,
      collateralBtc,
      spotBtcUsd,
      marginCallLtvPct,
      liquidationLtvPct,
    ),
  );

  for (let month = 1; month <= termMonths; month++) {
    const interestThisMonth = balance * monthlyRate;
    let paymentThisMonth = 0;

    switch (interestMode) {
      case "interest_only_pay":
        paymentThisMonth = interestThisMonth;
        cumulativeInterest += interestThisMonth;
        totalInterest += interestThisMonth;
        cumulativePaid += paymentThisMonth;
        break;
      case "interest_only_capitalize":
        balance += interestThisMonth;
        cumulativeInterest += interestThisMonth;
        totalInterest += interestThisMonth;
        break;
      case "amortizing": {
        paymentThisMonth = fixedPayment ?? 0;
        const principalPortion = Math.min(balance, paymentThisMonth - interestThisMonth);
        balance = Math.max(0, balance - principalPortion);
        cumulativeInterest += interestThisMonth;
        totalInterest += interestThisMonth;
        cumulativePaid += paymentThisMonth;
        break;
      }
    }

    schedule.push(
      buildScheduleRow(
        month,
        balance,
        interestThisMonth,
        paymentThisMonth,
        cumulativeInterest,
        cumulativePaid,
        collateralBtc,
        spotBtcUsd,
        marginCallLtvPct,
        liquidationLtvPct,
      ),
    );
  }

  const initialRow = schedule[0]!;
  const endingRow = schedule[schedule.length - 1]!;

  return {
    scopeLabel,
    collateralSats,
    collateralBtc,
    collateralUsdAtSpot,
    spotBtcUsd,
    loanPrincipalUsd,
    initialLtvPct: effectiveInitialLtv,
    aprPct,
    termMonths,
    interestMode,
    marginCallLtvPct,
    liquidationLtvPct,
    totalInterestUsd: totalInterest,
    totalPaidUsd: cumulativePaid,
    endingBalanceUsd: endingRow.outstandingDebtUsd,
    monthlyPaymentUsd: fixedPayment,
    initialMarginCallPriceUsd: initialRow.marginCallPriceUsd,
    initialLiquidationPriceUsd: initialRow.liquidationPriceUsd,
    initialDropToMarginCallPct: initialRow.priceDropToMarginCallPct,
    initialDropToLiquidationPct: initialRow.priceDropToLiquidationPct,
    bufferUsdToMarginCall:
      initialRow.marginCallPriceUsd != null
        ? spotBtcUsd - initialRow.marginCallPriceUsd
        : null,
    bufferUsdToLiquidation:
      initialRow.liquidationPriceUsd != null
        ? spotBtcUsd - initialRow.liquidationPriceUsd
        : null,
    schedule,
  };
}

export function formatLoanTermMonths(months: number): string {
  if (months % 12 === 0) {
    const years = months / 12;
    return years === 1 ? "1 year" : `${years} years`;
  }
  return `${months} months`;
}

export { DAYS_PER_MONTH };
