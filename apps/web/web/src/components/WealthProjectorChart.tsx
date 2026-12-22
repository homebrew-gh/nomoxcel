import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatUsd } from "../lib/format";
import type { WealthProjectorYearRow } from "../lib/wealthProjector";

const CHART_HEIGHT = 260;
const PAD = { top: 16, right: 12, bottom: 32, left: 56 };

const COLOR = {
  selected: "#F7931A",
  selectedFill: "rgba(247, 147, 26, 0.12)",
  trend: "rgba(232, 228, 224, 0.85)",
  corridor: "rgba(247, 147, 26, 0.18)",
  floorCeiling: "rgba(138, 131, 124, 0.65)",
  grid: "rgba(58, 53, 48, 0.35)",
  axis: "rgba(58, 53, 48, 0.75)",
};

function formatUsdCompact(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(1)}B`;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(0)}k`;
  return `$${Math.round(usd)}`;
}

function dedupeRows(rows: WealthProjectorYearRow[]): WealthProjectorYearRow[] {
  const byYear = new Map<number, WealthProjectorYearRow>();
  for (const row of rows) {
    byYear.set(row.calendarYear, row);
  }
  return [...byYear.values()].sort((a, b) => a.calendarYear - b.calendarYear);
}

type WealthProjectorChartProps = {
  rows: WealthProjectorYearRow[];
  showCorridor: boolean;
};

export function WealthProjectorChart({ rows, showCorridor }: WealthProjectorChartProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const points = useMemo(() => dedupeRows(rows), [rows]);

  const drawChart = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || points.length < 2) return;

    const dpr = window.devicePixelRatio || 1;
    const width = container.clientWidth;
    const height = CHART_HEIGHT;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const chartLeft = PAD.left;
    const chartRight = width - PAD.right;
    const chartTop = PAD.top;
    const chartBottom = height - PAD.bottom;
    const w = chartRight - chartLeft;
    const h = chartBottom - chartTop;

    const allValues = points.flatMap((p) => {
      const vals = [p.valueUsdSelected];
      if (showCorridor) vals.push(p.valueUsdFloor, p.valueUsdTrend, p.valueUsdCeiling);
      return vals;
    });
    const positive = allValues.filter((v) => v > 0);
    const minV = Math.min(...positive);
    const maxV = Math.max(...positive);
    const logMin = Math.log10(Math.max(minV, 1));
    const logMax = Math.log10(Math.max(maxV, 1));
    const logPad = Math.max(0.05, (logMax - logMin) * 0.08);
    const yLogMin = logMin - logPad;
    const yLogMax = logMax + logPad;

    const xOf = (index: number) =>
      chartLeft + (index / Math.max(1, points.length - 1)) * w;
    const yOf = (usd: number) => {
      const logV = Math.log10(Math.max(usd, 1));
      return chartBottom - ((logV - yLogMin) / Math.max(1e-6, yLogMax - yLogMin)) * h;
    };

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(30, 30, 30, 0.45)";
    ctx.fillRect(0, 0, width, height);

    for (let i = 1; i <= 4; i++) {
      const gy = chartTop + (h * i) / 5;
      ctx.strokeStyle = COLOR.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(chartLeft, gy);
      ctx.lineTo(chartRight, gy);
      ctx.stroke();
      const logTick = yLogMax - ((yLogMax - yLogMin) * i) / 5;
      ctx.fillStyle = "rgba(138, 131, 124, 0.9)";
      ctx.font = "10px JetBrains Mono, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(formatUsdCompact(Math.pow(10, logTick)), chartLeft - 6, gy);
    }

    ctx.strokeStyle = COLOR.axis;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(chartLeft, chartBottom);
    ctx.lineTo(chartRight, chartBottom);
    ctx.stroke();

    const drawLine = (
      values: number[],
      stroke: string,
      lineWidth: number,
      dashed = false,
    ) => {
      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(values[0]!));
      for (let i = 1; i < values.length; i++) {
        ctx.lineTo(xOf(i), yOf(values[i]!));
      }
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (dashed) ctx.setLineDash([4, 4]);
      else ctx.setLineDash([]);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    if (showCorridor) {
      ctx.beginPath();
      ctx.moveTo(xOf(0), yOf(points[0]!.valueUsdFloor));
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(xOf(i), yOf(points[i]!.valueUsdFloor));
      }
      for (let i = points.length - 1; i >= 0; i--) {
        ctx.lineTo(xOf(i), yOf(points[i]!.valueUsdCeiling));
      }
      ctx.closePath();
      ctx.fillStyle = COLOR.corridor;
      ctx.fill();

      drawLine(
        points.map((p) => p.valueUsdFloor),
        COLOR.floorCeiling,
        1.25,
        true,
      );
      drawLine(
        points.map((p) => p.valueUsdCeiling),
        COLOR.floorCeiling,
        1.25,
        true,
      );
      drawLine(
        points.map((p) => p.valueUsdTrend),
        COLOR.trend,
        1.5,
      );
    }

    const selectedValues = points.map((p) => p.valueUsdSelected);
    ctx.beginPath();
    ctx.moveTo(xOf(0), yOf(selectedValues[0]!));
    for (let i = 1; i < selectedValues.length; i++) {
      ctx.lineTo(xOf(i), yOf(selectedValues[i]!));
    }
    ctx.lineTo(xOf(selectedValues.length - 1), chartBottom);
    ctx.lineTo(xOf(0), chartBottom);
    ctx.closePath();
    ctx.fillStyle = COLOR.selectedFill;
    ctx.fill();

    drawLine(selectedValues, COLOR.selected, 2.5);

    const labelEvery = points.length > 12 ? Math.ceil(points.length / 6) : 1;
    ctx.fillStyle = "rgba(138, 131, 124, 0.95)";
    ctx.font = "10px JetBrains Mono, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    points.forEach((point, index) => {
      if (index % labelEvery !== 0 && index !== points.length - 1) return;
      ctx.fillText(String(point.calendarYear), xOf(index), chartBottom + 6);
    });

    const activeIndex = hoverIndex ?? points.length - 1;
    const cx = xOf(activeIndex);
    const cy = yOf(points[activeIndex]!.valueUsdSelected);
    ctx.strokeStyle = `${COLOR.selected}66`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, chartTop);
    ctx.lineTo(cx, chartBottom);
    ctx.stroke();
    ctx.fillStyle = COLOR.selected;
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fill();
  }, [hoverIndex, points, showCorridor]);

  useEffect(() => {
    drawChart();
    const ro = new ResizeObserver(() => drawChart());
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [drawChart]);

  const indexFromX = (x: number, width: number) => {
    const chartLeft = PAD.left;
    const chartRight = width - PAD.right;
    const w = chartRight - chartLeft;
    const clamped = Math.min(chartRight, Math.max(chartLeft, x));
    const ratio = (clamped - chartLeft) / Math.max(1, w);
    return Math.round(ratio * (points.length - 1));
  };

  const activeIndex = hoverIndex ?? points.length - 1;
  const active = points[activeIndex];

  if (points.length < 2) {
    return (
      <p className="text-sm text-onSurfaceVariant">Not enough data points for a chart.</p>
    );
  }

  return (
    <div className="space-y-3">
      <div ref={containerRef} className="relative w-full rounded-card overflow-hidden">
        <canvas
          ref={canvasRef}
          className="block w-full cursor-crosshair touch-none"
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setHoverIndex(indexFromX(event.clientX - rect.left, rect.width));
          }}
          onPointerLeave={() => setHoverIndex(null)}
        />
      </div>

      {active ? (
        <div className="rounded-card border border-outline bg-bg/50 px-3 py-2 text-xs font-mono text-onSurfaceVariant">
          <p className="font-sans text-sm font-medium text-onSurface">{active.calendarYear}</p>
          <p className="mt-1">
            Selected:{" "}
            <span className="text-onSurface">{formatUsd(active.valueUsdSelected)}</span>
          </p>
          {showCorridor ? (
            <p>
              Floor / trend / ceiling: {formatUsd(active.valueUsdFloor)} ·{" "}
              {formatUsd(active.valueUsdTrend)} · {formatUsd(active.valueUsdCeiling)}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-onSurfaceVariant">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded bg-primary" />
          Selected model
        </span>
        {showCorridor ? (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded bg-onSurfaceVariant/80" />
              Trend
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-4 rounded bg-primary/20" />
              Floor–ceiling band
            </span>
          </>
        ) : null}
        <span className="text-onSurfaceVariant/70">Log-scale USD</span>
      </div>
    </div>
  );
}

export { dedupeRows as dedupeWealthProjectorRows };
