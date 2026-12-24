import type { Purchase, PurchaseAllocation, PurchaseGroup } from "./appData";
export type { PurchaseAllocation } from "./appData";

export type GroupPurchaseSlice = {
  purchase: Purchase;
  /** Sats received in the linked UTXO from this purchase. */
  receivedSats: number;
  /** Fees attributed to this purchase slice (defaults to 0). */
  feesSats: number;
  isFallback: boolean;
  basisUsdTotal: number | null;
};

export type UnassignedPurchase = {
  purchase: Purchase;
  unassignedSats: number;
};

export type ReceivedAllocationInput = {
  purchaseId: string;
  sats: number;
};

export type GrossAllocationInput = {
  purchaseId: string;
  /** Total sats taken from this purchase (received in UTXO + this purchase's fee share). */
  grossSats: number;
};

/**
 * Split gross sats taken from each purchase into the sats that land in the UTXO
 * (received) and the network fee consumed from that purchase. Fees are split
 * across purchases in proportion to the gross sats taken from each.
 *
 * received = gross − feeShare, so sum(received) = sum(gross) − totalFees, which
 * equals the actual on-chain UTXO amount.
 */
export function splitGrossWithFees(
  gross: GrossAllocationInput[],
  totalFeesSats: number,
): PurchaseAllocation[] {
  const withFees = attributeFeesProportionally(
    gross.map((row) => ({ purchaseId: row.purchaseId, sats: row.grossSats })),
    totalFeesSats,
  );
  return withFees.map((row) => ({
    purchase_id: row.purchase_id,
    sats: Math.max(0, row.sats - (row.fees_sats ?? 0)),
    fees_sats: row.fees_sats ?? 0,
  }));
}

/** Split total fees across purchases in proportion to received sats. */
export function attributeFeesProportionally(
  received: ReceivedAllocationInput[],
  totalFeesSats: number,
): PurchaseAllocation[] {
  const normalized = received
    .map((row) => ({ purchase_id: row.purchaseId, sats: Math.trunc(row.sats) }))
    .filter((row) => row.sats > 0);
  const fees = Math.max(0, Math.trunc(totalFeesSats));
  assertSafeSats(fees, "fees");
  if (normalized.length === 0) return [];
  if (fees === 0) {
    return normalized.map((row) => ({ ...row, fees_sats: 0 }));
  }

  const totalReceived = normalized.reduce((sum, row) => sum + row.sats, 0);
  if (totalReceived <= 0) {
    return normalized.map((row) => ({ ...row, fees_sats: 0 }));
  }

  const shares = allocateConstrainedLargestRemainder(
    normalized.map((row) => row.sats),
    fees,
    normalized.map((row) => row.purchase_id),
  );
  return normalized.map((row, index) => ({ ...row, fees_sats: shares[index] }));
}

export function allocateConstrainedLargestRemainder(
  capacities: number[],
  total: number,
  stableKeys: string[] = capacities.map((_, index) => String(index)),
): number[] {
  if (capacities.length !== stableKeys.length) throw new Error("Allocation key mismatch");
  capacities.forEach((value) => assertSafeSats(value, "capacity"));
  assertSafeSats(total, "allocation total");
  const capacityTotal = capacities.reduce((sum, value) => {
    const next = sum + value;
    assertSafeSats(next, "capacity sum");
    return next;
  }, 0);
  if (total > capacityTotal) throw new Error("Allocation exceeds available sats");
  if (capacityTotal === 0) return capacities.map(() => 0);

  const denominator = BigInt(capacityTotal);
  const totalBig = BigInt(total);
  const shares = capacities.map((capacity) =>
    Number((totalBig * BigInt(capacity)) / denominator),
  );
  let remaining = total - shares.reduce((sum, value) => sum + value, 0);
  const order = capacities
    .map((capacity, index) => ({
      index,
      remainder: (totalBig * BigInt(capacity)) % denominator,
      key: stableKeys[index],
    }))
    .sort(
      (a, b) =>
        (a.remainder === b.remainder
          ? a.key.localeCompare(b.key) || a.index - b.index
          : a.remainder > b.remainder
            ? -1
            : 1),
    );
  for (const row of order) {
    if (remaining === 0) break;
    if (shares[row.index] < capacities[row.index]) {
      shares[row.index] += 1;
      remaining -= 1;
    }
  }
  if (remaining !== 0) throw new Error("Could not allocate sats exactly");
  return shares;
}

export function resolveGroupAllocations(
  group: PurchaseGroup,
  purchasesById: Map<string, Purchase>,
): GroupPurchaseSlice[] {
  if (group.allocations?.length) {
    const slices: GroupPurchaseSlice[] = [];
    for (const allocation of group.allocations) {
      if (allocation.sats <= 0) continue;
      const purchase = allocation.purchase_id
        ? purchasesById.get(allocation.purchase_id)
        : undefined;
      if (purchase) {
        slices.push({
          purchase,
          receivedSats: allocation.sats,
          feesSats: Math.max(0, allocation.fees_sats ?? 0),
          isFallback: false,
          basisUsdTotal: null,
        });
      } else if (allocation.purchase_id === null && allocation.is_fallback) {
        const basis = allocation.basis_usd_total ?? 0;
        slices.push({
          purchase: {
            id: `fallback:${group.id}:${slices.length}`,
            exchange: "Manual basis",
            purchase_date: allocation.acquired_at ?? group.created_at ?? "1970-01-01T00:00:00Z",
            btc_amount_sats: allocation.sats,
            btc_price_usd:
              allocation.sats > 0 ? (basis / allocation.sats) * 100_000_000 : 0,
          },
          receivedSats: allocation.sats,
          feesSats: Math.max(0, allocation.fees_sats ?? 0),
          isFallback: true,
          basisUsdTotal: basis,
        });
      }
    }
    return slices;
  }

  const slices: GroupPurchaseSlice[] = [];
  for (const purchaseId of group.purchase_ids) {
    const purchase = purchasesById.get(purchaseId);
    if (purchase && purchase.btc_amount_sats > 0) {
      slices.push({
        purchase,
        receivedSats: purchase.btc_amount_sats,
        feesSats: 0,
        isFallback: false,
        basisUsdTotal: null,
      });
    }
  }
  return slices;
}

export function consumedSatsForPurchase(
  purchaseId: string,
  groups: PurchaseGroup[],
  purchasesById: Map<string, Purchase>,
): number {
  let total = 0;
  for (const group of groups) {
    for (const slice of resolveGroupAllocations(group, purchasesById)) {
      if (!slice.isFallback && slice.purchase.id === purchaseId) {
        total += slice.receivedSats + slice.feesSats;
      }
    }
  }
  return total;
}

export function unassignedSatsForPurchase(
  purchase: Purchase,
  groups: PurchaseGroup[],
): number {
  const purchasesById = new Map([[purchase.id, purchase]]);
  const consumed = consumedSatsForPurchase(purchase.id, groups, purchasesById);
  if (consumed === 0 && purchase.group_id) {
    return 0;
  }
  return Math.max(
    0,
    purchase.btc_amount_sats - consumed - (purchase.used_elsewhere_sats ?? 0),
  );
}

export function unassignedPurchases(
  purchases: Purchase[],
  groups: PurchaseGroup[],
): UnassignedPurchase[] {
  return purchases
    .map((purchase) => ({
      purchase,
      unassignedSats: unassignedSatsForPurchase(purchase, groups),
    }))
    .filter((entry) => entry.unassignedSats > 0)
    .sort((a, b) => a.purchase.purchase_date.localeCompare(b.purchase.purchase_date));
}

export function purchasesByGroupId(
  purchases: Purchase[],
  groups: PurchaseGroup[] = [],
): Map<string, GroupPurchaseSlice[]> {
  const purchasesById = new Map(purchases.map((purchase) => [purchase.id, purchase]));
  const map = new Map<string, GroupPurchaseSlice[]>();

  for (const group of groups) {
    const slices = resolveGroupAllocations(group, purchasesById);
    if (slices.length > 0) {
      map.set(group.id, slices);
    }
  }

  for (const purchase of purchases) {
    const groupId = purchase.group_id;
    if (!groupId || map.has(groupId)) continue;
    const list = map.get(groupId) ?? [];
    list.push({
      purchase,
      receivedSats: purchase.btc_amount_sats,
      feesSats: 0,
      isFallback: false,
      basisUsdTotal: null,
    });
    map.set(groupId, list);
  }

  return map;
}

export function syncPurchaseGroupId(
  purchase: Purchase,
  groups: PurchaseGroup[],
): Purchase {
  const remaining = unassignedSatsForPurchase(purchase, groups);
  if (remaining > 0) {
    return purchase.group_id == null ? purchase : { ...purchase, group_id: null };
  }

  const purchasesById = new Map([[purchase.id, purchase]]);
  const containingGroups = groups.filter((group) =>
    resolveGroupAllocations(group, purchasesById).some(
      (slice) => !slice.isFallback && slice.purchase.id === purchase.id,
    ),
  );
  const nextGroupId =
    containingGroups.length === 1 ? containingGroups[0].id : null;
  if (purchase.group_id === nextGroupId) return purchase;
  return { ...purchase, group_id: nextGroupId };
}

function assertSafeSats(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a nonnegative safe integer`);
  }
}

export function syncAllPurchaseGroupIds(
  purchases: Purchase[],
  groups: PurchaseGroup[],
): Purchase[] {
  return purchases.map((purchase) => syncPurchaseGroupId(purchase, groups));
}

/** @deprecated Use receivedSats on GroupPurchaseSlice */
export function sliceReceivedSats(slice: GroupPurchaseSlice): number {
  return slice.receivedSats;
}
