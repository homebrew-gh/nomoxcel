import type { Purchase, PurchaseGroup, Spend, Transfer, Utxo, Wallet } from "./appData";
import { D_TAG_PURCHASE_GROUPS, D_TAG_TRANSFERS } from "./appData";
import {
  splitGrossWithFees,
  syncAllPurchaseGroupIds,
  unassignedSatsForPurchase,
} from "./purchaseAllocations";
import {
  publishPurchasesDiff,
  publishReplaceable,
  publishSpendsDiff,
  publishUtxosDiff,
} from "./relayPublish";
import { reverseSpendOnUtxos } from "./spendReverse";
import {
  applyPurchaseDelete,
  applyPurchaseUpdate,
  applySpendDelete,
  applySpendUpdate,
  applyUtxoAdd,
  applyUtxoDelete,
  applyUtxoUpdate,
  emptyPurchasesState,
  emptySpendsState,
  emptyUtxosState,
  redistributePurchases,
  redistributeSpends,
  redistributeUtxos,
} from "./sharding";
import {
  buildTransferResult,
  reconcileTransferProjection,
  reconcileReverseProjection,
  reverseTransfer,
  transferOperationId,
  type ApplyTransferInput,
} from "./transferMath";
import {
  buildRecordSpendResult,
  reconcileSpendProjection,
  reverseSpendProjection,
  spendOperationId,
  upsertSpend,
  type RecordSpendInput,
  type RecordSpendResult,
} from "./spendMath";
export type { RecordSpendInput, RecordSpendResult } from "./spendMath";

export function createPurchase(input: {
  exchange: string;
  purchaseDate: string;
  btcAmountSats: number;
  btcPriceUsd: number;
  referenceNumber?: string | null;
}): Purchase {
  return {
    id: crypto.randomUUID(),
    exchange: input.exchange.trim(),
    purchase_date: input.purchaseDate,
    btc_amount_sats: input.btcAmountSats,
    btc_price_usd: input.btcPriceUsd,
    reference_number: input.referenceNumber?.trim() || null,
    group_id: null,
  };
}

export async function publishAddPurchase(
  currentPurchases: Purchase[],
  purchase: Purchase,
): Promise<void> {
  await publishAddPurchases(currentPurchases, [purchase]);
}

export async function publishAddPurchases(
  currentPurchases: Purchase[],
  newPurchases: Purchase[],
): Promise<void> {
  if (newPurchases.length === 0) return;
  const before = await redistributePurchases(currentPurchases);
  const after = await redistributePurchases([...currentPurchases, ...newPurchases]);
  await publishPurchasesDiff(before, after);
}

export async function publishUpdatePurchase(
  currentPurchases: Purchase[],
  updated: Purchase,
): Promise<void> {
  if (!currentPurchases.some((purchase) => purchase.id === updated.id)) {
    throw new Error(`Purchase ${updated.id} not found`);
  }
  const before = await redistributePurchases(currentPurchases);
  const after = await applyPurchaseUpdate(before, updated);
  await publishPurchasesDiff(before, after);
}

export async function publishDeletePurchase(
  currentPurchases: Purchase[],
  purchaseId: string,
): Promise<void> {
  if (!currentPurchases.some((purchase) => purchase.id === purchaseId)) {
    throw new Error(`Purchase ${purchaseId} not found`);
  }
  const before = await redistributePurchases(currentPurchases);
  const after = await applyPurchaseDelete(before, purchaseId);
  await publishPurchasesDiff(before, after);
}

export type PurchaseAllocationInput = {
  purchaseId: string;
  /** Total sats taken from this purchase (received in UTXO + this purchase's fee share). */
  sats: number;
};

export type AssignPurchasesInput = {
  allocations: PurchaseAllocationInput[];
  /** On-chain UTXO amount = sum of gross allocations − network fees. */
  amountReceivedSats: number;
  feesSats: number;
  address?: string | null;
  label?: string | null;
  receivedAt?: string | null;
  walletId: string;
  fundId?: string | null;
};

export type AssignPurchasesResult = {
  utxo: Utxo;
  group: PurchaseGroup;
  purchases: Purchase[];
};

export function computeAssignPurchasesResult(
  purchases: Purchase[],
  input: AssignPurchasesInput,
  existingGroups: PurchaseGroup[] = [],
): AssignPurchasesResult {
  const normalizedGross = input.allocations
    .map((allocation) => ({
      purchaseId: allocation.purchaseId,
      grossSats: Math.trunc(allocation.sats),
    }))
    .filter((allocation) => allocation.grossSats > 0);

  if (normalizedGross.length === 0) {
    throw new Error("No purchase allocations provided");
  }

  const feesSats = Math.max(0, Math.trunc(input.feesSats));
  const totalGrossSats = normalizedGross.reduce(
    (sum, allocation) => sum + allocation.grossSats,
    0,
  );
  if (feesSats >= totalGrossSats) {
    throw new Error("Network fees must be less than the total sats taken from purchases");
  }

  const utxoAmountSats = totalGrossSats - feesSats;
  if (utxoAmountSats !== Math.trunc(input.amountReceivedSats)) {
    throw new Error(
      "UTXO amount must equal total sats taken from purchases minus network fees",
    );
  }

  const purchasesById = new Map(purchases.map((purchase) => [purchase.id, purchase]));
  const allocationsWithFees = splitGrossWithFees(normalizedGross, feesSats);

  for (const allocation of allocationsWithFees) {
    if (!allocation.purchase_id) {
      throw new Error("Purchase assignment cannot contain fallback lots");
    }
    const purchase = purchasesById.get(allocation.purchase_id);
    if (!purchase) {
      throw new Error(`Purchase ${allocation.purchase_id} not found`);
    }
    const remaining = unassignedSatsForPurchase(purchase, existingGroups);
    const consumed = allocation.sats + (allocation.fees_sats ?? 0);
    if (consumed > remaining) {
      throw new Error(
        `Cannot take ${consumed} sats from ${purchase.exchange}; only ${remaining} unassigned`,
      );
    }
  }

  const totalReceivedSats = utxoAmountSats;
  const totalUsdSpent = allocationsWithFees.reduce((sum, allocation) => {
    if (!allocation.purchase_id) return sum;
    const purchase = purchasesById.get(allocation.purchase_id)!;
    return sum + allocation.sats * (purchase.btc_price_usd / 100_000_000);
  }, 0);
  const costBasisUsdPerBtc =
    totalReceivedSats > 0
      ? (totalUsdSpent / totalReceivedSats) * 100_000_000
      : 0;

  const groupId = crypto.randomUUID();
  const utxoId = `pending#${crypto.randomUUID()}`;
  const timestamp = new Date().toISOString();
  const purchaseIds = [
    ...new Set(
      allocationsWithFees
        .map((allocation) => allocation.purchase_id)
        .filter((id): id is string => !!id),
    ),
  ];

  const group: PurchaseGroup = {
    id: groupId,
    name: "Assigned",
    purchase_ids: purchaseIds,
    allocations: allocationsWithFees,
    created_at: timestamp,
  };

  const utxo: Utxo = {
    id: utxoId,
    txid: "pending",
    vout: 0,
    amount_sats: input.amountReceivedSats,
    label: input.label?.trim() || null,
    wallet_id: input.walletId,
    address: input.address?.trim() || null,
    cost_basis_usd: costBasisUsdPerBtc,
    fees_sats: feesSats,
    group_id: groupId,
    received_at: input.receivedAt?.trim() || null,
    fund_id: input.fundId?.trim() || null,
  };

  const allGroups = [...existingGroups, group];
  const updatedPurchases = syncAllPurchaseGroupIds(purchases, allGroups);

  return { utxo, group, purchases: updatedPurchases };
}

export async function publishAssignPurchasesResult(
  purchases: Purchase[],
  utxos: Utxo[],
  purchaseGroups: PurchaseGroup[],
  result: AssignPurchasesResult,
): Promise<void> {
  const utxosBefore = utxos.length > 0 ? await redistributeUtxos(utxos) : emptyUtxosState();
  const utxosAfter = await applyUtxoAdd(utxosBefore, result.utxo);
  await publishUtxosDiff(utxosBefore, utxosAfter);

  await publishReplaceable(D_TAG_PURCHASE_GROUPS, {
    v: 2,
    updated_at: new Date().toISOString(),
    groups: [...purchaseGroups, result.group],
  });

  const purchasesBefore =
    purchases.length > 0 ? await redistributePurchases(purchases) : emptyPurchasesState();
  const purchasesAfter = await redistributePurchases(result.purchases);
  await publishPurchasesDiff(purchasesBefore, purchasesAfter);
}

export async function publishAssignPurchasesToUtxo(
  purchases: Purchase[],
  utxos: Utxo[],
  purchaseGroups: PurchaseGroup[],
  input: AssignPurchasesInput,
): Promise<AssignPurchasesResult> {
  const result = computeAssignPurchasesResult(purchases, input, purchaseGroups);
  await publishAssignPurchasesResult(purchases, utxos, purchaseGroups, result);
  return result;
}

export async function publishUpdateUtxo(
  currentUtxos: Utxo[],
  updated: Utxo,
  currentTransfers: Transfer[] = [],
): Promise<void> {
  if (!currentUtxos.some((utxo) => utxo.id === updated.id)) {
    throw new Error(`UTXO ${updated.id} not found`);
  }
  assertUtxoMutationAllowed(updated.id, currentTransfers, "edit");
  const before = await redistributeUtxos(currentUtxos);
  const after = await applyUtxoUpdate(before, updated);
  await publishUtxosDiff(before, after);
}

export async function publishDeleteUtxo(
  currentUtxos: Utxo[],
  currentPurchases: Purchase[],
  purchaseGroups: PurchaseGroup[],
  utxoId: string,
  currentTransfers: Transfer[] = [],
): Promise<{ purchases: Purchase[]; purchaseGroups: PurchaseGroup[] }> {
  const target = currentUtxos.find((utxo) => utxo.id === utxoId);
  if (!target) {
    throw new Error(`UTXO ${utxoId} not found`);
  }
  assertUtxoMutationAllowed(utxoId, currentTransfers, "delete");

  const utxosBefore = await redistributeUtxos(currentUtxos);
  const utxosAfter = await applyUtxoDelete(utxosBefore, utxoId);
  await publishUtxosDiff(utxosBefore, utxosAfter);

  const groupId = target.group_id;
  if (!groupId) {
    return { purchases: currentPurchases, purchaseGroups };
  }

  const updatedGroups = purchaseGroups.filter((group) => group.id !== groupId);
  const updatedPurchases = syncAllPurchaseGroupIds(currentPurchases, updatedGroups);
  const purchasesBefore =
    currentPurchases.length > 0
      ? await redistributePurchases(currentPurchases)
      : emptyPurchasesState();
  const purchasesAfter = await redistributePurchases(updatedPurchases);
  await publishPurchasesDiff(purchasesBefore, purchasesAfter);

  await publishReplaceable(D_TAG_PURCHASE_GROUPS, {
    v: 2,
    updated_at: new Date().toISOString(),
    groups: updatedGroups,
  });

  return { purchases: updatedPurchases, purchaseGroups: updatedGroups };
}

export async function publishUpdateSpend(
  currentSpends: Spend[],
  updated: Spend,
): Promise<void> {
  const existing = currentSpends.find((spend) => spend.id === updated.id);
  if (!existing) {
    throw new Error(`Spend ${updated.id} not found`);
  }
  if (
    existing.total_sats !== updated.total_sats ||
    JSON.stringify(existing.utxo_ids) !== JSON.stringify(updated.utxo_ids) ||
    JSON.stringify(existing.utxo_disposals ?? null) !==
      JSON.stringify(updated.utxo_disposals ?? null) ||
    existing.operation_id !== updated.operation_id ||
    existing.status !== updated.status ||
    existing.revision !== updated.revision ||
    JSON.stringify(existing.source_snapshots ?? null) !==
      JSON.stringify(updated.source_snapshots ?? null)
  ) {
    throw new Error("Spend disposal snapshots are immutable");
  }
  const before =
    currentSpends.length > 0
      ? await redistributeSpends(currentSpends)
      : emptySpendsState();
  const after = await applySpendUpdate(before, updated);
  await publishSpendsDiff(before, after);
}

export function computeRecordSpendResult(
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  currentSpends: Spend[],
  input: RecordSpendInput,
): RecordSpendResult {
  return buildRecordSpendResult(
    currentUtxos,
    currentGroups,
    currentPurchases,
    currentSpends,
    input,
  );
}

export async function publishRecordSpend(
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  currentSpends: Spend[],
  input: RecordSpendInput,
): Promise<RecordSpendResult> {
  const operationId = spendOperationId(input);
  const existing = currentSpends.find(
    (spend) => spend.operation_id === operationId,
  );
  const result = existing
    ? reconcileSpendProjection(
        existing,
        currentUtxos,
        currentGroups,
        currentPurchases,
        currentSpends,
      )
    : computeRecordSpendResult(
        currentUtxos,
        currentGroups,
        currentPurchases,
        currentSpends,
        input,
      );
  const intentSpend: Spend =
    existing?.status === "committed"
      ? existing
      : { ...result.spend, status: "intent" };
  const intentSpends = upsertSpend(currentSpends, intentSpend);
  const spendsBefore =
    currentSpends.length > 0
      ? await redistributeSpends(currentSpends)
      : emptySpendsState();
  const spendsIntent = await redistributeSpends(intentSpends);

  // Persist the complete immutable source/lot snapshots before changing any
  // projection. Every following publication is idempotently rebuilt from this.
  await publishSpendsDiff(spendsBefore, spendsIntent);

  const utxosBefore =
    currentUtxos.length > 0 ? await redistributeUtxos(currentUtxos) : emptyUtxosState();
  const utxosAfter = await redistributeUtxos(result.nextUtxos);
  await publishUtxosDiff(utxosBefore, utxosAfter);

  await publishReplaceable(D_TAG_PURCHASE_GROUPS, {
    v: 2,
    updated_at: new Date().toISOString(),
    groups: result.nextGroups,
  });

  const purchasesBefore =
    currentPurchases.length > 0
      ? await redistributePurchases(currentPurchases)
      : emptyPurchasesState();
  const purchasesAfter = await redistributePurchases(result.nextPurchases);
  await publishPurchasesDiff(purchasesBefore, purchasesAfter);

  const committedSpend = { ...result.spend, status: "committed" as const };
  const committedSpends = upsertSpend(intentSpends, committedSpend);
  const spendsAfter = await redistributeSpends(committedSpends);
  await publishSpendsDiff(spendsIntent, spendsAfter);
  return { ...result, spend: committedSpend, nextSpends: committedSpends };
}

export async function publishReconcileSpendIntents(
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  currentSpends: Spend[],
): Promise<{
  utxos: Utxo[];
  groups: PurchaseGroup[];
  purchases: Purchase[];
  spends: Spend[];
}> {
  let utxos = currentUtxos;
  let groups = currentGroups;
  let purchases = currentPurchases;
  let spends = currentSpends;
  for (const intent of spends.filter((spend) => spend.status === "intent")) {
    const result = reconcileSpendProjection(intent, utxos, groups, purchases, spends);
    const utxosBefore =
      utxos.length > 0 ? await redistributeUtxos(utxos) : emptyUtxosState();
    await publishUtxosDiff(utxosBefore, await redistributeUtxos(result.nextUtxos));
    await publishReplaceable(D_TAG_PURCHASE_GROUPS, {
      v: 2,
      updated_at: new Date().toISOString(),
      groups: result.nextGroups,
    });
    const purchasesBefore =
      purchases.length > 0
        ? await redistributePurchases(purchases)
        : emptyPurchasesState();
    await publishPurchasesDiff(
      purchasesBefore,
      await redistributePurchases(result.nextPurchases),
    );
    const committedSpends = upsertSpend(spends, result.spend);
    await publishSpendsDiff(
      await redistributeSpends(spends),
      await redistributeSpends(committedSpends),
    );
    utxos = result.nextUtxos;
    groups = result.nextGroups;
    purchases = result.nextPurchases;
    spends = committedSpends;
  }
  return { utxos, groups, purchases, spends };
}

export async function publishDeleteSpend(
  currentSpends: Spend[],
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  spendId: string,
): Promise<{
  utxos: Utxo[];
  groups: PurchaseGroup[];
  purchases: Purchase[];
}> {
  const spend = currentSpends.find((item) => item.id === spendId);
  if (!spend) {
    throw new Error(`Spend ${spendId} not found`);
  }

  const restored = spend.source_snapshots?.length
    ? reverseSpendProjection(
        spend,
        currentUtxos,
        currentGroups,
        currentPurchases,
      )
    : {
        nextUtxos: reverseSpendOnUtxos(spend, currentUtxos),
        nextGroups: currentGroups,
        nextPurchases: currentPurchases,
      };
  const utxosBefore = await redistributeUtxos(currentUtxos);
  const utxosAfter = await redistributeUtxos(restored.nextUtxos);
  await publishUtxosDiff(utxosBefore, utxosAfter);

  if (spend.source_snapshots?.length) {
    await publishReplaceable(D_TAG_PURCHASE_GROUPS, {
      v: 2,
      updated_at: new Date().toISOString(),
      groups: restored.nextGroups,
    });
    const purchasesBefore =
      currentPurchases.length > 0
        ? await redistributePurchases(currentPurchases)
        : emptyPurchasesState();
    await publishPurchasesDiff(
      purchasesBefore,
      await redistributePurchases(restored.nextPurchases),
    );
  }

  const spendsBefore =
    currentSpends.length > 0
      ? await redistributeSpends(currentSpends)
      : emptySpendsState();
  const spendsAfter = await applySpendDelete(spendsBefore, spendId);
  await publishSpendsDiff(spendsBefore, spendsAfter);

  return {
    utxos: restored.nextUtxos,
    groups: restored.nextGroups,
    purchases: restored.nextPurchases,
  };
}

export type PublishTransferResult = {
  transfer: Transfer;
  nextUtxos: Utxo[];
  nextGroups: PurchaseGroup[];
  nextPurchases: Purchase[];
  nextTransfers: Transfer[];
};

export async function publishApplyTransfer(
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  currentTransfers: Transfer[],
  input: ApplyTransferInput,
  currentWallets: Wallet[] = [],
): Promise<PublishTransferResult> {
  const operationId = transferOperationId(input);
  const existingIntent = currentTransfers.find(
    (item) => item.operation_id === operationId,
  );
  const result = existingIntent
    ? reconcileTransferProjection(
        existingIntent,
        currentUtxos,
        currentGroups,
        currentPurchases,
      )
    : buildTransferResult(
        currentUtxos,
        currentGroups,
        currentPurchases,
        input,
        currentWallets,
        currentTransfers,
      );
  const existing = currentTransfers.find((item) => item.id === result.transfer.id);
  const intent: Transfer = { ...result.transfer, status: "intent" };
  const intentTransfers = upsertTransfer(
    currentTransfers,
    existing?.status === "committed" ? existing : intent,
  );
  const nextTransfers = upsertTransfer(currentTransfers, result.transfer);

  // This is a durable reconciliation marker, not atomicity: projections below are
  // independent replaceable events and may be replayed safely after a failure.
  await publishReplaceable(D_TAG_TRANSFERS, {
    v: 2,
    updated_at: new Date().toISOString(),
    transfers: intentTransfers,
  });

  const utxosBefore =
    currentUtxos.length > 0
      ? await redistributeUtxos(currentUtxos)
      : emptyUtxosState();
  const utxosAfter = await redistributeUtxos(result.nextUtxos);
  await publishUtxosDiff(utxosBefore, utxosAfter);

  await publishReplaceable(D_TAG_PURCHASE_GROUPS, {
    v: 2,
    updated_at: new Date().toISOString(),
    groups: result.nextGroups,
  });

  await publishReplaceable(D_TAG_TRANSFERS, {
    v: 2,
    updated_at: new Date().toISOString(),
    transfers: nextTransfers,
  });

  const purchasesBefore =
    currentPurchases.length > 0
      ? await redistributePurchases(currentPurchases)
      : emptyPurchasesState();
  const purchasesAfter = await redistributePurchases(result.nextPurchases);
  await publishPurchasesDiff(purchasesBefore, purchasesAfter);

  return {
    transfer: result.transfer,
    nextUtxos: result.nextUtxos,
    nextGroups: result.nextGroups,
    nextPurchases: result.nextPurchases,
    nextTransfers,
  };
}

export async function publishReverseTransfer(
  currentUtxos: Utxo[],
  currentGroups: PurchaseGroup[],
  currentPurchases: Purchase[],
  currentTransfers: Transfer[],
  currentSpends: Spend[],
  transferId: string,
): Promise<PublishTransferResult> {
  const transfer = currentTransfers.find((item) => item.id === transferId);
  if (!transfer) {
    throw new Error(`Transfer ${transferId} not found`);
  }

  const reversed =
    transfer.status === "reversing"
      ? reconcileReverseProjection(
          transfer,
          currentUtxos,
          currentGroups,
          currentPurchases,
          currentTransfers,
        )
      : reverseTransfer(
          transfer,
          currentUtxos,
          currentGroups,
          currentPurchases,
          currentTransfers,
          currentSpends,
        );

  if (transfer.status !== "reversing") {
    await publishReplaceable(D_TAG_TRANSFERS, {
      v: 2,
      updated_at: new Date().toISOString(),
      transfers: upsertTransfer(currentTransfers, {
        ...transfer,
        status: "reversing",
      }),
    });
  }

  const utxosBefore = await redistributeUtxos(currentUtxos);
  const utxosAfter = await redistributeUtxos(reversed.nextUtxos);
  await publishUtxosDiff(utxosBefore, utxosAfter);

  await publishReplaceable(D_TAG_PURCHASE_GROUPS, {
    v: 2,
    updated_at: new Date().toISOString(),
    groups: reversed.nextGroups,
  });

  await publishReplaceable(D_TAG_TRANSFERS, {
    v: 2,
    updated_at: new Date().toISOString(),
    transfers: reversed.nextTransfers,
  });

  const purchasesBefore =
    currentPurchases.length > 0
      ? await redistributePurchases(currentPurchases)
      : emptyPurchasesState();
  const purchasesAfter = await redistributePurchases(reversed.nextPurchases);
  await publishPurchasesDiff(purchasesBefore, purchasesAfter);

  return {
    transfer,
    nextUtxos: reversed.nextUtxos,
    nextGroups: reversed.nextGroups,
    nextPurchases: reversed.nextPurchases,
    nextTransfers: reversed.nextTransfers,
  };
}

export async function publishFinalizePendingTransferDestination(
  currentUtxos: Utxo[],
  currentTransfers: Transfer[],
  transferId: string,
  txidInput: string,
  vout: number,
): Promise<{ transfer: Transfer; nextUtxos: Utxo[]; nextTransfers: Transfer[] }> {
  const transfer = currentTransfers.find((item) => item.id === transferId);
  if (!transfer) throw new Error(`Transfer ${transferId} not found`);
  const txid = txidInput.trim().toLowerCase();
  const nextId = `${txid}#${vout}`;
  if (
    currentTransfers.some(
      (item) => item.id !== transferId && item.destination.utxo_id === nextId,
    )
  ) {
    throw new Error(`Destination outpoint ${nextId} is already used by another transfer`);
  }
  const finalized = finalizePendingTransferDestination(
    transfer,
    currentUtxos,
    txid,
    vout,
  );
  const nextTransfers = upsertTransfer(currentTransfers, finalized.transfer);

  // Transfer revision is the durable reconciliation marker. A retry can repair
  // the UTXO projection if publication was interrupted after this event.
  await publishReplaceable(D_TAG_TRANSFERS, {
    v: 2,
    updated_at: new Date().toISOString(),
    transfers: nextTransfers,
  });
  const utxosBefore = await redistributeUtxos(currentUtxos);
  const utxosAfter = await redistributeUtxos(finalized.utxos);
  await publishUtxosDiff(utxosBefore, utxosAfter);
  return {
    transfer: finalized.transfer,
    nextUtxos: finalized.utxos,
    nextTransfers,
  };
}

export function upsertTransfer(
  transfers: Transfer[],
  transfer: Transfer,
): Transfer[] {
  const index = transfers.findIndex((item) => item.id === transfer.id);
  if (index < 0) return [...transfers, transfer];
  const next = [...transfers];
  next[index] = transfer;
  return next;
}

export function finalizePendingTransferDestination(
  transfer: Transfer,
  utxos: Utxo[],
  txidInput: string,
  vout: number,
): { transfer: Transfer; utxos: Utxo[] } {
  const txid = txidInput.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(txid)) {
    throw new Error("Transaction id must be 64 hexadecimal characters");
  }
  if (!Number.isSafeInteger(vout) || vout < 0) {
    throw new Error("Destination vout must be a nonnegative safe integer");
  }
  const nextId = `${txid}#${vout}`;
  if (
    transfer.destination.txid !== "pending" &&
    (transfer.destination.txid !== txid || transfer.destination.vout !== vout)
  ) {
    throw new Error("Transfer destination is already finalized");
  }
  const pendingId = `pending#${transfer.operation_id}`;
  const pendingDestinationId =
    transfer.destination.txid === "pending"
      ? transfer.destination.utxo_id
      : pendingId;
  const existingFinal = utxos.find((utxo) => utxo.id === nextId);
  if (transfer.destination.txid === "pending" && existingFinal) {
    throw new Error(`Destination outpoint ${nextId} already exists`);
  }
  const pending = utxos.find((utxo) => utxo.id === pendingDestinationId);
  const current = pending ?? existingFinal;
  if (!current) throw new Error("Pending destination UTXO is not active");
  const destination = {
    ...transfer.destination,
    utxo_id: nextId,
    txid,
    vout,
  };
  return {
    transfer:
      transfer.destination.utxo_id === nextId
        ? transfer
        : { ...transfer, destination, revision: transfer.revision + 1 },
    utxos: utxos
      .filter(
        (utxo) =>
          utxo.id !== pendingDestinationId ||
          pendingDestinationId === nextId,
      )
      .map((utxo) =>
        utxo.id === current.id || utxo.id === nextId
          ? { ...utxo, id: nextId, txid, vout }
          : utxo,
      )
      .concat(
        existingFinal || pendingDestinationId === nextId
          ? []
          : [{ ...current, id: nextId, txid, vout }],
      ),
  };
}

export function assertUtxoMutationAllowed(
  utxoId: string,
  transfers: Transfer[],
  action: "edit" | "delete",
): void {
  if (!transfers.some((transfer) => transfer.destination.utxo_id === utxoId)) return;
  if (action === "delete") {
    throw new Error(
      "Transfer-created destinations must be removed by reversing the transfer",
    );
  }
  throw new Error("Transfer-created destinations cannot be edited generically");
}

/** Normalize YYYY-MM-DD or YYYY/MM/DD to ISO midnight UTC (matches Android). */
export function normalizePurchaseDateInput(value: string): string | null {
  const trimmed = value.trim().replace(/\//g, "-");
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T00:00:00Z`;
}

export function todayPurchaseDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}T00:00:00Z`;
}
