/** The parts of Home under the big number. */
import clsx from "clsx";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useBtcUnit } from "../lib/btcUnit";
import { formatCalendarDate, formatUsd } from "../lib/format";
import { compare, type CompareBy, type HeldPart, type HeldTerms, type Holdings } from "../lib/home";
import type { SavingsGoalProgress } from "../lib/savingsGoals";
import type { SummaryFilterState } from "../lib/summaryFilters";
import { DataTable } from "./DataPage";

export function formatPercent(value: number | null): string {
  if (value == null || Number.isNaN(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function Card({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  return (
    <section className="card min-w-0 space-y-4 p-5">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">{title}</h2>
        {about ? <p className="mt-1 text-sm text-onSurfaceVariant">{about}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function MiniMetric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 rounded-card border border-outline bg-bg px-3 py-3">
      <p className="text-xs text-onSurfaceVariant">{label}</p>
      <p className="mt-2 break-words font-semibold text-onSurface">{value}</p>
      {detail ? <p className="mt-1 text-xs text-onSurfaceVariant">{detail}</p> : null}
    </div>
  );
}

function Bar({ share }: { share: number }) {
  return (
    <div className="h-2 overflow-hidden rounded-pill bg-bg">
      <div className="h-full rounded-pill bg-primary" style={{ width: `${Math.min(100, Math.max(0, share * 100))}%` }} />
    </div>
  );
}

export function NeedsAttention({ items }: { items: { text: string; to: string }[] }) {
  if (items.length === 0) return null;
  return (
    <section className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm" aria-labelledby="needs-attention">
      <h2 id="needs-attention" className="font-semibold text-warnDot">
        Needs attention
      </h2>
      <ul className="mt-2 space-y-2">
        {items.map((i) => (
          <li key={i.text} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-onSurface">
            <span className="min-w-0 flex-1 basis-64">{i.text}</span>
            <Link className="shrink-0 text-warnDot underline" to={i.to}>
              Have a look
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function HeldTermsCard({ terms, btcUsd }: { terms: HeldTerms; btcUsd: number | null }) {
  const { formatAmount } = useBtcUnit();
  const { long, short, unknownSats, next } = terms;
  const known = long.sats + short.sats;
  if (known + unknownSats <= 0) return null;
  const detail = (p: HeldPart) => {
    if (btcUsd == null) return `Cost ${formatUsd(p.costUsd)}`;
    const value = (p.sats / 100_000_000) * btcUsd;
    const gain = value - p.costUsd;
    return `Worth ${formatUsd(value)}, ${gain < 0 ? "loss" : "gain"} ${formatUsd(Math.abs(gain))}`;
  };
  return (
    <Card title="Held over a year" about="In the US, a gain on bitcoin held for more than a year is taxed at the lower long-term rate.">
      {known > 0 ? <Bar share={long.sats / known} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <MiniMetric label="Over a year" value={formatAmount(long.sats)} detail={detail(long)} />
        <MiniMetric label="A year or less" value={formatAmount(short.sats)} detail={detail(short)} />
      </div>
      {next ? (
        <p className="text-sm text-onSurface">
          Next: {formatAmount(next.sats)} on {formatCalendarDate(next.date)}.{" "}
          <Link className="text-primary underline" to="/app/home/insights/ltcg-ladder">
            See them all
          </Link>
        </p>
      ) : null}
      {unknownSats > 0 ? <p className="text-sm text-onSurfaceVariant">{formatAmount(unknownSats)} have no purchase recorded, so it isn&apos;t known when they were bought.</p> : null}
    </Card>
  );
}

const BY: { id: CompareBy; label: string; key: keyof SummaryFilterState }[] = [
  { id: "wallet", label: "Wallet", key: "walletId" },
  { id: "fund", label: "Fund", key: "fundId" },
  { id: "year", label: "Year bought", key: "year" },
];

export function CompareCard({ holdings, filters, btcUsd, onFilter }: { holdings: Holdings; filters: SummaryFilterState; btcUsd: number | null; onFilter: (f: SummaryFilterState) => void }) {
  const { formatAmount } = useBtcUnit();
  const [by, setBy] = useState<CompareBy>("wallet");
  const rows = useMemo(() => compare(holdings, by, filters, btcUsd), [holdings, by, filters, btcUsd]);
  const { key } = BY.find((b) => b.id === by)!;
  return (
    <Card title="Compare" about="Press a row to filter the whole page by it, and again to go back.">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Compare by">
        {BY.map((b) => (
          <button key={b.id} type="button" className={clsx("filter-chip", by === b.id && "filter-chip-selected")} aria-pressed={by === b.id} onClick={() => setBy(b.id)}>
            {b.label}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-onSurfaceVariant">No coins in this filter.</p>
      ) : (
        <DataTable columns={[BY.find((b) => b.id === by)!.label, "Cost", "Average price", "Held", "Value", "Gain"]}>
          {rows.map((r) => {
            const picked = r.id !== null && filters[key] === r.id;
            const press = r.id === null ? undefined : () => onFilter({ ...filters, [key]: picked ? null : r.id });
            return (
              <tr key={r.id ?? "none"} className={clsx(press && "cursor-pointer hover:bg-surfaceVariant/60", picked && "bg-primary/15")} onClick={press}>
                <td className="px-4 py-3 text-onSurface">
                  {press ? (
                    <button type="button" className="text-left font-medium" aria-pressed={picked}>
                      {r.label}
                    </button>
                  ) : (
                    r.label
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-onSurface">{formatUsd(r.costUsd > 0 ? r.costUsd : null)}</td>
                <td className="whitespace-nowrap px-4 py-3 text-onSurface">{formatUsd(r.avgUsdPerBtc)}</td>
                <td className="whitespace-nowrap px-4 py-3 text-onSurfaceVariant">
                  {formatAmount(Math.round(r.sats))}
                  <span className="block text-xs">{Math.round(r.share * 100)}%</span>
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-onSurfaceVariant">{formatUsd(r.valueUsd)}</td>
                <td className={clsx("whitespace-nowrap px-4 py-3", r.gainUsd != null && r.gainUsd < 0 ? "text-warnDot" : "text-onSurfaceVariant")}>
                  {formatUsd(r.gainUsd)}
                  {r.gainUsd != null && r.costUsd > 0 ? <span className="block text-xs">{formatPercent((r.gainUsd / r.costUsd) * 100)}</span> : null}
                </td>
              </tr>
            );
          })}
        </DataTable>
      )}
    </Card>
  );
}

export function GoalsCard({ goals }: { goals: SavingsGoalProgress[] }) {
  const { formatAmount } = useBtcUnit();
  if (goals.length === 0) return null;
  return (
    <Card title="Savings goals">
      <ul className="space-y-4">
        {goals.map((g) => (
          <li key={g.goal.id} className="space-y-2 text-sm">
            <div className="flex flex-wrap justify-between gap-x-4 text-onSurface">
              <span className="min-w-0 break-words">
                {g.goal.name} <span className="text-onSurfaceVariant">({g.scopeLabel})</span>
              </span>
              <span>{g.pctComplete == null ? "—" : g.isComplete ? "Reached" : `${Math.floor(g.pctComplete)}%`}</span>
            </div>
            <Bar share={(g.pctComplete ?? 0) / 100} />
            {!g.isComplete && g.pctComplete != null ? (
              <p className="text-xs text-onSurfaceVariant">
                {g.goal.target_unit === "usd" ? formatUsd(g.remainingUsd) : formatAmount(Math.round(g.remainingSats ?? 0))} to go
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <Link className="text-sm text-primary underline" to="/app/home/insights/savings-goals">
        Change goals
      </Link>
    </Card>
  );
}
