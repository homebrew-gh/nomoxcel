import type { Purchase } from "./appData";
import { createPurchase, normalizePurchaseDateInput } from "./relayMutations";

const SATS_PER_BTC = 100_000_000;

export type ParsedPurchaseImportRow = {
  rowNumber: number;
  exchange: string;
  purchaseDate: string;
  btcAmountSats: number;
  btcPriceUsd: number;
  referenceNumber: string | null;
};

export type PurchaseCsvParseResult =
  | {
      ok: true;
      rows: ParsedPurchaseImportRow[];
      skippedEmptyRows: number;
    }
  | {
      ok: false;
      error: string;
    };

export const PURCHASE_CSV_SAMPLE = `exchange,date,sats,price,reference
Swan,2024-01-15,500000,42500.00,ORD-12345
Coinbase,2024-06-01,1000000,67000.50,
River,2024-12-10,250000,98500,ACH-991
`;

export const PURCHASE_CSV_SAMPLE_BTC_COLUMN = `exchange,date,btc,price,reference
Swan,2024-01-15,0.005,42500.00,ORD-12345
Coinbase,2024-06-01,0.01,67000.50,
`;

export function purchaseCsvFormatInstructions(): string[] {
  return [
    "Save your spreadsheet as CSV (UTF-8). The first row must be column headers.",
    "Required columns: exchange (or exchange_name), date (or purchase_date), price (USD per BTC).",
    "Amount: use sats (integer) OR btc (decimal bitcoin, e.g. 0.025). Linux-compatible header btc amount also accepts integer sats.",
    "Optional: reference (or reference_number, ref) for order or transaction IDs.",
    "Dates: YYYY-MM-DD or YYYY/MM/DD. Empty exchange/date rows are skipped.",
    "Imported lots sync to your relay in one batch. Assign them to UTXOs on the UTXO tab afterward.",
  ];
}

function normalizeHeader(header: string): string {
  return header.toLowerCase().trim().replace(/\s+/g, " ");
}

function columnIndex(headers: string[], names: string[]): number | null {
  const normalized = headers.map(normalizeHeader);
  for (const name of names) {
    const target = normalizeHeader(name);
    const index = normalized.findIndex(
      (header) =>
        header === target ||
        header.replace(/ /g, "_") === target.replace(/ /g, "_") ||
        header.replace(/_/g, " ") === target.replace(/_/g, " "),
    );
    if (index >= 0) return index;
  }
  return null;
}

/** Parse a single CSV line respecting quoted fields. */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]!;
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (char === "," && !inQuotes) {
      fields.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  fields.push(current.trim());
  return fields;
}

function parseAmountSats(
  rowNum: number,
  record: string[],
  idxSats: number | null,
  idxBtc: number | null,
  idxLegacyAmount: number | null,
): number | null {
  if (idxSats != null && idxSats < record.length) {
    const raw = record[idxSats]?.replace(/,/g, "").trim();
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`Row ${rowNum}: invalid sats "${raw}"`);
    }
    return parsed;
  }

  if (idxBtc != null && idxBtc < record.length) {
    const raw = record[idxBtc]?.replace(/,/g, "").trim();
    if (!raw) return null;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`Row ${rowNum}: invalid btc amount "${raw}"`);
    }
    return Math.round(parsed * SATS_PER_BTC);
  }

  if (idxLegacyAmount != null && idxLegacyAmount < record.length) {
    const raw = record[idxLegacyAmount]?.replace(/,/g, "").trim();
    if (!raw) return null;
    if (raw.includes(".")) {
      const parsed = Number.parseFloat(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`Row ${rowNum}: invalid amount "${raw}"`);
      }
      return Math.round(parsed * SATS_PER_BTC);
    }
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new Error(`Row ${rowNum}: invalid amount "${raw}"`);
    }
    return parsed;
  }

  return null;
}

export function parsePurchaseCsv(text: string): PurchaseCsvParseResult {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length < 2) {
    return { ok: false, error: "CSV must include a header row and at least one data row." };
  }

  const headers = parseCsvLine(lines[0]!);
  const idxExchange = columnIndex(headers, ["exchange", "exchange_name"]);
  const idxDate = columnIndex(headers, ["date", "purchase_date"]);
  const idxSats = columnIndex(headers, ["sats", "btc_amount_sats"]);
  const idxBtc = columnIndex(headers, ["btc", "amount_btc"]);
  const idxLegacyAmount = columnIndex(headers, ["btc amount", "amount"]);
  const idxPrice = columnIndex(headers, ["price", "btc_price_usd", "price_usd"]);
  const idxRef = columnIndex(headers, ["reference", "reference_number", "ref"]);

  if (idxExchange == null || idxDate == null || idxPrice == null) {
    return {
      ok: false,
      error:
        "Missing required columns. Need exchange, date, and price (USD per BTC). Amount via sats, btc, or btc amount column.",
    };
  }

  if (idxSats == null && idxBtc == null && idxLegacyAmount == null) {
    return {
      ok: false,
      error:
        "Missing amount column. Add sats (integer), btc (decimal), or btc amount (integer sats, Linux-compatible).",
    };
  }

  const rows: ParsedPurchaseImportRow[] = [];
  let skippedEmptyRows = 0;

  for (let lineIndex = 1; lineIndex < lines.length; lineIndex += 1) {
    const rowNum = lineIndex + 1;
    const record = parseCsvLine(lines[lineIndex]!);
    const exchange = record[idxExchange]?.trim() ?? "";
    const dateRaw = record[idxDate]?.trim() ?? "";

    if (!exchange && !dateRaw) {
      skippedEmptyRows += 1;
      continue;
    }
    if (!exchange || !dateRaw) {
      return {
        ok: false,
        error: `Row ${rowNum}: each row needs both exchange and date (or leave both blank to skip).`,
      };
    }

    let sats: number;
    try {
      const parsed = parseAmountSats(rowNum, record, idxSats, idxBtc, idxLegacyAmount);
      if (parsed == null) {
        return { ok: false, error: `Row ${rowNum}: missing amount.` };
      }
      sats = parsed;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : `Row ${rowNum}: invalid amount.`,
      };
    }

    const priceRaw = record[idxPrice]?.replace(/,/g, "").replace(/\$/g, "").trim() ?? "";
    const price = Number.parseFloat(priceRaw);
    if (!Number.isFinite(price) || price < 0) {
      return { ok: false, error: `Row ${rowNum}: invalid price "${priceRaw}".` };
    }

    const normalizedDate = normalizePurchaseDateInput(dateRaw);
    if (!normalizedDate) {
      return {
        ok: false,
        error: `Row ${rowNum}: invalid date "${dateRaw}" (use YYYY-MM-DD).`,
      };
    }

    const reference =
      idxRef != null && idxRef < record.length
        ? record[idxRef]?.trim() || null
        : null;

    rows.push({
      rowNumber: rowNum,
      exchange,
      purchaseDate: normalizedDate,
      btcAmountSats: sats,
      btcPriceUsd: price,
      referenceNumber: reference,
    });
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: "No valid rows found (need exchange and date on each row).",
    };
  }

  return { ok: true, rows, skippedEmptyRows };
}

export function parsedRowsToPurchases(rows: ParsedPurchaseImportRow[]): Purchase[] {
  return rows.map((row) =>
    createPurchase({
      exchange: row.exchange,
      purchaseDate: row.purchaseDate,
      btcAmountSats: row.btcAmountSats,
      btcPriceUsd: row.btcPriceUsd,
      referenceNumber: row.referenceNumber,
    }),
  );
}

export function downloadSamplePurchaseCsv(variant: "sats" | "btc" = "sats"): void {
  const contents = variant === "btc" ? PURCHASE_CSV_SAMPLE_BTC_COLUMN : PURCHASE_CSV_SAMPLE;
  const blob = new Blob([contents], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = variant === "btc" ? "purchase-import-btc-example.csv" : "purchase-import-example.csv";
  anchor.click();
  URL.revokeObjectURL(url);
}
