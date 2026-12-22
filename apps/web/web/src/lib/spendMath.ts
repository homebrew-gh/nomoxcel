import type {
  DisposalLotSnapshot,
  Purchase,
  PurchaseAllocation,
  PurchaseGroup,
  Spend,
  SpendSourceSnapshot,
  Utxo,
  UtxoDisposal,
} from "./appData";
import { purchasesByGroupId } from "./costBasis";
import {
  allocateConstrainedLargestRemainder,
  syncAllPurchaseGroupIds,
} from "./purchaseAllocations";
import { buildTaxLotsForUtxo } from "./taxLotMath";
import { assertFinalizedUtxo } from "./transferMath";

export type RecordSpendInput = {
  disposals: { utxoId: string; satsDisposed: number }[];
  sellPriceUsd: number;
  exchangeVendor: string;
  referenceNumber?: string | null;
  spendDate?: string | null;
  saleFeesUsd?: number | null;
  memo?: string | null;
};

export type RecordSpendResult = {
  spend: Spend;
  nextUtxos: Utxo[];
  nextGroups: PurchaseGroup[];
  nextPurchases: Purchase[];
  nextSpends: Spend[];
};

export function buildSpendDisposals(
  utxos: Utxo[],
  selectedIds: Iterable<string>,
  satsById: Readonly<Record<string, string | number>>,
): RecordSpendInput["disposals"] {
  const selected = new Set(selectedIds);
  return utxos
    .filter((utxo) => selected.has(utxo.id))
    .map((utxo) => {
      assertFinalizedUtxo(utxo, "spend");
      const raw = satsById[utxo.id] ?? utxo.amount_sats;
      const satsDisposed = typeof raw === "number" ? raw : Number(raw.trim());
      if (
        !Number.isSafeInteger(satsDisposed) ||
        satsDisposed < 1 ||
        satsDisposed > utxo.amount_sats
      ) {
        throw new Error(
          `Sats disposed for ${utxo.id} must be between 1 and ${utxo.amount_sats}.`,
        );
      }
      return { utxoId: utxo.id, satsDisposed };
    });
}

export function previewSpendDisposals(
  utxos: Utxo[],
  groups: PurchaseGroup[],
  purchases: Purchase[],
  disposals: RecordSpendInput["disposals"],
  sellPriceUsd: number,
  saleFeesUsd: number,
): { totalSats: number; proceedsUsd: number; basisUsd: number } {
  const byGroup = purchasesByGroupId(purchases, groups);
  let totalSats = 0;
  let basisUsd = 0;
  for (const disposal of disposals) {
    const utxo = utxos.find((candidate) => candidate.id === disposal.utxoId);
    if (!utxo || disposal.satsDisposed <= 0) continue;
    totalSats += disposal.satsDisposed;
    const lots = buildTaxLotsForUtxo(utxo, byGroup);
    const shares = allocateConstrainedLargestRemainder(
      lots.map((lot) => lot.sats),
      Math.min(disposal.satsDisposed, utxo.amount_sats),
    );
    basisUsd += lots.reduce(
      (sum, lot, index) =>
        sum + (lot.sats > 0 ? lot.basisUsd * (shares[index] / lot.sats) : 0),
      0,
    );
  }
  return {
    totalSats,
    proceedsUsd:
      totalSats * (Math.max(0, sellPriceUsd) / 100_000_000) -
      Math.max(0, saleFeesUsd),
    basisUsd,
  };
}

export function spendOperationId(input: RecordSpendInput): string {
  const disposals = [...input.disposals]
    .sort((a, b) => a.utxoId.localeCompare(b.utxoId))
    .map((row) => `${row.utxoId}:${row.satsDisposed}`)
    .join(",");
  return deterministicId(
    [
      disposals,
      input.sellPriceUsd,
      input.exchangeVendor.trim(),
      input.referenceNumber?.trim() ?? "",
      input.spendDate?.trim() ?? "",
      input.saleFeesUsd ?? "",
      input.memo?.trim() ?? "",
    ].join("|"),
  );
}

export function buildRecordSpendResult(
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  currentSpends: Spend[],
  input: RecordSpendInput,
): RecordSpendResult {
  validateInput(input);
  const ids = input.disposals.map((disposal) => disposal.utxoId);
  if (new Set(ids).size !== ids.length) {
    throw new Error("Each disposed UTXO must be unique");
  }

  const byGroup = purchasesByGroupId(currentPurchases, currentGroups);
  const sources: SpendSourceSnapshot[] = [];
  const enriched: UtxoDisposal[] = input.disposals.map((disposal) => {
    const utxo = currentUtxos.find((row) => row.id === disposal.utxoId);
    if (!utxo) throw new Error(`Unknown UTXO: ${disposal.utxoId}`);
    assertFinalizedUtxo(utxo, "spend");
    if (
      !Number.isSafeInteger(disposal.satsDisposed) ||
      disposal.satsDisposed <= 0 ||
      disposal.satsDisposed > utxo.amount_sats
    ) {
      throw new Error(`Invalid sats disposed for ${utxo.id}`);
    }
    const group = utxo.group_id
      ? currentGroups.find((candidate) => candidate.id === utxo.group_id) ?? null
      : null;
    if (utxo.group_id && !group) {
      throw new Error(`Purchase group ${utxo.group_id} not found for ${utxo.id}`);
    }
    const lots = buildTaxLotsForUtxo(utxo, byGroup);
    sources.push({
      utxo: structuredClone(utxo),
      group_snapshot: group
        ? snapshotSpendGroup(group, utxo, lots)
        : null,
    });
    const lotShares = allocateConstrainedLargestRemainder(
      lots.map((lot) => lot.sats),
      disposal.satsDisposed,
      lots.map(
        (lot, index) =>
          `${lot.purchaseId ?? "fallback"}:${lot.acquiredAt?.toISOString() ?? ""}:${index}`,
      ),
    );
    const snapshots: DisposalLotSnapshot[] = lots.flatMap((lot, index) => {
      const satsDisposed = lotShares[index];
      if (satsDisposed <= 0) return [];
      return [{
        purchase_id: lot.purchaseId,
        acquired_at: lot.acquiredAt?.toISOString() ?? null,
        sats_disposed: satsDisposed,
        basis_usd: lot.sats > 0 ? lot.basisUsd * (satsDisposed / lot.sats) : 0,
        is_fallback: lot.isFallbackEstimate,
      }];
    });
    return {
      utxo_id: utxo.id,
      sats_disposed: disposal.satsDisposed,
      cost_basis_usd: snapshots.reduce((sum, lot) => sum + lot.basis_usd, 0),
      lots: snapshots,
    };
  });

  const totalSats = enriched.reduce((sum, disposal) => sum + disposal.sats_disposed, 0);
  if (!Number.isSafeInteger(totalSats)) throw new Error("Disposed sats exceed safe range");
  const operationId = spendOperationId(input);
  const spend: Spend = {
    id: `spend-${operationId}`,
    operation_id: operationId,
    status: "committed",
    revision: 1,
    utxo_ids: enriched.map((disposal) => disposal.utxo_id),
    total_sats: totalSats,
    sell_price_usd: input.sellPriceUsd,
    exchange_vendor: input.exchangeVendor.trim(),
    reference_number: input.referenceNumber?.trim() || null,
    spend_date: input.spendDate?.trim() || null,
    sale_fees_usd: input.saleFeesUsd ?? null,
    memo: input.memo?.trim() || null,
    utxo_disposals: enriched,
    source_snapshots: sources,
  };
  return reconcileSpendProjection(
    spend,
    currentUtxos,
    currentGroups,
    currentPurchases,
    currentSpends,
  );
}

function snapshotSpendGroup(
  group: PurchaseGroup,
  utxo: Utxo,
  lots: ReturnType<typeof buildTaxLotsForUtxo>,
): PurchaseGroup {
  const existing = group.allocations?.map((allocation) => ({
    ...allocation,
    fees_sats: allocation.fees_sats ?? 0,
    acquired_at: allocation.acquired_at ?? null,
    basis_usd_total: allocation.basis_usd_total ?? null,
    is_fallback: allocation.is_fallback ?? allocation.purchase_id === null,
  }));
  const allocations =
    existing?.reduce((sum, allocation) => sum + allocation.sats, 0) ===
    utxo.amount_sats
      ? existing
      : lots.map((lot) => ({
          purchase_id: lot.purchaseId,
          sats: lot.sats,
          fees_sats: 0,
          acquired_at: lot.acquiredAt?.toISOString() ?? null,
          basis_usd_total: lot.isFallbackEstimate ? lot.basisUsd : null,
          is_fallback: lot.isFallbackEstimate,
        }));
  return {
    ...structuredClone(group),
    purchase_ids: [
      ...new Set(
        allocations
          .map((allocation) => allocation.purchase_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ],
    allocations,
    created_at:
      group.created_at ?? utxo.received_at ?? "1970-01-01T00:00:00.000Z",
  };
}

export function reconcileSpendProjection(
  spend: Spend,
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  currentSpends: Spend[],
): RecordSpendResult {
  const sources = spend.source_snapshots;
  const disposals = spend.utxo_disposals;
  if (!sources?.length || !disposals?.length) {
    throw new Error(`Spend ${spend.id} lacks reconciliation snapshots`);
  }
  const sourceIds = new Set(sources.map((source) => source.utxo.id));
  const sourceGroupIds = new Set(
    sources
      .map((source) => source.group_snapshot?.id)
      .filter((id): id is string => Boolean(id)),
  );
  const spentGroupIds = new Set(
    sources
      .filter((source) => source.group_snapshot)
      .map((source) => spendGroupId(spend.id, source.utxo.id)),
  );
  const disposalById = new Map(disposals.map((disposal) => [disposal.utxo_id, disposal]));
  const projectedUtxos = [...currentUtxos.filter((utxo) => !sourceIds.has(utxo.id))];
  const projectedGroups = [
    ...currentGroups.filter(
      (group) =>
        !sourceGroupIds.has(group.id) && !spentGroupIds.has(group.id),
    ),
  ];

  for (const source of sources) {
    const disposal = disposalById.get(source.utxo.id);
    if (!disposal) throw new Error(`Missing disposal for ${source.utxo.id}`);
    if (disposal.sats_disposed > source.utxo.amount_sats) {
      throw new Error(`Spend ${spend.id} overdraws ${source.utxo.id}`);
    }
    const remaining = source.utxo.amount_sats - disposal.sats_disposed;
    if (source.group_snapshot) {
      const split = splitDisposedGroup(
        source.group_snapshot,
        disposal.lots ?? [],
        remaining,
        spendGroupId(spend.id, source.utxo.id),
      );
      if (split.remaining) projectedGroups.push(split.remaining);
      projectedGroups.push(split.disposed);
    }
    if (remaining > 0) {
      projectedUtxos.push({ ...structuredClone(source.utxo), amount_sats: remaining });
    }
  }

  const committed: Spend = { ...spend, status: "committed" };
  const nextSpends = upsertSpend(currentSpends, committed);
  const nextPurchases = syncAllPurchaseGroupIds(currentPurchases, projectedGroups);
  return {
    spend: committed,
    nextUtxos: projectedUtxos,
    nextGroups: projectedGroups,
    nextPurchases,
    nextSpends,
  };
}

export function reverseSpendProjection(
  spend: Spend,
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
): {
  nextUtxos: Utxo[];
  nextGroups: PurchaseGroup[];
  nextPurchases: Purchase[];
} {
  const sources = spend.source_snapshots;
  if (!sources?.length) {
    throw new Error(`Spend ${spend.id} lacks source snapshots`);
  }
  const sourceIds = new Set(sources.map((source) => source.utxo.id));
  const groupIds = new Set(
    sources
      .map((source) => source.group_snapshot?.id)
      .filter((id): id is string => Boolean(id)),
  );
  sources.forEach((source) => {
    if (source.group_snapshot) {
      groupIds.add(spendGroupId(spend.id, source.utxo.id));
    }
  });
  const nextUtxos = [
    ...currentUtxos.filter((utxo) => !sourceIds.has(utxo.id)),
    ...sources.map((source) => structuredClone(source.utxo)),
  ];
  const nextGroups = [
    ...currentGroups.filter((group) => !groupIds.has(group.id)),
    ...sources.flatMap((source) =>
      source.group_snapshot ? [structuredClone(source.group_snapshot)] : [],
    ),
  ];
  return {
    nextUtxos,
    nextGroups,
    nextPurchases: syncAllPurchaseGroupIds(currentPurchases, nextGroups),
  };
}

function splitDisposedGroup(
  snapshot: PurchaseGroup,
  disposedLots: DisposalLotSnapshot[],
  expectedRemaining: number,
  disposedGroupId: string,
): { remaining: PurchaseGroup | null; disposed: PurchaseGroup } {
  const allocations = (snapshot.allocations ?? []).map((allocation) => ({
    ...allocation,
  }));
  const disposedAllocations: PurchaseAllocation[] = [];
  for (const lot of disposedLots) {
    let remainingToRemove = lot.sats_disposed;
    for (let index = 0; index < allocations.length && remainingToRemove > 0; index += 1) {
      const allocation = allocations[index];
      if (!allocationMatchesLot(allocation, lot)) continue;
      const remove = Math.min(allocation.sats, remainingToRemove);
      const originalSats = allocation.sats;
      const originalBasis = allocation.basis_usd_total;
      const originalFees = allocation.fees_sats ?? 0;
      disposedAllocations.push({
        ...allocation,
        sats: remove,
        fees_sats: originalFees,
        basis_usd_total:
          allocation.purchase_id === null &&
          originalBasis != null &&
          originalSats > 0
            ? originalBasis * (remove / originalSats)
            : originalBasis ?? null,
      });
      allocation.sats -= remove;
      allocation.fees_sats = 0;
      if (
        allocation.purchase_id === null &&
        allocation.basis_usd_total != null &&
        originalSats > 0
      ) {
        allocation.basis_usd_total *= allocation.sats / originalSats;
      }
      remainingToRemove -= remove;
    }
    if (remainingToRemove !== 0) {
      throw new Error(
        `Disposed lot ${lot.purchase_id ?? "fallback"} is not present in purchase group ${snapshot.id}`,
      );
    }
  }
  const remainingAllocations = allocations.filter((allocation) => allocation.sats > 0);
  const total = remainingAllocations.reduce((sum, allocation) => sum + allocation.sats, 0);
  if (total !== expectedRemaining) {
    throw new Error(
      `Remaining purchase-group lots ${total} do not match UTXO remainder ${expectedRemaining}`,
    );
  }
  const remaining =
    expectedRemaining > 0
      ? {
          ...structuredClone(snapshot),
          purchase_ids: purchaseIdsForAllocations(remainingAllocations),
          allocations: remainingAllocations,
        }
      : null;
  return {
    remaining,
    disposed: {
      id: disposedGroupId,
      name: "Disposed",
      purchase_ids: purchaseIdsForAllocations(disposedAllocations),
      allocations: disposedAllocations,
      created_at: snapshot.created_at,
    },
  };
}

function purchaseIdsForAllocations(
  allocations: PurchaseAllocation[],
): string[] {
  return [
    ...new Set(
      allocations
        .map((allocation) => allocation.purchase_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
}

function spendGroupId(spendId: string, utxoId: string): string {
  return `${spendId}:disposed:${deterministicId(utxoId)}`;
}

function allocationMatchesLot(
  allocation: PurchaseAllocation,
  lot: DisposalLotSnapshot,
): boolean {
  if (allocation.purchase_id !== lot.purchase_id) return false;
  if (lot.purchase_id !== null) return true;
  const allocationDate = normalizeDate(allocation.acquired_at);
  return (
    Boolean(allocation.is_fallback) === lot.is_fallback &&
    allocationDate === normalizeDate(lot.acquired_at)
  );
}

function normalizeDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Date(time).toISOString();
}

function validateInput(input: RecordSpendInput): void {
  if (input.disposals.length === 0) {
    throw new Error("Select at least one UTXO to dispose");
  }
  if (!Number.isFinite(input.sellPriceUsd) || input.sellPriceUsd < 0) {
    throw new Error("Sell price must be a nonnegative number");
  }
  if (
    input.saleFeesUsd != null &&
    (!Number.isFinite(input.saleFeesUsd) || input.saleFeesUsd < 0)
  ) {
    throw new Error("Sale fees must be a nonnegative number");
  }
  if (!input.exchangeVendor.trim()) throw new Error("Exchange or vendor is required");
  if (input.spendDate && Number.isNaN(Date.parse(input.spendDate))) {
    throw new Error("Spend date must be valid");
  }
}

export function upsertSpend(spends: Spend[], spend: Spend): Spend[] {
  const index = spends.findIndex((item) => item.id === spend.id);
  if (index < 0) return [...spends, spend];
  const next = [...spends];
  next[index] = spend;
  return next;
}

function deterministicId(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    first = Math.imul(first ^ value.charCodeAt(index), 0x01000193);
    second = Math.imul(second ^ value.charCodeAt(index), 0x85ebca6b);
  }
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}
