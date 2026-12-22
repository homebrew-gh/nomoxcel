import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatUsd } from "../lib/format";
import type { BtcLoanScheduleRow } from "../lib/btcLoanCalculator";

const CHART_HEIGHT = 240;
const PAD = { top: 16, right: 12, bottom: 32, left: 56 };

const COLOR = {
  spot: "rgba(138, 131, 124, 0.55)",
  marginCall: "#FBC02D",
  liquidation: "#E53935",
  debt: "#F7931A",
  grid: "rgba(58, 53, 48, 0.35)",
};

function formatUsdCompact(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(0)}k`;
  return `$${Math.round(usd)}`;
}

type BtcLoanThresholdChartProps = {
  rows: BtcLoanScheduleRow[];
  spotBtcUsd: number;
};

export function BtcLoanThresholdChart({ rows, spotBtcUsd }: BtcLoanThresholdChartProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const points = useMemo(
    () => rows.filter((row) => row.marginCallPriceUsd != null && row.liquidationPriceUsd != null),
    [rows],
  );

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

    const allPrices = points.flatMap((p) => [
      p.marginCallPriceUsd!,
      p.liquidationPriceUsd!,
      spotBtcUsd,
    ]);
    const minP = Math.min(...allPrices) * 0.92;
    const maxP = Math.max(...allPrices) * 1.05;

    const xOf = (index: number) =>
      chartLeft + (index / Math.max(1, points.length - 1)) * w;
    const yOf = (price: number) =>
      chartBottom - ((price - minP) / Math.max(1e-6, maxP - minP)) * h;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(30, 30, 30, 0.45)";
    ctx.fillRect(0, 0, width, height);

    for (let i = 1; i <= 4; i++) {
      const gy = chartTop + (h * i) / 5;
      ctx.strokeStyle = COLOR.grid;
      ctx.beginPath();
      ctx.moveTo(chartLeft, gy);
      ctx.lineTo(chartRight, gy);
      ctx.stroke();
      const price = maxP - ((maxP - minP) * i) / 5;
      ctx.fillStyle = "rgba(138, 131, 124, 0.9)";
      ctx.font = "10px JetBrains Mono, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(formatUsdCompact(price), chartLeft - 6, gy);
    }

    const drawLine = (values: (number | null)[], color: string, lineWidth: number, dashed = false) => {
      ctx.beginPath();
      let started = false;
      values.forEach((value, index) => {
        if (value == null) return;
        const x = xOf(index);
        const y = yOf(value);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      if (dashed) ctx.setLineDash([5, 4]);
      else ctx.setLineDash([]);
      ctx.stroke();
      ctx.setLineDash([]);
    };

    const spotY = yOf(spotBtcUsd);
    ctx.strokeStyle = COLOR.spot;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(chartLeft, spotY);
    ctx.lineTo(chartRight, spotY);
    ctx.stroke();
    ctx.setLineDash([]);

    drawLine(
      points.map((p) => p.marginCallPriceUsd),
      COLOR.marginCall,
      2,
    );
    drawLine(
      points.map((p) => p.liquidationPriceUsd),
      COLOR.liquidation,
      2,
      true,
    );

    ctx.fillStyle = "rgba(138, 131, 124, 0.95)";
    ctx.font = "10px JetBrains Mono, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const labelEvery = points.length > 12 ? Math.ceil(points.length / 6) : 1;
    points.forEach((point, index) => {
      if (index % labelEvery !== 0 && index !== points.length - 1) return;
      ctx.fillText(`M${point.month}`, xOf(index), chartBottom + 6);
    });

    const activeIndex = hoverIndex ?? points.length - 1;
    const cx = xOf(activeIndex);
    ctx.strokeStyle = `${COLOR.debt}66`;
    ctx.beginPath();
    ctx.moveTo(cx, chartTop);
    ctx.lineTo(cx, chartBottom);
    ctx.stroke();
  }, [hoverIndex, points, spotBtcUsd]);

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
    return Math.round(((clamped - chartLeft) / Math.max(1, w)) * (points.length - 1));
  };

  const activeIndex = hoverIndex ?? points.length - 1;
  const active = points[activeIndex];

  if (points.length < 2) {
    return <p className="text-sm text-onSurfaceVariant">Not enough data for chart.</p>;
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
          <p className="font-sans text-sm font-medium text-onSurface">Month {active.month}</p>
          <p className="mt-1">
            Debt: <span className="text-onSurface">{formatUsd(active.outstandingDebtUsd)}</span>
          </p>
          <p>
            Margin call @ {formatUsd(active.marginCallPriceUsd)} (
            {active.priceDropToMarginCallPct != null
              ? `−${active.priceDropToMarginCallPct.toFixed(1)}% from spot`
              : "—"}
            )
          </p>
          <p>
            Liquidation @ {formatUsd(active.liquidationPriceUsd)} (
            {active.priceDropToLiquidationPct != null
              ? `−${active.priceDropToLiquidationPct.toFixed(1)}% from spot`
              : "—"}
            )
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-onSurfaceVariant">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded bg-warnDot" />
          Margin call price
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded border border-error bg-error/30" />
          Liquidation price
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0 w-4 border-t border-dashed border-onSurfaceVariant/60" />
          Spot (today)
        </span>
      </div>
    </div>
  );
}
