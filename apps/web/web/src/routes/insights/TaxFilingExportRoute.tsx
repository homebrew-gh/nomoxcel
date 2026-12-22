import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { DataPage, MetricCard } from "../../components/DataPage";
import { useBtcUnit } from "../../lib/btcUnit";
import { formatUsd } from "../../lib/format";
import {
  availableTaxYears,
  downloadTextFile,
  form8949Csv,
  runTaxFilingExport,
  scheduleDSummaryCsv,
  turbotaxCapitalGainsCsv,
  type TaxFilingExportResult,
} from "../../lib/taxFilingExport";
import { useRelayData } from "../../lib/useRelayData";

export function TaxFilingExportRoute() {
  const { spends, utxos, purchases, purchaseGroups, transfers, loading } =
    useRelayData();
  const { formatAmount } = useBtcUnit();

  const years = useMemo(() => availableTaxYears(spends), [spends]);
  const [taxYear, setTaxYear] = useState<string>(() => {
    const currentYear = String(new Date().getUTCFullYear());
    return years.includes(currentYear) ? currentYear : years[0] ?? currentYear;
  });

  const result = useMemo(() => {
    if (!taxYear) return null;
    return runTaxFilingExport({
      taxYear,
      spends,
      utxos,
      purchases,
      purchaseGroups,
      transfers,
    });
  }, [purchaseGroups, purchases, spends, taxYear, transfers, utxos]);

  return (
    <DataPage
      eyebrow="Insights"
      title="Tax Filing Export"
      description="Generate Form 8949–style rows and TurboTax-ready CSV from your recorded spends — processed locally, nothing sent to third parties."
      actions={
        <Link to="/app/home/insights" className="btn-ghost text-sm">
          ← All tools
        </Link>
      }
    >
      <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm text-onSurfaceVariant space-y-1">
        <p>
          This export uses spend records you logged when selling BTC (including per-UTXO
          disposals, sale price, fees, and purchase-linked cost basis). All files are built in
          your browser from relay-synced data.
        </p>
        <p>
          Review every row before filing. This is not tax advice and does not replace a CPA for
          complex situations (wash sales, gifts, mining, etc.).
        </p>
      </div>

      <section className="card p-5 space-y-4">
        <label className="block max-w-xs">
          <span className="label">Tax year</span>
          <select
            className="input"
            value={taxYear}
            onChange={(event) => setTaxYear(event.target.value)}
          >
            {years.length === 0 ? (
              <option value={taxYear}>{taxYear} (no spends yet)</option>
            ) : (
              years.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))
            )}
          </select>
        </label>

        {loading ? (
          <p className="text-sm text-onSurfaceVariant">Loading spend records…</p>
        ) : result ? (
          <TaxFilingExportResults result={result} formatAmount={formatAmount} />
        ) : null}
      </section>
    </DataPage>
  );
}

function TaxFilingExportResults({
  result,
  formatAmount,
}: {
  result: TaxFilingExportResult;
  formatAmount: (sats: number) => string;
}) {
  const { summary } = result;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCard
          label="Spends in year"
          value={String(result.spendCount)}
          detail={`${summary.rowCount} Form 8949 row(s)`}
        />
        <MetricCard
          label="Short-term gain"
          value={formatUsd(summary.shortTermGainUsd)}
          detail={`${summary.shortTermRowCount} row(s)`}
          tone={summary.shortTermGainUsd >= 0 ? "default" : "warn"}
        />
        <MetricCard
          label="Long-term gain"
          value={formatUsd(summary.longTermGainUsd)}
          detail={`${summary.longTermRowCount} row(s)`}
          tone={summary.longTermGainUsd >= 0 ? "success" : "warn"}
        />
        <MetricCard
          label="Total proceeds"
          value={formatUsd(summary.totalProceedsUsd)}
          detail={`Basis ${formatUsd(summary.totalBasisUsd)}`}
          tone="primary"
        />
      </div>

      {result.warnings.length > 0 ? (
        <div className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-onSurface space-y-1">
          {result.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      {result.rows.length > 0 ? (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                downloadTextFile(
                  `form-8949-${result.taxYear}.csv`,
                  form8949Csv(result.rows),
                  "text/csv;charset=utf-8",
                )
              }
            >
              Download Form 8949 CSV
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                downloadTextFile(
                  `turbotax-capital-gains-${result.taxYear}.csv`,
                  turbotaxCapitalGainsCsv(result.rows),
                  "text/csv;charset=utf-8",
                )
              }
            >
              Download TurboTax CSV
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                downloadTextFile(
                  `schedule-d-summary-${result.taxYear}.csv`,
                  scheduleDSummaryCsv(summary, result.taxYear),
                  "text/csv;charset=utf-8",
                )
              }
            >
              Download Schedule D summary
            </button>
          </div>

          <div className="overflow-x-auto rounded-card border border-outline">
            <table className="w-full min-w-[52rem] text-left text-xs font-mono">
              <thead className="bg-surfaceVariant text-onSurfaceVariant">
                <tr>
                  <th className="px-3 py-2 font-sans font-medium">Acquired</th>
                  <th className="px-3 py-2 font-sans font-medium">Sold</th>
                  <th className="px-3 py-2">Proceeds</th>
                  <th className="px-3 py-2">Basis</th>
                  <th className="px-3 py-2">Gain/Loss</th>
                  <th className="px-3 py-2 font-sans font-medium">Term</th>
                  <th className="px-3 py-2 font-sans font-medium">Vendor</th>
                  <th className="px-3 py-2">Sats</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline bg-surface text-onSurface">
                {result.rows.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2">{row.dateAcquiredLabel}</td>
                    <td className="px-3 py-2">{row.dateSoldLabel}</td>
                    <td className="px-3 py-2">{formatUsd(row.proceedsUsd)}</td>
                    <td className="px-3 py-2">{formatUsd(row.costBasisUsd)}</td>
                    <td
                      className={clsx(
                        "px-3 py-2",
                        row.gainLossUsd >= 0 ? "text-successDot" : "text-error",
                      )}
                    >
                      {formatUsd(row.gainLossUsd)}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={clsx(
                          "rounded-pill px-2 py-0.5 text-[10px] font-sans uppercase",
                          row.term === "long_term"
                            ? "bg-successDot/10 text-successDot"
                            : "bg-warnDot/10 text-warnDot",
                        )}
                      >
                        {row.term === "long_term" ? "LTCG" : "STCG"}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-sans">{row.vendor}</td>
                    <td className="px-3 py-2">{formatAmount(row.satsDisposed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm space-y-2">
            <p className="font-medium text-onSurface">TurboTax tips</p>
            <ul className="list-disc pl-5 text-onSurfaceVariant space-y-1">
              <li>
                In TurboTax: <strong>Wages &amp; Income → Investment Income → Stocks,
                Cryptocurrency, Mutual Funds…</strong> → type in yourself / import spreadsheet.
              </li>
              <li>
                Use the <strong>TurboTax CSV</strong> for the simplest column layout, or the
                detailed CSV if your version supports more fields.
              </li>
              <li>
                Rows marked with estimated basis or &quot;Various&quot; acquisition dates should
                be reviewed against exchange statements.
              </li>
            </ul>
          </div>
        </>
      ) : (
        <p className="text-sm text-onSurfaceVariant">
          No exportable rows for {result.taxYear}. Record spends when you sell BTC (Android or
          Linux clients support per-UTXO disposal detail).
        </p>
      )}
    </div>
  );
}
