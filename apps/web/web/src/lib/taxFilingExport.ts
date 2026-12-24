import type {
  DisposalLotSnapshot,
  Purchase,
  PurchaseGroup,
  Spend,
  Transfer,
  Utxo,
} from "./appData";
import { purchasesByGroupId, type PurchasesByGroupId } from "./costBasis";
import {
  parseTaxDateToInstant,
  selectDispositionSlicesTaxOptimal,
  type TaxTerm,
} from "./taxLotMath";

const SATS_PER_BTC = 100_000_000;

export type Form8949Row = {
  id: string;
  description: string;
  dateAcquired: Date | null;
  dateAcquiredLabel: string;
  dateSold: Date | null;
  dateSoldLabel: string;
  proceedsUsd: number;
  costBasisUsd: number;
  gainLossUsd: number;
  term: TaxTerm;
  termLabel: string;
  vendor: string;
  referenceNumber: string | null;
  spendId: string;
  utxoId: string;
  satsDisposed: number;
  isFallbackEstimate: boolean;
  missingAcquisitionDate: boolean;
};

export type TaxFilingSummary = {
  shortTermProceedsUsd: number;
  shortTermBasisUsd: number;
  shortTermGainUsd: number;
  longTermProceedsUsd: number;
  longTermBasisUsd: number;
  longTermGainUsd: number;
  totalProceedsUsd: number;
  totalBasisUsd: number;
  totalGainUsd: number;
  rowCount: number;
  shortTermRowCount: number;
  longTermRowCount: number;
};

export type TaxFilingExportResult = {
  taxYear: string;
  rows: Form8949Row[];
  summary: TaxFilingSummary;
  warnings: string[];
  legacySpendCount: number;
  spendCount: number;
};

function parseUtxoOutpointFromId(utxoId: string): { txid: string; vout: number } {
  const index = utxoId.lastIndexOf("#");
  if (index <= 0 || index >= utxoId.length - 1) {
    return { txid: "pending", vout: 0 };
  }
  const txid = utxoId.slice(0, index);
  const vout = Number.parseInt(utxoId.slice(index + 1), 10);
  return { txid, vout: Number.isFinite(vout) ? vout : 0 };
}

/**
 * The transaction and output a sold coin was, for the proof that goes with a tax return. The
 * server knows coins by an id of its own, so it comes from the sale's own record.
 */
function outpointName(spend: Spend, utxoId: string): string {
  const coin = spend.source_snapshots?.find((source) => source.utxo.id === utxoId)?.utxo;
  return coin && coin.txid !== "pending" ? `${coin.txid}#${coin.vout}` : utxoId;
}

/** Reconstruct UTXO size/metadata at time of sale (before disposal). */
export function utxoAtTimeOfSale(
  utxoId: string,
  satsDisposed: number,
  currentUtxos: Utxo[],
): Utxo {
  const current = currentUtxos.find((utxo) => utxo.id === utxoId);
  if (current) {
    return { ...current, amount_sats: current.amount_sats + satsDisposed };
  }
  const { txid, vout } = parseUtxoOutpointFromId(utxoId);
  return {
    id: utxoId,
    txid,
    vout,
    amount_sats: satsDisposed,
  };
}

function formatDisplayDate(date: Date | null): string {
  if (!date) return "Various";
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function turbotaxDate(date: Date | null): string {
  if (!date) return "Various";
  return new Intl.DateTimeFormat("en-US", {
    month: "2-digit",
    day: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

function spendTaxYear(spend: Spend): string | null {
  const raw = spend.spend_date?.trim();
  if (!raw || raw.length < 4) return null;
  return raw.slice(0, 4);
}

function sliceNetProceeds(
  spend: Spend,
  sliceProceedsUsd: number,
  satsDisposed: number,
): number {
  if (spend.sale_fees_usd == null || spend.total_sats <= 0) return sliceProceedsUsd;
  const feeShare = spend.sale_fees_usd * (satsDisposed / spend.total_sats);
  return sliceProceedsUsd - feeShare;
}

function termLabel(term: TaxTerm): string {
  return term === "long_term" ? "Long-term" : "Short-term";
}

function rowsForSpend(
  spend: Spend,
  currentUtxos: Utxo[],
  purchasesByGroup: PurchasesByGroupId,
  transfers: Transfer[],
): Form8949Row[] {
  const disposals = spend.utxo_disposals;
  if (!disposals?.length) return [];

  const saleDate = parseTaxDateToInstant(spend.spend_date) ?? new Date();
  const saleDateLabel = formatDisplayDate(parseTaxDateToInstant(spend.spend_date));
  const rows: Form8949Row[] = [];

  for (const disposal of disposals) {
    if (disposal.sats_disposed <= 0) continue;

    if (disposal.lots?.length) {
      rows.push(
        ...rowsFromSnapshots(spend, disposal.utxo_id, disposal.lots, saleDateLabel),
      );
      continue;
    }

    const utxo = historicalUtxo(
      disposal.utxo_id,
      disposal.sats_disposed,
      currentUtxos,
      transfers,
    );

    const slices = selectDispositionSlicesTaxOptimal(
      [utxo],
      purchasesByGroup,
      disposal.sats_disposed,
      spend.sell_price_usd,
      saleDate,
    );

    if (slices.length === 0) {
      const basisUsd = disposal.cost_basis_usd ?? 0;
      const proceedsUsd = sliceNetProceeds(
        spend,
        disposal.sats_disposed * (spend.sell_price_usd / SATS_PER_BTC),
        disposal.sats_disposed,
      );
      rows.push({
        id: `${spend.id}-${disposal.utxo_id}-fallback`,
        description: "Bitcoin",
        dateAcquired: parseTaxDateToInstant(utxo.received_at),
        dateAcquiredLabel: formatDisplayDate(parseTaxDateToInstant(utxo.received_at)),
        dateSold: parseTaxDateToInstant(spend.spend_date),
        dateSoldLabel: saleDateLabel,
        proceedsUsd,
        costBasisUsd: basisUsd,
        gainLossUsd: proceedsUsd - basisUsd,
        term: "short_term",
        termLabel: "Short-term",
        vendor: spend.exchange_vendor,
        referenceNumber: spend.reference_number ?? null,
        spendId: spend.id,
        utxoId: outpointName(spend, disposal.utxo_id),
        satsDisposed: disposal.sats_disposed,
        isFallbackEstimate: true,
        missingAcquisitionDate: !utxo.received_at && !utxo.group_id,
      });
      continue;
    }

    const computedBasis = slices.reduce((sum, slice) => sum + slice.basisUsd, 0);
    const authoritativeScale =
      disposal.cost_basis_usd != null && computedBasis > 0
        ? disposal.cost_basis_usd / computedBasis
        : 1;
    for (const [index, slice] of slices.entries()) {
      const proceedsUsd = sliceNetProceeds(
        spend,
        slice.proceedsUsd,
        slice.satsDisposed,
      );
      rows.push({
        id: `${spend.id}-${slice.utxoId}-${index}`,
        description: "Bitcoin",
        dateAcquired: slice.acquiredAt,
        dateAcquiredLabel: formatDisplayDate(slice.acquiredAt),
        dateSold: parseTaxDateToInstant(spend.spend_date),
        dateSoldLabel: saleDateLabel,
        proceedsUsd,
        costBasisUsd: slice.basisUsd * authoritativeScale,
        gainLossUsd: proceedsUsd - slice.basisUsd * authoritativeScale,
        term: slice.term,
        termLabel: termLabel(slice.term),
        vendor: spend.exchange_vendor,
        referenceNumber: spend.reference_number ?? null,
        spendId: spend.id,
        utxoId: outpointName(spend, slice.utxoId),
        satsDisposed: slice.satsDisposed,
        isFallbackEstimate: slice.isFallbackEstimate,
        missingAcquisitionDate: slice.acquiredAt == null,
      });
    }
  }

  return rows;
}

function rowsFromSnapshots(
  spend: Spend,
  utxoId: string,
  lots: DisposalLotSnapshot[],
  saleDateLabel: string,
): Form8949Row[] {
  return lots.map((lot, index) => {
    const proceedsUsd = sliceNetProceeds(
      spend,
      lot.sats_disposed * (spend.sell_price_usd / SATS_PER_BTC),
      lot.sats_disposed,
    );
    const acquired = parseTaxDateToInstant(lot.acquired_at);
    const sale = parseTaxDateToInstant(spend.spend_date);
    const term: TaxTerm =
      acquired && sale && sale.getTime() - acquired.getTime() >= 366 * 86_400_000
        ? "long_term"
        : "short_term";
    return {
      id: `${spend.id}-${utxoId}-snapshot-${index}`,
      description: "Bitcoin",
      dateAcquired: acquired,
      dateAcquiredLabel: formatDisplayDate(acquired),
      dateSold: sale,
      dateSoldLabel: saleDateLabel,
      proceedsUsd,
      costBasisUsd: lot.basis_usd,
      gainLossUsd: proceedsUsd - lot.basis_usd,
      term,
      termLabel: termLabel(term),
      vendor: spend.exchange_vendor,
      referenceNumber: spend.reference_number ?? null,
      spendId: spend.id,
      utxoId: outpointName(spend, utxoId),
      satsDisposed: lot.sats_disposed,
      isFallbackEstimate: lot.is_fallback,
      missingAcquisitionDate: acquired == null,
    };
  });
}

function historicalUtxo(
  utxoId: string,
  satsDisposed: number,
  currentUtxos: Utxo[],
  transfers: Transfer[],
): Utxo {
  const current = currentUtxos.find((utxo) => utxo.id === utxoId);
  if (current) return { ...current, amount_sats: current.amount_sats + satsDisposed };
  const destination = transfers
    .flatMap((transfer) =>
      [transfer.destination, transfer.change].filter(
        (output): output is NonNullable<typeof output> => Boolean(output),
      ),
    )
    .find((output) => output.utxo_id === utxoId);
  if (destination) {
    return {
      id: destination.utxo_id,
      txid: destination.txid,
      vout: destination.vout,
      amount_sats: destination.amount_sats,
      group_id: destination.group_id,
      received_at: null,
      cost_basis_usd: null,
    };
  }
  const source = transfers
    .flatMap((transfer) => transfer.sources)
    .find((candidate) => candidate.utxo_id === utxoId);
  if (source) {
    return {
      id: source.utxo_id,
      txid: source.txid,
      vout: source.vout,
      amount_sats: source.amount_sats,
      group_id: source.group_id,
      received_at: source.received_at,
      cost_basis_usd: source.cost_basis_usd,
    };
  }
  return utxoAtTimeOfSale(utxoId, satsDisposed, currentUtxos);
}

function summarizeRows(rows: Form8949Row[]): TaxFilingSummary {
  const short = rows.filter((row) => row.term === "short_term");
  const long = rows.filter((row) => row.term === "long_term");
  const sum = (list: Form8949Row[], key: keyof Form8949Row) =>
    list.reduce((total, row) => total + (row[key] as number), 0);

  return {
    shortTermProceedsUsd: sum(short, "proceedsUsd"),
    shortTermBasisUsd: sum(short, "costBasisUsd"),
    shortTermGainUsd: sum(short, "gainLossUsd"),
    longTermProceedsUsd: sum(long, "proceedsUsd"),
    longTermBasisUsd: sum(long, "costBasisUsd"),
    longTermGainUsd: sum(long, "gainLossUsd"),
    totalProceedsUsd: sum(rows, "proceedsUsd"),
    totalBasisUsd: sum(rows, "costBasisUsd"),
    totalGainUsd: sum(rows, "gainLossUsd"),
    rowCount: rows.length,
    shortTermRowCount: short.length,
    longTermRowCount: long.length,
  };
}

export function availableTaxYears(spends: Spend[]): string[] {
  const years = new Set<string>();
  for (const spend of spends) {
    const year = spendTaxYear(spend);
    if (year) years.add(year);
  }
  return [...years].sort((a, b) => b.localeCompare(a));
}

/** The year to show: the one picked while it has sales, else this year if it has some, else the latest that does. */
export function shownTaxYear(picked: string | null, years: string[], thisYear: string): string {
  if (picked && years.includes(picked)) return picked;
  return years.includes(thisYear) ? thisYear : years[0] ?? thisYear;
}

export function runTaxFilingExport(input: {
  taxYear: string;
  spends: Spend[];
  utxos: Utxo[];
  purchases: Purchase[];
  purchaseGroups: PurchaseGroup[];
  transfers: Transfer[];
}): TaxFilingExportResult {
  const { taxYear, spends, utxos, purchases, purchaseGroups, transfers } = input;
  const historicalGroups = new Map(
    purchaseGroups.map((group) => [group.id, group]),
  );
  for (const transfer of transfers) {
    for (const output of [transfer.destination, transfer.change]) {
      if (!output || historicalGroups.has(output.group_id)) continue;
      historicalGroups.set(output.group_id, {
        id: output.group_id,
        name: "Transferred snapshot",
        purchase_ids: output.allocations
          .map((allocation) => allocation.purchase_id)
          .filter((id): id is string => !!id),
        allocations: output.allocations,
        created_at: transfer.transfer_date,
      });
    }
    for (const source of transfer.sources) {
      if (source.group_snapshot && !historicalGroups.has(source.group_snapshot.id)) {
        historicalGroups.set(source.group_snapshot.id, source.group_snapshot);
      }
    }
  }
  const purchasesByGroup = purchasesByGroupId(
    purchases,
    [...historicalGroups.values()],
  );
  const warnings: string[] = [];

  const yearSpends = spends.filter((spend) => spendTaxYear(spend) === taxYear);
  const legacySpendCount = yearSpends.filter(
    (spend) => !spend.utxo_disposals?.length,
  ).length;

  if (legacySpendCount > 0) {
    warnings.push(
      `${legacySpendCount} spend record(s) in ${taxYear} lack per-UTXO disposal detail and are excluded. Remove and re-record those spends for a complete export.`,
    );
  }

  const rows = yearSpends.flatMap((spend) =>
    rowsForSpend(spend, utxos, purchasesByGroup, transfers),
  );

  const fallbackCount = rows.filter((row) => row.isFallbackEstimate).length;
  if (fallbackCount > 0) {
    warnings.push(
      `${fallbackCount} row(s) use estimated cost basis or acquisition dates. Assign purchase groups to UTXOs before spending for best accuracy.`,
    );
  }

  const missingDateCount = rows.filter((row) => row.missingAcquisitionDate).length;
  if (missingDateCount > 0) {
    warnings.push(
      `${missingDateCount} row(s) are missing acquisition dates — TurboTax may require "Various" or manual review.`,
    );
  }

  if (rows.length === 0 && yearSpends.length === 0) {
    warnings.push(`No spend records found for tax year ${taxYear}.`);
  }

  return {
    taxYear,
    rows,
    summary: summarizeRows(rows),
    warnings,
    legacySpendCount,
    spendCount: yearSpends.length,
  };
}

function csvEscape(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function money(value: number): string {
  return (Math.round(value * 100) / 100).toFixed(2);
}

export function form8949Csv(rows: Form8949Row[]): string {
  const header = [
    "Description",
    "Date Acquired",
    "Date Sold",
    "Proceeds (USD)",
    "Cost Basis (USD)",
    "Gain or Loss (USD)",
    "Term",
    "Vendor",
    "Reference",
    "UTXO ID",
    "Sats Disposed",
    "Estimated Basis",
  ].join(",");

  const lines = rows.map((row) =>
    [
      csvEscape(row.description),
      csvEscape(turbotaxDate(row.dateAcquired)),
      csvEscape(turbotaxDate(row.dateSold)),
      money(row.proceedsUsd),
      money(row.costBasisUsd),
      money(row.gainLossUsd),
      csvEscape(row.termLabel),
      csvEscape(row.vendor),
      csvEscape(row.referenceNumber ?? ""),
      csvEscape(row.utxoId),
      String(row.satsDisposed),
      row.isFallbackEstimate ? "yes" : "no",
    ].join(","),
  );

  return [header, ...lines].join("\n");
}

/** Simplified CSV aligned with common TurboTax manual-entry / spreadsheet import columns. */
export function turbotaxCapitalGainsCsv(rows: Form8949Row[]): string {
  const header = [
    "Description of property",
    "Date acquired (MM/DD/YYYY)",
    "Date sold (MM/DD/YYYY)",
    "Sales price",
    "Cost or other basis",
    "Gain or (loss)",
    "Term",
  ].join(",");

  const lines = rows.map((row) =>
    [
      csvEscape("Bitcoin"),
      csvEscape(turbotaxDate(row.dateAcquired)),
      csvEscape(turbotaxDate(row.dateSold)),
      money(row.proceedsUsd),
      money(row.costBasisUsd),
      money(row.gainLossUsd),
      csvEscape(row.term === "long_term" ? "Long-term" : "Short-term"),
    ].join(","),
  );

  return [header, ...lines].join("\n");
}

export function scheduleDSummaryCsv(summary: TaxFilingSummary, taxYear: string): string {
  const header = "Category,Proceeds (USD),Cost Basis (USD),Gain or Loss (USD),Row Count";
  const lines = [
    `Short-term,${money(summary.shortTermProceedsUsd)},${money(summary.shortTermBasisUsd)},${money(summary.shortTermGainUsd)},${summary.shortTermRowCount}`,
    `Long-term,${money(summary.longTermProceedsUsd)},${money(summary.longTermBasisUsd)},${money(summary.longTermGainUsd)},${summary.longTermRowCount}`,
    `Total,${money(summary.totalProceedsUsd)},${money(summary.totalBasisUsd)},${money(summary.totalGainUsd)},${summary.rowCount}`,
  ];
  return [`Tax Year,${taxYear}`, header, ...lines].join("\n");
}

export function downloadTextFile(filename: string, contents: string, mimeType: string): void {
  const blob = new Blob([contents], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
