// Small formatting helpers shared across screens. Mirrors the Android app's
// JetBrains-Mono-rendered figures so the two clients look identical.

const usdFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatUsd(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || Number.isNaN(usd)) return "—";
  return `${usd < 0 ? "-" : ""}$${usdFormat.format(Math.abs(usd))}`;
}

export function formatUsdPerBtc(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || Number.isNaN(usd) || usd <= 0) return "—";
  return `$${usdFormat.format(usd)}/BTC`;
}

export function formatBtcHeader(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || Number.isNaN(usd)) return "BTC —";
  return `BTC ${formatUsd(usd)}`;
}

const satsFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

export function formatSats(sats: number | null | undefined): string {
  if (sats === null || sats === undefined || Number.isNaN(sats)) return "—";
  return `${satsFormat.format(sats)} sats`;
}

export function formatBtcFromSats(sats: number | null | undefined): string {
  if (sats === null || sats === undefined || Number.isNaN(sats)) return "—";
  return `${(sats / 100_000_000).toFixed(8)} BTC`;
}

export type BtcUnit = "btc" | "sats";

export function formatBtcAmount(
  sats: number | null | undefined,
  unit: BtcUnit,
): string {
  return unit === "btc" ? formatBtcFromSats(sats) : formatSats(sats);
}

/** Compact amount for chart tooltips and tight spaces. */
export function formatBtcAmountShort(sats: number, unit: BtcUnit): string {
  if (unit === "btc") {
    if (sats >= 100_000_000) return `${(sats / 100_000_000).toFixed(4)} BTC`;
    return `${(sats / 100_000_000).toFixed(8)} BTC`;
  }
  if (sats >= 1_000_000) return `${(sats / 1_000_000).toFixed(2)}M sats`;
  if (sats >= 10_000) return `${(sats / 1000).toFixed(1)}k sats`;
  return `${satsFormat.format(sats)} sats`;
}

const calendarDateFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "2-digit",
  timeZone: "UTC",
});

/** Calendar dates (purchase, spend, received). Stored as UTC midnight — do not shift to local TZ. */
export function formatCalendarDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value.trim());
  if (Number.isNaN(date.getTime())) return value;
  return calendarDateFormat.format(date);
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).format(date);
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

/** True when the UTXO was created from purchase assignment before a real txid is known. */
export function isPendingUtxo(utxo: { id: string; txid: string }): boolean {
  return utxo.txid === "pending" || utxo.id.startsWith("pending#");
}

/** Shorten a Bitcoin txid for table display. */
export function formatTxidShort(txid: string, edge = 8): string {
  if (txid === "pending") return "Not linked yet";
  if (txid.length <= edge * 2 + 1) return txid;
  return `${txid.slice(0, edge)}…${txid.slice(-edge)}`;
}

/** Human-readable tx output reference (txid + output index). */
export function formatUtxoOutpoint(txid: string, vout: number): string {
  if (txid === "pending") return "Not linked yet";
  return `${formatTxidShort(txid)}:${vout}`;
}

/** Primary row label: user label, then address, then tx output. */
export function formatUtxoPrimaryLabel(utxo: {
  label?: string | null;
  address?: string | null;
  txid: string;
  vout: number;
}): string {
  if (utxo.label?.trim()) return utxo.label.trim();
  if (utxo.address?.trim()) return formatTxidShort(utxo.address.trim(), 10);
  return formatUtxoOutpoint(utxo.txid, utxo.vout);
}
