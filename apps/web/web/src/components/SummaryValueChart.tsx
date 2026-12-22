import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../lib/api";
import { formatBtcAmountShort, formatUsd } from "../lib/format";
import { useBtcUnit } from "../lib/btcUnit";
import {
  buildHistoricalChartPlotPoints,
  buildSummaryChartPlotPoints,
  canBuildSummaryChart,
  chartHistoryFetchStartMs,
  chartUsesYearConstantStack,
  chartYearViewRangeMs,
  type ChartPlotPoint,
  type SummaryChartContext,
} from "../lib/summaryChart";

type SummaryValueChartProps = {
  context: SummaryChartContext;
  filterLabel: string;
};

const MIN_ZOOM_SPAN_MS = 90 * 86_400_000;
const SELECT_THRESHOLD_PX = 8;

/** Round to the nearest $1,000 for axis labels (e.g. $250,125 → $250k). */
function formatUsdAxisThousand(value: number): string {
  const sign = value < 0 ? "-" : "";
  const rounded = Math.round(Math.abs(value) / 1000) * 1000;
  if (rounded >= 1_000_000) {
    const millions = rounded / 1_000_000;
    return Number.isInteger(millions)
      ? `${sign}$${millions}M`
      : `${sign}$${millions.toFixed(1)}M`;
  }
  if (rounded >= 1000) return `${sign}$${rounded / 1000}k`;
  return `${sign}$${rounded}`;
}

const NICE_THOUSAND_STEPS = [
  1_000, 2_000, 5_000, 10_000, 20_000, 25_000, 50_000, 100_000, 200_000, 250_000,
  500_000, 1_000_000, 2_000_000, 5_000_000,
];

function computeUsdAxis(
  minV: number,
  maxV: number,
): { yMin: number; yMax: number; ticks: number[] } {
  const yMin = Math.min(0, minV);
  const pad = Math.max((maxV - yMin) * 0.08, 1000);
  const rawMax = maxV + pad;
  const range = rawMax - yMin;
  const roughStep = range / 4;
  const step =
    NICE_THOUSAND_STEPS.find((candidate) => candidate >= roughStep) ??
    Math.ceil(roughStep / 1000) * 1000;
  const yMax = Math.ceil(rawMax / step) * step;
  const ticks: number[] = [];
  for (let v = yMin; v <= yMax + step * 0.001; v += step) {
    ticks.push(v);
  }
  if (ticks.length < 2) {
    ticks.push(yMax);
  }
  return { yMin, yMax: ticks[ticks.length - 1]!, ticks };
}

export function SummaryValueChart({
  context,
  filterLabel,
}: SummaryValueChartProps) {
  const { unit } = useBtcUnit();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fullPlotPoints, setFullPlotPoints] = useState<ChartPlotPoint[]>([]);
  const [viewRange, setViewRange] = useState<{ start: number; end: number } | null>(
    null,
  );
  const [showFullHistory, setShowFullHistory] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null);
  const pointerRef = useRef<{ x0: number; selecting: boolean } | null>(null);

  const yearRange = useMemo(
    () =>
      context.filters.year
        ? chartYearViewRangeMs(context.filters.year)
        : null,
    [context.filters.year],
  );
  const yearChartMode = chartUsesYearConstantStack(context.filters);

  useEffect(() => {
    setShowFullHistory(false);
    setViewRange(null);
  }, [context.filters.year, context.filters.fundId, context.filters.walletId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setFullPlotPoints([]);

    if (!canBuildSummaryChart(context)) {
      setError(
        "Add UTXOs with received dates (or linked purchases) to chart historical value.",
      );
      setLoading(false);
      return;
    }

    const fromMs = chartHistoryFetchStartMs(context, showFullHistory);
    if (fromMs == null) {
      setError("Could not determine the earliest date for your holdings.");
      setLoading(false);
      return;
    }

    void (async () => {
      try {
        const { points } = await api.btcHistory(fromMs);
        if (cancelled) return;
        const useYearStack =
          chartUsesYearConstantStack(context.filters) && !showFullHistory;
        const plot = useYearStack
          ? buildSummaryChartPlotPoints(points, context)
          : buildHistoricalChartPlotPoints(points, context);
        if (plot.length < 2) {
          setError("Not enough price data for your holding period.");
        } else {
          setFullPlotPoints(plot);
          setViewRange(null);
          setShowFullHistory(false);
          setSelectedIndex(plot.length - 1);
        }
      } catch (e) {
        if (!cancelled) {
          if (e instanceof ApiError && e.status === 404) {
            setError(
              "Chart API not found. Rebuild and restart the web backend so /api/btc/history is available.",
            );
          } else {
            setError(
              e instanceof ApiError
                ? e.message
                : "Could not load BTC price history. Try again later.",
            );
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [context, showFullHistory]);

  const rangeEndMs = fullPlotPoints.at(-1)?.timestampMillis ?? 0;
  const rangeStartMs = fullPlotPoints[0]?.timestampMillis ?? 0;

  const effectiveViewRange = useMemo(() => {
    if (viewRange) return viewRange;
    if (yearRange && !showFullHistory) return yearRange;
    return null;
  }, [viewRange, yearRange, showFullHistory]);

  const plotPoints = useMemo(() => {
    if (fullPlotPoints.length < 2) return fullPlotPoints;
    const start = effectiveViewRange?.start ?? rangeStartMs;
    const end = effectiveViewRange?.end ?? rangeEndMs;
    const filtered = fullPlotPoints.filter(
      (p) => p.timestampMillis >= start && p.timestampMillis <= end,
    );
    return filtered.length >= 2 ? filtered : fullPlotPoints;
  }, [fullPlotPoints, effectiveViewRange, rangeStartMs, rangeEndMs]);

  useEffect(() => {
    setSelectedIndex(Math.max(0, plotPoints.length - 1));
  }, [plotPoints]);

  const yAxis = useMemo(() => {
    if (plotPoints.length < 2) return null;
    const minV = Math.min(...plotPoints.map((p) => p.usdValue));
    const maxV = Math.max(...plotPoints.map((p) => p.usdValue));
    return computeUsdAxis(minV, maxV);
  }, [plotPoints]);

  const drawChart = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || plotPoints.length < 2) return;

    const dpr = window.devicePixelRatio || 1;
    const width = container.clientWidth;
    const height = 220;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const chartLeft = 0;
    const chartRight = width;
    const chartTop = 8;
    const chartBottom = height - 8;
    const w = chartRight - chartLeft;
    const h = chartBottom - chartTop;

    const values = plotPoints.map((p) => ({
      t: p.timestampMillis,
      v: p.usdValue,
    }));
    const minT = values[0]!.t;
    const maxT = values.at(-1)!.t;
    if (!yAxis) return;
    const { yMin, yMax, ticks } = yAxis;

    const xOf = (t: number) =>
      chartLeft + ((t - minT) / Math.max(1, maxT - minT)) * w;
    const yOf = (usd: number) =>
      chartBottom - ((usd - yMin) / Math.max(1e-6, yMax - yMin)) * h;

    const lineColor = "#F7931A";
    const fillColor = "rgba(247, 147, 26, 0.14)";
    const gridColor = "rgba(58, 53, 48, 0.35)";

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(30, 30, 30, 0.45)";
    ctx.fillRect(0, 0, width, height);

    for (const tick of ticks) {
      const gy = yOf(tick);
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(chartLeft, gy);
      ctx.lineTo(chartRight, gy);
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(58, 53, 48, 0.75)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(chartLeft, chartBottom);
    ctx.lineTo(chartRight, chartBottom);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(xOf(values[0]!.t), yOf(values[0]!.v));
    for (let i = 1; i < values.length; i++) {
      ctx.lineTo(xOf(values[i]!.t), yOf(values[i]!.v));
    }
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.lineTo(xOf(values.at(-1)!.t), chartBottom);
    ctx.lineTo(xOf(values[0]!.t), chartBottom);
    ctx.closePath();
    ctx.fillStyle = fillColor;
    ctx.fill();

    const sel = plotPoints[selectedIndex];
    if (sel) {
      const cx = xOf(sel.timestampMillis);
      const cy = yOf(sel.usdValue);
      ctx.strokeStyle = `${lineColor}59`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, chartTop);
      ctx.lineTo(cx, chartBottom);
      ctx.stroke();
      ctx.fillStyle = lineColor;
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    if (drag) {
      const x0 = Math.min(drag.x0, drag.x1);
      const x1 = Math.max(drag.x0, drag.x1);
      ctx.fillStyle = `${lineColor}33`;
      ctx.fillRect(x0, chartTop, x1 - x0, h);
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, chartTop, x1 - x0, h);
    }
  }, [drag, plotPoints, selectedIndex, yAxis]);

  useEffect(() => {
    drawChart();
    const ro = new ResizeObserver(() => drawChart());
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [drawChart]);

  const indexFromX = (x: number, width: number) => {
    if (plotPoints.length <= 1) return 0;
    const minT = plotPoints[0]!.timestampMillis;
    const maxT = plotPoints.at(-1)!.timestampMillis;
    const target = minT + (x / Math.max(1, width)) * (maxT - minT);
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    plotPoints.forEach((p, i) => {
      const d = Math.abs(p.timestampMillis - target);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best;
  };

  const timeFromX = (x: number, width: number) => {
    const minT = plotPoints[0]?.timestampMillis ?? 0;
    const maxT = plotPoints.at(-1)?.timestampMillis ?? minT;
    return minT + (x / Math.max(1, width)) * (maxT - minT);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    pointerRef.current = { x0: x, selecting: false };
    setDrag({ x0: x, x1: x });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const state = pointerRef.current;
    if (!state) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (!state.selecting && Math.abs(x - state.x0) >= SELECT_THRESHOLD_PX) {
      state.selecting = true;
    }
    if (state.selecting) {
      setDrag({ x0: state.x0, x1: x });
    } else {
      setSelectedIndex(indexFromX(x, rect.width));
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const state = pointerRef.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (state?.selecting && Math.abs(x - state.x0) >= SELECT_THRESHOLD_PX) {
      const t0 = timeFromX(Math.min(state.x0, x), rect.width);
      const t1 = timeFromX(Math.max(state.x0, x), rect.width);
      let start = Math.min(t0, t1);
      let end = Math.max(t0, t1);
      if (end - start < MIN_ZOOM_SPAN_MS) {
        end = start + MIN_ZOOM_SPAN_MS;
      }
      start = Math.max(rangeStartMs, Math.min(start, rangeEndMs - MIN_ZOOM_SPAN_MS));
      end = Math.min(rangeEndMs, Math.max(end, start + MIN_ZOOM_SPAN_MS));
      setViewRange({ start, end });
      setShowFullHistory(false);
    } else if (!state?.selecting) {
      setSelectedIndex(indexFromX(x, rect.width));
    }
    pointerRef.current = null;
    setDrag(null);
  };

  const selected = plotPoints[selectedIndex];
  const zoomedToYear =
    yearRange != null &&
    !showFullHistory &&
    viewRange == null;
  const manuallyZoomed = viewRange != null;
  const showResetZoom = manuallyZoomed || zoomedToYear;

  const chartDescription =
    yearChartMode && !showFullHistory
      ? "Market value of sats purchased in the selected year (matches the year Summary metrics). The chart zooms to that calendar year."
      : "Total USD value of UTXOs matching your filters, from each acquisition through recorded spends.";

  return (
    <section className="card min-w-0 overflow-hidden p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-onSurface">
            Stack value history
          </h2>
          <p className="mt-1 text-sm text-onSurfaceVariant">
            {chartDescription}{" "}
            Drag on the chart to select a time range and zoom; click for a single date.
          </p>
          <p className="mt-2 text-xs text-onSurfaceVariant">{filterLabel}</p>
        </div>
        {showResetZoom ? (
          <button
            type="button"
            className="btn-ghost text-sm"
            onClick={() => {
              if (manuallyZoomed) {
                setViewRange(null);
              } else {
                setShowFullHistory(true);
              }
            }}
          >
            {manuallyZoomed ? "Reset zoom" : "Show full range"}
          </button>
        ) : null}
      </div>

      <div className="mt-4 min-w-0">
        {loading ? (
          <div className="flex h-[220px] items-center justify-center text-sm text-onSurfaceVariant">
            Loading chart…
          </div>
        ) : error ? (
          <p className="text-sm text-error" role="alert">
            {error}
          </p>
        ) : plotPoints.length >= 2 ? (
          <>
            <div className="grid min-w-0 grid-cols-[3rem_minmax(0,1fr)] gap-2 rounded-card bg-surfaceVariant/45 p-3">
              <div className="pointer-events-none flex flex-col justify-between py-1 text-xs text-onSurfaceVariant">
                {yAxis?.ticks
                  .slice()
                  .reverse()
                  .map((tick) => (
                    <span key={tick} className="truncate">
                      {formatUsdAxisThousand(tick)}
                    </span>
                  ))}
              </div>
              <div ref={containerRef} className="relative min-w-0 overflow-hidden">
                <canvas
                  ref={canvasRef}
                  className="block h-[220px] w-full max-w-full touch-none cursor-crosshair"
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerLeave={onPointerUp}
                />
              </div>
            </div>
            {selected ? (
              <div className="mt-3 grid grid-cols-[3rem_minmax(0,1fr)] gap-2 text-sm">
                <div />
                <div className="min-w-0 space-y-1">
                  <p className="font-medium text-primary">
                    {new Intl.DateTimeFormat("en-US", {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                    }).format(selected.timestampMillis)}
                  </p>
                  <p className="text-onSurface">
                    Value {formatUsd(selected.usdValue)}
                  </p>
                  <p className="text-xs text-onSurfaceVariant">
                    ≈ {formatBtcAmountShort(selected.stackSatsAtTime, unit)}
                  </p>
                </div>
              </div>
            ) : null}
            <div className="mt-2 grid grid-cols-[3rem_minmax(0,1fr)] gap-2 text-xs text-onSurfaceVariant">
              <div />
              <div className="flex min-w-0 justify-between gap-2">
                <span className="truncate">
                  {new Intl.DateTimeFormat("en-US", {
                    month: "short",
                    year: "numeric",
                  }).format(plotPoints[0]!.timestampMillis)}
                </span>
                <span className="truncate">
                  {new Intl.DateTimeFormat("en-US", {
                    month: "short",
                    year: "numeric",
                  }).format(plotPoints.at(-1)!.timestampMillis)}
                </span>
              </div>
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
