import type { Utxo } from "./appData";
import {
  type GroupPurchaseSlice,
  purchasesByGroupId as buildPurchasesByGroupId,
} from "./purchaseAllocations";
import type { Purchase, PurchaseGroup } from "./appData";

export type PurchasesByGroupId = Map<string, GroupPurchaseSlice[]>;

export function purchasesByGroupId(
  purchases: Purchase[],
  groups: PurchaseGroup[] = [],
): PurchasesByGroupId {
  return buildPurchasesByGroupId(purchases, groups);
}

/** Total USD cost basis for this UTXO's sats (matches Android/Linux). */
export function utxoCostBasisUsdTotal(
  utxo: Utxo,
  byGroup: PurchasesByGroupId,
): number {
  const groupId = utxo.group_id;
  if (groupId) {
    const groupSlices = byGroup.get(groupId);
    if (groupSlices?.length) {
      const groupTotalSats = groupSlices.reduce(
        (sum, slice) => sum + slice.receivedSats,
        0,
      );
      if (groupTotalSats > 0) {
        const groupTotalUsd = groupSlices.reduce(
          (sum, slice) =>
            sum +
            slice.receivedSats * (slice.purchase.btc_price_usd / 100_000_000),
          0,
        );
        const proportional =
          utxo.amount_sats * (groupTotalUsd / groupTotalSats);
        return Math.min(proportional, groupTotalUsd);
      }
    }
  }

  const perBtc = utxo.cost_basis_usd;
  if (perBtc != null && perBtc > 0 && utxo.amount_sats > 0) {
    return (utxo.amount_sats / 100_000_000) * perBtc;
  }
  return 0;
}

/** Weighted average acquisition price in USD per BTC. */
export function utxoCostBasisPerBtc(
  utxo: Utxo,
  byGroup: PurchasesByGroupId,
): number | null {
  const groupId = utxo.group_id;
  if (groupId) {
    const groupSlices = byGroup.get(groupId);
    if (groupSlices?.length) {
      const totalSats = groupSlices.reduce(
        (sum, slice) => sum + slice.receivedSats,
        0,
      );
      if (totalSats > 0) {
        const totalUsd = groupSlices.reduce(
          (sum, slice) =>
            sum +
            slice.receivedSats * (slice.purchase.btc_price_usd / 100_000_000),
          0,
        );
        return (totalUsd / totalSats) * 100_000_000;
      }
    }
  }
  return utxo.cost_basis_usd ?? null;
}

export function parseReceivedAt(value: string | null | undefined): number | null {
  const raw = value?.trim();
  if (!raw) return null;
  const direct = Date.parse(raw);
  if (!Number.isNaN(direct)) return direct;
  if (raw.length >= 10) {
    const dateOnly = raw.slice(0, 10);
    const parsed = Date.parse(`${dateOnly}T00:00:00Z`);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

export function compareUtxosByReceivedDate(
  a: Utxo,
  b: Utxo,
  order: "newest" | "oldest" = "newest",
): number {
  const aTime = parseReceivedAt(a.received_at) ?? 0;
  const bTime = parseReceivedAt(b.received_at) ?? 0;
  if (aTime !== bTime) {
    return order === "newest" ? bTime - aTime : aTime - bTime;
  }
  return a.id.localeCompare(b.id);
}

/** Total USD invested across UTXOs from linked purchase allocations (matches Utxo tab). */
export function investedUsdFromUtxos(
  utxos: Utxo[],
  byGroup: PurchasesByGroupId,
): number {
  return utxos.reduce(
    (sum, utxo) => sum + utxoCostBasisUsdTotal(utxo, byGroup),
    0,
  );
}

/**
 * Purchase slices proportional to each UTXO's share of its group, merged by purchase id.
 * Used for summary return metrics when fund/wallet filters scope holdings.
 */
export function proportionalPurchaseSlicesForUtxos(
  utxos: Utxo[],
  byGroup: PurchasesByGroupId,
): GroupPurchaseSlice[] {
  const aggregated = new Map<string, GroupPurchaseSlice>();

  for (const utxo of utxos) {
    const groupId = utxo.group_id;
    if (!groupId) continue;
    const groupSlices = byGroup.get(groupId);
    if (!groupSlices?.length) continue;

    const groupTotalSats = groupSlices.reduce(
      (sum, slice) => sum + slice.receivedSats,
      0,
    );
    if (groupTotalSats <= 0) continue;

    const share = utxo.amount_sats / groupTotalSats;
    for (const slice of groupSlices) {
      const receivedSats = slice.receivedSats * share;
      if (receivedSats <= 0) continue;
      const key = slice.purchase.id;
      const existing = aggregated.get(key);
      if (existing) {
        existing.receivedSats += receivedSats;
        existing.feesSats += slice.feesSats * share;
      } else {
        aggregated.set(key, {
          purchase: slice.purchase,
          receivedSats,
          feesSats: slice.feesSats * share,
          isFallback: slice.isFallback,
          basisUsdTotal:
            slice.basisUsdTotal == null
              ? null
              : slice.basisUsdTotal * share,
        });
      }
    }
  }

  return [...aggregated.values()].filter((slice) => slice.receivedSats > 0);
}

export function investedUsdFromSlices(slices: GroupPurchaseSlice[]): number {
  return slices.reduce(
    (sum, slice) =>
      sum +
      slice.receivedSats * (slice.purchase.btc_price_usd / 100_000_000),
    0,
  );
}

/** Synthetic purchase rows sized to allocated sats (for volume-weighted return metrics). */
export function purchasesFromSlices(slices: GroupPurchaseSlice[]): Purchase[] {
  return slices.map((slice) => ({
    ...slice.purchase,
    btc_amount_sats: Math.round(slice.receivedSats),
  }));
}

/** Summary metrics from purchase lots (matches Android Summary "Current" scope). */
export function summaryPurchaseMetrics(
  purchases: Purchase[],
  utxos: Utxo[],
  groups: PurchaseGroup[] = [],
): {
  investedUsd: number;
  costBasisAvgPerBtc: number | null;
  purchaseCount: number;
  scopedToUtxoGroups: boolean;
} {
  const groupIds = new Set<string>();
  for (const utxo of utxos) {
    if (utxo.group_id) groupIds.add(utxo.group_id);
  }
  const scopedToUtxoGroups = groupIds.size > 0;
  const byGroup = purchasesByGroupId(purchases, groups);
  const inScopePurchaseIds = new Set<string>();
  if (scopedToUtxoGroups) {
    for (const groupId of groupIds) {
      for (const slice of byGroup.get(groupId) ?? []) {
        inScopePurchaseIds.add(slice.purchase.id);
      }
    }
  }

  const inScope = scopedToUtxoGroups
    ? purchases.filter((purchase) => inScopePurchaseIds.has(purchase.id))
    : purchases;

  const investedUsd = inScope.reduce(
    (sum, purchase) =>
      sum + purchase.btc_amount_sats * (purchase.btc_price_usd / 100_000_000),
    0,
  );
  const totalSatsPurchased = inScope.reduce(
    (sum, purchase) => sum + purchase.btc_amount_sats,
    0,
  );
  const costBasisAvgPerBtc =
    totalSatsPurchased > 0
      ? (investedUsd / totalSatsPurchased) * 100_000_000
      : null;

  return {
    investedUsd,
    costBasisAvgPerBtc,
    purchaseCount: inScope.length,
    scopedToUtxoGroups,
  };
}
