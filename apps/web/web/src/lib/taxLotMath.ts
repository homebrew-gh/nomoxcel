import type { Utxo } from "./appData";
import {
  utxoCostBasisUsdTotal,
  type PurchasesByGroupId,
} from "./costBasis";

const SATS_PER_BTC = 100_000_000;

export type TaxTerm = "short_term" | "long_term";

export type TaxLotSlice = {
  utxoId: string;
  purchaseId: string | null;
  acquiredAt: Date | null;
  sats: number;
  basisUsd: number;
  isFallbackEstimate: boolean;
};

export type DispositionSlice = {
  utxoId: string;
  purchaseId: string | null;
  acquiredAt: Date | null;
  satsDisposed: number;
  proceedsUsd: number;
  basisUsd: number;
  gainUsd: number;
  term: TaxTerm;
  isFallbackEstimate: boolean;
};

export type NetCapitalGains = {
  taxableShortTermUsd: number;
  taxableLongTermUsd: number;
  netCapitalGainUsd: number;
};

export function parseTaxDateToInstant(raw: string | null | undefined): Date | null {
  const value = raw?.trim();
  if (!value) return null;
  const direct = Date.parse(value);
  if (!Number.isNaN(direct)) return new Date(direct);
  if (value.length >= 10) {
    const parsed = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
    if (!Number.isNaN(parsed)) return new Date(parsed);
  }
  return null;
}

function utcDayNumber(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function isLongTermOn(acquiredAt: Date | null, saleDate: Date): boolean {
  if (!acquiredAt) return false;
  const days = Math.floor((utcDayNumber(saleDate) - utcDayNumber(acquiredAt)) / 86_400_000);
  return days >= 366;
}

function fallbackTaxLot(utxo: Utxo, basisUsd: number): TaxLotSlice {
  return {
    utxoId: utxo.id,
    purchaseId: null,
    acquiredAt: parseTaxDateToInstant(utxo.received_at),
    sats: utxo.amount_sats,
    basisUsd: Number.isFinite(basisUsd) ? Math.max(0, basisUsd) : 0,
    isFallbackEstimate: true,
  };
}

export function buildTaxLotsForUtxo(
  utxo: Utxo,
  purchasesByGroup: PurchasesByGroupId,
): TaxLotSlice[] {
  if (utxo.amount_sats <= 0) return [];

  const groupSlices = utxo.group_id
    ? purchasesByGroup
        .get(utxo.group_id)
        ?.filter((slice) => slice.receivedSats > 0)
        .sort((a, b) => {
          const aTime = parseTaxDateToInstant(a.purchase.purchase_date)?.getTime() ?? 0;
          const bTime = parseTaxDateToInstant(b.purchase.purchase_date)?.getTime() ?? 0;
          if (aTime !== bTime) return aTime - bTime;
          return a.purchase.id.localeCompare(b.purchase.id);
        })
    : undefined;

  if (groupSlices?.length) {
    const totalPurchasedSats = groupSlices.reduce(
      (sum, slice) => sum + slice.receivedSats,
      0,
    );
    if (totalPurchasedSats > 0) {
      const backedSats = Math.min(utxo.amount_sats, totalPurchasedSats);
      const lots: TaxLotSlice[] = [];
      let allocatedSats = 0;
      for (let index = 0; index < groupSlices.length; index += 1) {
        const slice = groupSlices[index];
        const sats =
          index === groupSlices.length - 1
            ? backedSats - allocatedSats
            : Math.floor(
                (backedSats * slice.receivedSats) / totalPurchasedSats,
              );
        if (index !== groupSlices.length - 1) allocatedSats += sats;
        if (sats <= 0) continue;
        lots.push({
          utxoId: utxo.id,
          purchaseId: slice.isFallback ? null : slice.purchase.id,
          acquiredAt: parseTaxDateToInstant(slice.purchase.purchase_date),
          sats,
          basisUsd: slice.isFallback && slice.basisUsdTotal != null
            ? slice.basisUsdTotal * (sats / slice.receivedSats)
            : sats * (slice.purchase.btc_price_usd / SATS_PER_BTC),
          isFallbackEstimate: slice.isFallback,
        });
      }
      const unbackedSats = utxo.amount_sats - backedSats;
      if (unbackedSats > 0) {
        lots.push(
          fallbackTaxLot({ ...utxo, amount_sats: unbackedSats }, 0),
        );
      }
      return lots;
    }
  }

  return [
    fallbackTaxLot(utxo, utxoCostBasisUsdTotal(utxo, purchasesByGroup)),
  ];
}

export function selectDispositionSlicesTaxOptimal(
  utxos: Utxo[],
  purchasesByGroup: PurchasesByGroupId,
  requestedSats: number,
  salePriceUsdPerBtc: number,
  saleDate: Date,
): DispositionSlice[] {
  if (requestedSats <= 0 || salePriceUsdPerBtc <= 0) return [];
  const pricePerSat = salePriceUsdPerBtc / SATS_PER_BTC;
  const lots = utxos
    .flatMap((utxo) => buildTaxLotsForUtxo(utxo, purchasesByGroup))
    .filter((lot) => lot.sats > 0)
    .sort((a, b) => {
      const aLong = isLongTermOn(a.acquiredAt, saleDate) ? 1 : 0;
      const bLong = isLongTermOn(b.acquiredAt, saleDate) ? 1 : 0;
      if (aLong !== bLong) return bLong - aLong;
      const aBasis = a.sats > 0 ? a.basisUsd / a.sats : 0;
      const bBasis = b.sats > 0 ? b.basisUsd / b.sats : 0;
      return bBasis - aBasis;
    });

  const selected: DispositionSlice[] = [];
  let remaining = requestedSats;
  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lot.sats);
    const basisUsed = lot.basisUsd * (take / lot.sats);
    const proceeds = take * pricePerSat;
    const term: TaxTerm = isLongTermOn(lot.acquiredAt, saleDate)
      ? "long_term"
      : "short_term";
    selected.push({
      utxoId: lot.utxoId,
      purchaseId: lot.purchaseId,
      acquiredAt: lot.acquiredAt,
      satsDisposed: take,
      proceedsUsd: proceeds,
      basisUsd: basisUsed,
      gainUsd: proceeds - basisUsed,
      term,
      isFallbackEstimate: lot.isFallbackEstimate,
    });
    remaining -= take;
  }
  return selected;
}

export function netCapitalGains(
  shortTermGainUsd: number,
  longTermGainUsd: number,
): NetCapitalGains {
  const net = shortTermGainUsd + longTermGainUsd;
  if (net <= 0) {
    return { taxableShortTermUsd: 0, taxableLongTermUsd: 0, netCapitalGainUsd: 0 };
  }
  if (shortTermGainUsd >= 0 && longTermGainUsd >= 0) {
    return {
      taxableShortTermUsd: shortTermGainUsd,
      taxableLongTermUsd: longTermGainUsd,
      netCapitalGainUsd: net,
    };
  }
  if (shortTermGainUsd >= 0) {
    return { taxableShortTermUsd: net, taxableLongTermUsd: 0, netCapitalGainUsd: net };
  }
  return { taxableShortTermUsd: 0, taxableLongTermUsd: net, netCapitalGainUsd: net };
}

/** Re-export for callers that only have a purchase list. */
export { purchasesByGroupId } from "./costBasis";
