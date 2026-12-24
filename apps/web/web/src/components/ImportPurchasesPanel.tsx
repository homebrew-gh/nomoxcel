import { useMemo, useState } from "react";
import { formatCalendarDate, formatUsd } from "../lib/format";
import { useBtcUnit } from "../lib/btcUnit";
import {
  downloadSamplePurchaseCsv,
  parsePurchaseCsv,
  purchaseCsvFormatInstructions,
  PURCHASE_CSV_SAMPLE,
  type ParsedPurchaseImportRow,
} from "../lib/purchaseCsvImport";

export function ImportPurchasesPanel({
  onClose,
  onSubmit,
  busy,
}: {
  onClose: () => void;
  onSubmit: (
    rows: {
      exchange: string;
      purchaseDate: string;
      btcAmountSats: number;
      btcPriceUsd: number;
      referenceNumber?: string | null;
    }[],
  ) => Promise<void>;
  busy: boolean;
}) {
  const { formatAmount } = useBtcUnit();
  const [fileName, setFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedRows, setParsedRows] = useState<ParsedPurchaseImportRow[] | null>(null);
  const [skippedEmptyRows, setSkippedEmptyRows] = useState(0);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const previewRows = useMemo(
    () => (parsedRows ? parsedRows.slice(0, 8) : []),
    [parsedRows],
  );

  const onFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    setParseError(null);
    setSuccessMessage(null);
    setParsedRows(null);
    setSkippedEmptyRows(0);

    const file = event.target.files?.[0];
    if (!file) {
      setFileName(null);
      return;
    }

    setFileName(file.name);
    try {
      const text = await file.text();
      const result = parsePurchaseCsv(text);
      if (!result.ok) {
        setParseError(result.error);
        return;
      }
      setParsedRows(result.rows);
      setSkippedEmptyRows(result.skippedEmptyRows);
    } catch {
      setParseError("Could not read the selected file.");
    } finally {
      event.target.value = "";
    }
  };

  const onImport = async () => {
    if (!parsedRows?.length) return;
    setParseError(null);
    setSuccessMessage(null);
    try {
      await onSubmit(
        parsedRows.map((row) => ({
          exchange: row.exchange,
          purchaseDate: row.purchaseDate,
          btcAmountSats: row.btcAmountSats,
          btcPriceUsd: row.btcPriceUsd,
          referenceNumber: row.referenceNumber,
        })),
      );
      setSuccessMessage(`Imported ${parsedRows.length} purchase lot(s) to your server.`);
      setParsedRows(null);
      setFileName(null);
    } catch {
      // syncError shown by parent
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-card border border-outline bg-bg/50 px-4 py-3 text-sm space-y-2">
        <p className="font-medium text-onSurface">How to prepare your spreadsheet</p>
        <ul className="list-disc pl-5 text-onSurfaceVariant space-y-1">
          {purchaseCsvFormatInstructions().map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>

      <div>
        <p className="label mb-2">Example headers (first row of your CSV)</p>
        <pre className="overflow-x-auto rounded-card border border-outline bg-surface px-3 py-2 text-xs font-mono text-onSurface">
          {PURCHASE_CSV_SAMPLE.split("\n")[0]}
        </pre>
        <p className="mt-2 text-xs text-onSurfaceVariant">
          Use <span className="font-mono">sats</span> for whole satoshis (matches the Linux app), or{" "}
          <span className="font-mono">btc</span> for decimal bitcoin (e.g.{" "}
          <span className="font-mono">0.01</span>).
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn-ghost text-sm"
            onClick={() => downloadSamplePurchaseCsv("sats")}
          >
            Download sats example
          </button>
          <button
            type="button"
            className="btn-ghost text-sm"
            onClick={() => downloadSamplePurchaseCsv("btc")}
          >
            Download btc example
          </button>
        </div>
      </div>

      <label className="block">
        <span className="label">CSV file</span>
        <input
          className="input file:mr-3 file:rounded-pill file:border-0 file:bg-primary file:px-3 file:py-1 file:text-sm file:text-onPrimary"
          type="file"
          accept=".csv,text/csv,text/plain"
          disabled={busy}
          onChange={(event) => void onFileChange(event)}
        />
        {fileName ? (
          <p className="mt-1 text-xs text-onSurfaceVariant">Selected: {fileName}</p>
        ) : null}
      </label>

      {parseError ? <p className="text-sm text-error">{parseError}</p> : null}
      {successMessage ? <p className="text-sm text-successDot">{successMessage}</p> : null}

      {parsedRows && parsedRows.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm text-onSurface">
            Ready to import <strong>{parsedRows.length}</strong> lot
            {parsedRows.length === 1 ? "" : "s"}
            {skippedEmptyRows > 0 ? ` (${skippedEmptyRows} blank row(s) skipped)` : ""}.
          </p>
          <div className="overflow-x-auto rounded-card border border-outline">
            <table className="w-full min-w-[36rem] text-left text-xs font-mono">
              <thead className="bg-surfaceVariant text-onSurfaceVariant">
                <tr>
                  <th className="px-3 py-2 font-sans font-medium">Exchange</th>
                  <th className="px-3 py-2 font-sans font-medium">Date</th>
                  <th className="px-3 py-2">Sats</th>
                  <th className="px-3 py-2">Price</th>
                  <th className="px-3 py-2 font-sans font-medium">Reference</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline bg-surface text-onSurface">
                {previewRows.map((row) => (
                  <tr key={`${row.rowNumber}-${row.exchange}-${row.purchaseDate}`}>
                    <td className="px-3 py-2 font-sans">{row.exchange}</td>
                    <td className="px-3 py-2">{formatCalendarDate(row.purchaseDate)}</td>
                    <td className="px-3 py-2">{formatAmount(row.btcAmountSats)}</td>
                    <td className="px-3 py-2">{formatUsd(row.btcPriceUsd)}</td>
                    <td className="px-3 py-2 font-sans">{row.referenceNumber ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {parsedRows.length > previewRows.length ? (
            <p className="text-xs text-onSurfaceVariant">
              Previewing first {previewRows.length} of {parsedRows.length} rows.
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          {successMessage ? "Done" : "Cancel"}
        </button>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || !parsedRows?.length}
          onClick={() => void onImport()}
        >
          {busy ? "Importing…" : `Import ${parsedRows?.length ?? 0} purchase(s)`}
        </button>
      </div>
    </div>
  );
}
