/** What Home shows beside the totals: a comparison, how long coins were held, and what needs doing. */
import type { Fund, Purchase, PurchaseGroup, Utxo, Wallet } from "./appData";
import { fundDisplayName, walletDisplayName } from "./appData";
import { purchasesByGroupId, type PurchasesByGroupId } from "./costBasis";
import { formatUtxoPrimaryLabel } from "./format";
import { unassignedPurchases } from "./purchaseAllocations";
import { news, type Watch } from "./server/watch";
import { availableSummaryYears, computeSummaryMetrics, filterUtxosForSummary, type SummaryFilterState } from "./summaryFilters";
import { buildTaxLotsForUtxo, isLongTermOn, type TaxLotSlice } from "./taxLotMath";
import { isPendingUtxo } from "./transferMath";

export type Holdings = { purchases: Purchase[]; purchaseGroups: PurchaseGroup[]; utxos: Utxo[]; wallets: Wallet[]; funds: Fund[] };
export type CompareBy = "wallet" | "fund" | "year";
export type CompareRow = {
  /** What to filter by; null for coins without one. */
  id: string | null;
  label: string;
  sats: number;
  /** Of all the rows, from 0 to 1. */
  share: number;
  costUsd: number;
  avgUsdPerBtc: number | null;
  valueUsd: number | null;
  gainUsd: number | null;
};

const KEY = { wallet: "walletId", fund: "fundId", year: "year" } as const;

/** One row for each wallet, fund or year bought, worked out as the totals are. Its own filter doesn't narrow it. */
export function compare(h: Holdings, by: CompareBy, filters: SummaryFilterState, btcUsd: number | null): CompareRow[] {
  const scope = { ...filters, [KEY[by]]: null };
  const coins = filterUtxosForSummary(h.utxos, scope);
  const figures = (utxos: Utxo[], year: string | null) => {
    const m = computeSummaryMetrics(h.purchases, utxos, { fundId: null, walletId: null, year }, null, h.purchaseGroups);
    return { sats: m.totalSats, costUsd: m.investedUsd };
  };
  let found: { id: string | null; label: string; sats: number; costUsd: number }[];
  if (by === "year") {
    found = availableSummaryYears(h.purchases).map((year) => ({ id: year, label: year, ...figures(coins, year) }));
    const all = figures(coins, null);
    const left = all.sats - found.reduce((n, r) => n + r.sats, 0);
    const cost = all.costUsd - found.reduce((n, r) => n + r.costUsd, 0);
    // Shares of a sat are only rounding.
    if (left >= 1) found.push({ id: null, label: "No purchase recorded", sats: left, costUsd: Math.abs(cost) < 0.005 ? 0 : cost });
  } else {
    const of = (u: Utxo) => (by === "wallet" ? u.wallet_id : u.fund_id) || null;
    const name = (id: string) => (by === "wallet" ? walletDisplayName(id, h.wallets) : fundDisplayName(id, h.funds));
    found = [...new Set(coins.map(of))]
      .map((id) => ({ id, label: id ? name(id) : `No ${by}`, ...figures(coins.filter((u) => of(u) === id), filters.year) }))
      .sort((a, b) => Number(a.id === null) - Number(b.id === null) || b.sats - a.sats);
  }
  const rows = found.filter((r) => r.sats > 0);
  const total = rows.reduce((n, r) => n + r.sats, 0);
  return rows.map((r) => {
    const valueUsd = btcUsd == null ? null : (r.sats / 100_000_000) * btcUsd;
    return { ...r, share: r.sats / total, avgUsdPerBtc: r.costUsd > 0 ? (r.costUsd / r.sats) * 100_000_000 : null, valueUsd, gainUsd: valueUsd == null ? null : valueUsd - r.costUsd };
  });
}

export type HeldPart = { sats: number; costUsd: number };
export type HeldTerms = { long: HeldPart; short: HeldPart; /** Bought on a day nobody recorded. */ unknownSats: number; next: { date: string; sats: number } | null };

const undated = (lot: TaxLotSlice) => lot.acquiredAt === null || (lot.isFallbackEstimate && lot.basisUsd <= 0);
/** The first day a sale counts as long-term, by the rule the tax files use. */
const longFrom = (lot: TaxLotSlice) => new Date(lot.acquiredAt!.getTime() + 366 * 86_400_000).toISOString().slice(0, 10);

export function heldTerms(h: Holdings, filters: SummaryFilterState, now: Date): HeldTerms {
  const byGroup = purchasesByGroupId(h.purchases, h.purchaseGroups);
  const lots = filterUtxosForSummary(h.utxos, filters).flatMap((u) => buildTaxLotsForUtxo(u, byGroup));
  const out: HeldTerms = { long: { sats: 0, costUsd: 0 }, short: { sats: 0, costUsd: 0 }, unknownSats: 0, next: null };
  for (const lot of lots) {
    if (undated(lot)) {
      if (!filters.year) out.unknownSats += lot.sats;
      continue;
    }
    if (filters.year && !lot.acquiredAt!.toISOString().startsWith(filters.year)) continue;
    const isLong = isLongTermOn(lot.acquiredAt, now);
    const part = isLong ? out.long : out.short;
    part.sats += lot.sats;
    part.costUsd += lot.basisUsd;
    if (isLong) continue;
    const date = longFrom(lot);
    if (!out.next || date < out.next.date) out.next = { date, sats: lot.sats };
    else if (date === out.next.date) out.next.sats += lot.sats;
  }
  return out;
}

/** The part of a coin nobody recorded a purchase or a cost for. It counts as costing nothing. */
export function satsWithoutPurchase(utxo: Utxo, byGroup: PurchasesByGroupId): number {
  return buildTaxLotsForUtxo(utxo, byGroup)
    .filter((l) => l.isFallbackEstimate && l.basisUsd <= 0)
    .reduce((sum, l) => sum + l.sats, 0);
}

/** The coins a link from Home is about, so the coin list can show just those; null for any other address. */
export function coinsToShow(show: string | null, utxos: Utxo[], byGroup: PurchasesByGroupId, watch: Watch | null): { about: string; ids: Set<string> } | null {
  const pick = (about: string, is: (u: Utxo) => boolean) => ({ about, ids: new Set(utxos.filter(is).map((u) => u.id)) });
  if (show === "no-purchase") return pick("coins with sats that have no purchase recorded", (u) => satsWithoutPurchase(u, byGroup) > 0);
  if (show === "no-address") return pick("coins without an address", (u) => watch?.unwatched.includes(u.id) ?? false);
  return null;
}

/** What wants doing, the most pressing first; empty when all is well. */
export function attention(h: Pick<Holdings, "purchases" | "purchaseGroups" | "utxos">, watch: Watch | null, format: (sats: number) => string): { text: string; to: string }[] {
  const [coins, activity, tools] = ["/app/utxos", "/app/utxos/activity", "/app/utxos/tools"];
  const n = (count: number, one: string, many: string) => `${count} coin${count === 1 ? ` ${one}` : `s ${many}`}`;
  const byGroup = purchasesByGroupId(h.purchases, h.purchaseGroups);
  const out: { text: string; to: string }[] = [];
  const said = news(watch);
  if (said) out.push({ text: said, to: activity });
  const held = new Set(h.utxos.map((u) => u.id));
  const odd = watch?.on ? watch.coins.filter((m) => held.has(m.utxo_id) && m.state !== "ok" && m.state !== "moved").length : 0;
  if (odd) out.push({ text: `${n(odd, "doesn't", "don't")} match the blockchain.`, to: activity });
  const free = unassignedPurchases(h.purchases, h.purchaseGroups).reduce((sum, p) => sum + p.unassignedSats, 0);
  if (free) out.push({ text: `${format(free)} you bought aren't in a coin yet, so they aren't counted here.`, to: coins });
  const bare = h.utxos.filter((u) => satsWithoutPurchase(u, byGroup) > 0);
  if (bare.length) {
    const missing = bare.reduce((sum, u) => sum + satsWithoutPurchase(u, byGroup), 0);
    const who = bare.length === 1 ? `${formatUtxoPrimaryLabel(bare[0])} has` : `${bare.length} coins have`;
    out.push({ text: `${who} ${format(missing)} with no purchase recorded. They count as costing nothing, so selling them would be all gain.`, to: `${coins}?show=no-purchase` });
  }
  const unproven = h.utxos.filter(isPendingUtxo).length;
  if (unproven) out.push({ text: `${n(unproven, "has", "have")} no transaction id, the proof an audit asks for.`, to: tools });
  const blind = watch?.on ? watch.unwatched.filter((id) => held.has(id)).length : 0;
  if (blind) out.push({ text: `${n(blind, "has", "have")} no address, so ${blind === 1 ? "it can't" : "they can't"} be watched.`, to: `${coins}?show=no-address` });
  return out;
}
