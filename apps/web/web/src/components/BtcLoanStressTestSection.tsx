import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { api } from "../lib/api";
import type { BtcLoanCalculatorResult } from "../lib/btcLoanCalculator";
import {
  customDrawdownScenario,
  parseDrawdownPctInput,
  runAllInstantDrawdownStress,
  runHistoricalReplayStress,
  runInstantDrawdownStress,
  stressStatusLabel,
  type HistoricalReplayStressResult,
  type InstantStressResult,
  type LoanStressStatus,
} from "../lib/btcLoanStressTest";
import { formatUsdPerBtc } from "../lib/format";

type BtcLoanStressTestSectionProps = {
  loan: BtcLoanCalculatorResult;
};

export function BtcLoanStressTestSection({ loan }: BtcLoanStressTestSectionProps) {
  const instantResults = useMemo(() => runAllInstantDrawdownStress(loan), [loan]);
  const [customDrawdownStr, setCustomDrawdownStr] = useState("45");

  const customDrawdownPct = useMemo(
    () => parseDrawdownPctInput(customDrawdownStr),
    [customDrawdownStr],
  );

  const customResult = useMemo(() => {
    if (customDrawdownPct == null) return null;
    return runInstantDrawdownStress(loan, customDrawdownScenario(customDrawdownPct));
  }, [customDrawdownPct, loan]);

  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [replay, setReplay] = useState<HistoricalReplayStressResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    setHistoryLoading(true);
    setHistoryError(null);
    setReplay(null);

    const fromMs = Date.UTC(2012, 0, 1);
    void api
      .btcHistory(fromMs)
      .then((response) => {
        if (cancelled) return;
        const next = runHistoricalReplayStress(loan, response.points);
        setReplay(next);
        if (!next) {
          setHistoryError("Not enough BTC price history for this loan term.");
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setHistoryError(
          error instanceof Error ? error.message : "Could not load BTC price history.",
        );
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [loan]);

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-onSurface">Historical drawdown stress</h3>
        <p className="mt-1 text-xs text-onSurfaceVariant">
          Instant shocks apply a peak drawdown to today&apos;s spot while your loan schedule
          accrues. Replay walks actual daily BTC prices for every {loan.termMonths}-month window
          since 2012.
        </p>
      </div>

      <label className="block max-w-xs">
        <span className="label">Custom drawdown (%)</span>
        <input
          className="input"
          inputMode="decimal"
          placeholder="e.g. 45"
          value={customDrawdownStr}
          onChange={(event) =>
            setCustomDrawdownStr(event.target.value.replace(/[^\d.]/g, ""))
          }
        />
        <p className="mt-1 text-xs text-onSurfaceVariant">
          Peak-to-trough drop from today&apos;s spot (0–100%). Results appear at the top of the
          table below.
        </p>
      </label>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[36rem] text-left text-xs font-mono">
          <thead className="text-onSurfaceVariant">
            <tr>
              <th className="py-1 pr-3 font-sans font-medium">Scenario</th>
              <th className="py-1 pr-3">Stressed BTC</th>
              <th className="py-1 pr-3">LTV @ shock</th>
              <th className="py-1 pr-3">Status</th>
              <th className="py-1 pr-3">Margin call mo.</th>
              <th className="py-1">Liquidation mo.</th>
            </tr>
          </thead>
          <tbody className="text-onSurface">
            {customResult ? (
              <InstantStressRow key={customResult.scenarioId} row={customResult} highlight />
            ) : customDrawdownStr.trim() ? (
              <tr className="border-t border-outline/60">
                <td colSpan={6} className="py-2 text-xs text-warnDot font-sans">
                  Enter a drawdown between 0 and 100%.
                </td>
              </tr>
            ) : null}
            {instantResults.map((row) => (
              <InstantStressRow key={row.scenarioId} row={row} />
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 space-y-3">
        <p className="text-sm font-medium text-onSurface">Historical path replay</p>

        {historyLoading ? (
          <p className="text-sm text-onSurfaceVariant">Loading BTC price history…</p>
        ) : historyError ? (
          <p className="text-sm text-warnDot">{historyError}</p>
        ) : replay ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
              <ReplayMetric
                label="Windows tested"
                value={String(replay.windowsAnalyzed)}
                detail="Weekly starts since 2012"
              />
              <ReplayMetric
                label="Hit margin call"
                value={`${replay.marginCallWindowRatePct.toFixed(1)}%`}
                detail="Of historical windows"
              />
              <ReplayMetric
                label="Hit liquidation"
                value={`${replay.liquidationWindowRatePct.toFixed(1)}%`}
                detail="Of historical windows"
                tone={replay.liquidationWindowRatePct > 0 ? "warn" : "default"}
              />
              <ReplayMetric
                label="Median peak LTV"
                value={`${replay.medianMaxLtvPct.toFixed(1)}%`}
                detail={`Worst ${replay.worstMaxLtvPct.toFixed(1)}%`}
              />
            </div>

            <div>
              <p className="text-xs font-medium text-onSurfaceVariant mb-2">
                Worst historical windows for this loan structure
              </p>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[32rem] text-left text-xs font-mono">
                  <thead className="text-onSurfaceVariant">
                    <tr>
                      <th className="py-1 pr-3 font-sans font-medium">Start</th>
                      <th className="py-1 pr-3">End</th>
                      <th className="py-1 pr-3">Peak LTV</th>
                      <th className="py-1 pr-3">@ month</th>
                      <th className="py-1 pr-3">Margin call</th>
                      <th className="py-1">Liquidated</th>
                    </tr>
                  </thead>
                  <tbody className="text-onSurface">
                    {replay.worstWindows.map((window) => (
                      <tr
                        key={`${window.startMs}-${window.endMs}`}
                        className="border-t border-outline/60"
                      >
                        <td className="py-1.5 pr-3">{window.startLabel}</td>
                        <td className="py-1.5 pr-3">{window.endLabel}</td>
                        <td className="py-1.5 pr-3">{window.maxLtvPct.toFixed(1)}%</td>
                        <td className="py-1.5 pr-3">{window.maxLtvMonth}</td>
                        <td className="py-1.5 pr-3">
                          {window.firstMarginCallMonth ?? "—"}
                        </td>
                        <td className="py-1.5">
                          {window.firstLiquidationMonth ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        ) : null}

        <p className="text-xs text-onSurfaceVariant">
          Replay uses actual daily closes with your debt schedule — not lender-specific margin
          timing, fees, or partial liquidations. Past windows do not predict future outcomes.
        </p>
      </div>
    </div>
  );
}

function InstantStressRow({
  row,
  highlight = false,
}: {
  row: InstantStressResult;
  highlight?: boolean;
}) {
  const status =
    row.firstLiquidationMonth != null
      ? "liquidation"
      : row.firstMarginCallMonth != null
        ? "margin_call"
        : row.statusAtOrigination;

  return (
    <tr
      className={clsx(
        "border-t border-outline/60",
        highlight && "bg-primary/5",
      )}
    >
      <td className="py-2 pr-3 font-sans">
        <span className="text-onSurface">{row.label}</span>
        <span className="block text-onSurfaceVariant">−{row.drawdownPct}%</span>
      </td>
      <td className="py-2 pr-3">{formatUsdPerBtc(row.stressedPriceUsd)}</td>
      <td className="py-2 pr-3">{row.immediateLtvPct.toFixed(1)}%</td>
      <td className="py-2 pr-3">
        <StatusBadge status={status} />
      </td>
      <td className="py-2 pr-3">{row.firstMarginCallMonth ?? "—"}</td>
      <td className="py-2">{row.firstLiquidationMonth ?? "—"}</td>
    </tr>
  );
}

function StatusBadge({ status }: { status: LoanStressStatus }) {
  return (
    <span
      className={clsx(
        "rounded-pill px-2 py-0.5 text-[10px] font-sans font-medium uppercase tracking-wide",
        status === "liquidation" && "bg-error/15 text-error",
        status === "margin_call" && "bg-warnDot/15 text-warnDot",
        status === "safe" && "bg-successDot/10 text-successDot",
      )}
    >
      {stressStatusLabel(status)}
    </span>
  );
}

function ReplayMetric({
  label,
  value,
  detail,
  tone = "default",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "default" | "warn";
}) {
  return (
    <div>
      <p className="text-xs text-onSurfaceVariant">{label}</p>
      <p
        className={clsx(
          "font-mono text-base font-semibold",
          tone === "warn" ? "text-warnDot" : "text-onSurface",
        )}
      >
        {value}
      </p>
      <p className="text-xs text-onSurfaceVariant">{detail}</p>
    </div>
  );
}
