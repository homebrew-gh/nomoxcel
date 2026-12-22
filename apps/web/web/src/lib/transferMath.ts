import type {
  Purchase,
  PurchaseAllocation,
  PurchaseGroup,
  Spend,
  Transfer,
  TransferAllocation,
  TransferDestination,
  TransferSource,
  Utxo,
  Wallet,
} from "./appData";
import { resolveGroupAllocations } from "./purchaseAllocations";
import {
  allocateConstrainedLargestRemainder,
  syncAllPurchaseGroupIds,
} from "./purchaseAllocations";

const SATS_PER_BTC = 100_000_000;

/** Working lot used while merging sources and applying fees. */
export type TransferLot = {
  purchaseId: string | null;
  sats: number;
  /** USD per BTC for purchase-backed lots; ignored for fallback when basisUsdTotal is set. */
  priceUsdPerBtc: number | null;
  acquiredAt: string | null;
  basisUsdTotal: number | null;
  isFallback: boolean;
};

export type ApplyTransferInput = {
  sourceUtxoIds: string[];
  networkFeesSats: number;
  address: string;
  walletId: string;
  fundId?: string | null;
  label?: string | null;
  transferDate: string;
  /** Optional real outpoint; defaults to pending. */
  destinationTxid?: string | null;
  destinationVout?: number | null;
  /**
   * Sats received by the destination (not including network fees).
   * Omit to send every leftover sat after fees (full move/consolidation).
   */
  sendAmountSats?: number | null;
  /**
   * Address that receives leftover sats (the on-chain change output).
   * Required when sendAmountSats leaves a remainder after fees.
   * This is almost always a new address, not the spent UTXO's address.
   */
  changeAddress?: string | null;
};

export type ApplyTransferResult = {
  transfer: Transfer;
  destinationUtxo: Utxo;
  destinationGroup: PurchaseGroup;
  changeUtxo: Utxo | null;
  changeGroup: PurchaseGroup | null;
  removedUtxoIds: string[];
  nextUtxos: Utxo[];
  nextGroups: PurchaseGroup[];
  nextPurchases: Purchase[];
};

export type ReverseTransferResult = {
  restoredUtxos: Utxo[];
  nextUtxos: Utxo[];
  nextGroups: PurchaseGroup[];
  nextPurchases: Purchase[];
  nextTransfers: Transfer[];
};

export function assertUniqueActiveGroupOwnership(utxos: Utxo[]): void {
  const ownerByGroup = new Map<string, string>();
  for (const utxo of utxos) {
    const groupId = utxo.group_id?.trim();
    if (!groupId) continue;
    const owner = ownerByGroup.get(groupId);
    if (owner) {
      throw new Error(
        `Corrupt active ownership: purchase group ${groupId} is owned by both ${owner} and ${utxo.id}`,
      );
    }
    ownerByGroup.set(groupId, utxo.id);
  }
}

export function transferOperationId(input: ApplyTransferInput): string {
  return deterministicId(
    [
      [...input.sourceUtxoIds].sort().join(","),
      input.networkFeesSats,
      input.address.trim(),
      input.walletId.trim(),
      input.fundId?.trim() ?? "",
      input.transferDate.trim(),
      input.destinationTxid?.trim() ?? "pending",
      input.destinationVout ?? 0,
      input.sendAmountSats ?? "",
      input.changeAddress?.trim() ?? "",
    ].join("|"),
  );
}

export function transferOutputIds(transfer: Transfer): string[] {
  const ids = [transfer.destination.utxo_id];
  if (transfer.change?.utxo_id) ids.push(transfer.change.utxo_id);
  return ids;
}

export function transferCreatingUtxo(
  transfers: Transfer[],
  utxoId: string,
): Transfer | undefined {
  return transfers.find(
    (transfer) =>
      transfer.destination.utxo_id === utxoId ||
      transfer.change?.utxo_id === utxoId,
  );
}

function lotKey(lot: TransferLot): string {
  if (lot.isFallback || !lot.purchaseId) {
    return `fallback:${lot.acquiredAt ?? ""}:${lot.priceUsdPerBtc ?? lot.basisUsdTotal ?? 0}`;
  }
  return `purchase:${lot.purchaseId}`;
}

export function resolveSourceLots(
  utxo: Utxo,
  groups: PurchaseGroup[],
  purchases: Purchase[],
): TransferLot[] {
  const purchasesById = new Map(purchases.map((p) => [p.id, p]));
  const group = utxo.group_id
    ? groups.find((g) => g.id === utxo.group_id)
    : undefined;

  if (group) {
    const slices = resolveGroupAllocations(group, purchasesById).filter(
      (slice) => slice.receivedSats > 0,
    );
    if (slices.length > 0) {
      const lots: TransferLot[] = slices.map((slice) => ({
        purchaseId: slice.isFallback ? null : slice.purchase.id,
        sats: slice.receivedSats,
        priceUsdPerBtc: slice.purchase.btc_price_usd,
        acquiredAt: slice.purchase.purchase_date,
        basisUsdTotal: slice.basisUsdTotal,
        isFallback: slice.isFallback,
      }));
      const backed = lots.reduce((sum, lot) => sum + lot.sats, 0);
      if (backed < utxo.amount_sats) {
        lots.push(fallbackLot(utxo, utxo.amount_sats - backed));
      }
      return lots;
    }
  }

  return [fallbackLot(utxo, utxo.amount_sats)];
}

function fallbackLot(utxo: Utxo, sats: number): TransferLot {
  const perBtc = utxo.cost_basis_usd;
  const basisUsdTotal =
    perBtc != null && perBtc > 0 && sats > 0
      ? (sats / SATS_PER_BTC) * perBtc
      : 0;
  return {
    purchaseId: null,
    sats,
    priceUsdPerBtc: perBtc != null && perBtc > 0 ? perBtc : null,
    acquiredAt: utxo.received_at ?? null,
    basisUsdTotal,
    isFallback: true,
  };
}

export function mergeLots(lots: TransferLot[]): TransferLot[] {
  const map = new Map<string, TransferLot>();
  for (const lot of lots) {
    if (lot.sats <= 0) continue;
    const key = lotKey(lot);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...lot });
      continue;
    }
    const nextSats = existing.sats + lot.sats;
    if (existing.isFallback || lot.isFallback) {
      const basis =
        (existing.basisUsdTotal ?? 0) + (lot.basisUsdTotal ?? 0);
      map.set(key, {
        ...existing,
        sats: nextSats,
        basisUsdTotal: basis,
        priceUsdPerBtc:
          nextSats > 0 ? (basis / nextSats) * SATS_PER_BTC : existing.priceUsdPerBtc,
        isFallback: true,
        purchaseId: null,
      });
    } else {
      map.set(key, { ...existing, sats: nextSats });
    }
  }
  return [...map.values()].filter((lot) => lot.sats > 0);
}

/**
 * Reduce lot sats by network fees proportionally. Remaining lots keep the same
 * $/BTC (or fallback basis rate). Uses deterministic constrained largest remainder.
 */
export function applyNetworkFeesToLots(
  lots: TransferLot[],
  feeSats: number,
): { remaining: TransferLot[]; feeAllocations: TransferAllocation[] } {
  const normalized = lots
    .map((lot) => ({ ...lot, sats: Math.trunc(lot.sats) }))
    .filter((lot) => lot.sats > 0);
  const fees = Math.max(0, Math.trunc(feeSats));
  const totalSats = normalized.reduce((sum, lot) => sum + lot.sats, 0);
  if (normalized.length === 0) {
    return { remaining: [], feeAllocations: [] };
  }
  if (fees === 0) {
    return {
      remaining: normalized,
      feeAllocations: normalized.map((lot) => lotToAllocation(lot, 0)),
    };
  }
  if (fees >= totalSats) {
    throw new Error("Network fees must be less than total source sats");
  }

  const feeShares = allocateConstrainedLargestRemainder(
    normalized.map((lot) => lot.sats),
    fees,
    normalized.map(lotKey),
  );
  const remaining: TransferLot[] = [];
  const feeAllocations: TransferAllocation[] = [];

  for (let index = 0; index < normalized.length; index += 1) {
    const lot = normalized[index];
    const feeShare = feeShares[index];
    const received = lot.sats - feeShare;
    const basisUsdTotal =
      lot.isFallback && lot.basisUsdTotal != null && lot.sats > 0
        ? lot.basisUsdTotal * (received / lot.sats)
        : lot.basisUsdTotal;

    feeAllocations.push(lotToAllocation({ ...lot, sats: received }, feeShare));
    if (received > 0) {
      remaining.push({
        ...lot,
        sats: received,
        basisUsdTotal: basisUsdTotal ?? null,
      });
    }
  }

  return { remaining, feeAllocations };
}

/** Take `takeSats` from lots proportionally; leftover stays as change. */
export function splitLots(
  lots: TransferLot[],
  takeSats: number,
): { taken: TransferLot[]; leftover: TransferLot[] } {
  const normalized = lots
    .map((lot) => ({ ...lot, sats: Math.trunc(lot.sats) }))
    .filter((lot) => lot.sats > 0);
  const take = Math.max(0, Math.trunc(takeSats));
  const total = normalized.reduce((sum, lot) => sum + lot.sats, 0);
  if (normalized.length === 0 || take <= 0) {
    return { taken: [], leftover: normalized };
  }
  if (take >= total) {
    return { taken: normalized, leftover: [] };
  }

  const shares = allocateConstrainedLargestRemainder(
    normalized.map((lot) => lot.sats),
    take,
    normalized.map(lotKey),
  );
  const taken: TransferLot[] = [];
  const leftover: TransferLot[] = [];
  for (let index = 0; index < normalized.length; index += 1) {
    const lot = normalized[index];
    const takenSats = shares[index];
    const leftoverSats = lot.sats - takenSats;
    if (takenSats > 0) {
      taken.push(scaleLot(lot, takenSats));
    }
    if (leftoverSats > 0) {
      leftover.push(scaleLot(lot, leftoverSats));
    }
  }
  return { taken, leftover };
}

function scaleLot(lot: TransferLot, sats: number): TransferLot {
  const basisUsdTotal =
    lot.isFallback && lot.basisUsdTotal != null && lot.sats > 0
      ? lot.basisUsdTotal * (sats / lot.sats)
      : lot.basisUsdTotal;
  return { ...lot, sats, basisUsdTotal: basisUsdTotal ?? null };
}

function allocationsAfterSplit(
  taken: TransferLot[],
  leftover: TransferLot[],
  feeAllocations: TransferAllocation[],
): { dest: TransferAllocation[]; change: TransferAllocation[] } {
  const dest: TransferAllocation[] = [];
  const change: TransferAllocation[] = [];
  for (const allocation of feeAllocations) {
    const takenLot = taken.find((lot) => lotsMatchAllocation(lot, allocation));
    const leftoverLot = leftover.find((lot) =>
      lotsMatchAllocation(lot, allocation),
    );
    const destSats = takenLot?.sats ?? 0;
    const changeSats = leftoverLot?.sats ?? 0;
    const fees = allocation.fees_sats ?? 0;
    let destFee = 0;
    let changeFee = 0;
    if (fees > 0 && destSats + changeSats > 0) {
      [destFee, changeFee] = allocateConstrainedLargestRemainder(
        [destSats, changeSats],
        fees,
        ["dest", "change"],
      );
    } else if (fees > 0) {
      destFee = fees;
    }
    if (destSats > 0 || destFee > 0) {
      dest.push(
        lotToAllocation(
          takenLot ?? {
            purchaseId: allocation.purchase_id,
            sats: destSats,
            priceUsdPerBtc: null,
            acquiredAt: allocation.acquired_at ?? null,
            basisUsdTotal: allocation.basis_usd_total ?? null,
            isFallback: Boolean(allocation.is_fallback),
          },
          destFee,
        ),
      );
    }
    if (changeSats > 0 || changeFee > 0) {
      change.push(
        lotToAllocation(
          leftoverLot ?? {
            purchaseId: allocation.purchase_id,
            sats: changeSats,
            priceUsdPerBtc: null,
            acquiredAt: allocation.acquired_at ?? null,
            basisUsdTotal: allocation.basis_usd_total ?? null,
            isFallback: Boolean(allocation.is_fallback),
          },
          changeFee,
        ),
      );
    }
  }
  return { dest, change };
}

function lotsMatchAllocation(
  lot: TransferLot,
  allocation: TransferAllocation,
): boolean {
  return (
    (lot.purchaseId ?? null) === (allocation.purchase_id ?? null) &&
    lot.isFallback === Boolean(allocation.is_fallback) &&
    (lot.acquiredAt ?? null) === (allocation.acquired_at ?? null)
  );
}

function lotToAllocation(lot: TransferLot, feesSats: number): TransferAllocation {
  return {
    purchase_id: lot.purchaseId,
    sats: lot.sats,
    fees_sats: feesSats,
    acquired_at: lot.acquiredAt,
    basis_usd_total: lot.isFallback ? lot.basisUsdTotal : null,
    is_fallback: lot.isFallback ? true : false,
  };
}

export function costBasisUsdPerBtcFromLots(lots: TransferLot[]): number {
  const totalSats = lots.reduce((sum, lot) => sum + lot.sats, 0);
  if (totalSats <= 0) return 0;
  const totalUsd = lots.reduce((sum, lot) => {
    if (lot.isFallback) {
      return sum + (lot.basisUsdTotal ?? 0);
    }
    if (lot.priceUsdPerBtc == null) return sum;
    return sum + lot.sats * (lot.priceUsdPerBtc / SATS_PER_BTC);
  }, 0);
  return (totalUsd / totalSats) * SATS_PER_BTC;
}

function snapshotSource(
  utxo: Utxo,
  lots: TransferLot[],
  group: PurchaseGroup | null,
  wallets: Wallet[],
): TransferSource {
  const normalizeAllocation = (
    allocation: PurchaseAllocation | TransferAllocation,
  ): TransferAllocation => ({
    purchase_id: allocation.purchase_id,
    sats: allocation.sats,
    fees_sats: allocation.fees_sats ?? 0,
    acquired_at: allocation.acquired_at ?? null,
    basis_usd_total: allocation.basis_usd_total ?? null,
    is_fallback: allocation.is_fallback ?? allocation.purchase_id === null,
  });
  const groupSnapshot = group
    ? {
        ...structuredClone(group),
        allocations:
          group.allocations?.map(normalizeAllocation) ??
          lots.map((lot) => ({
            purchase_id: lot.purchaseId,
            sats: lot.sats,
            fees_sats: 0,
            acquired_at: lot.acquiredAt,
            basis_usd_total: lot.isFallback ? lot.basisUsdTotal : null,
            is_fallback: lot.isFallback,
          })),
        created_at:
          group.created_at ??
          utxo.received_at ??
          "1970-01-01T00:00:00.000Z",
      }
    : null;
  const sourceAllocations =
    groupSnapshot?.allocations ?? lots.map((lot) => lotToAllocation(lot, 0));
  return {
    utxo_id: utxo.id,
    txid: utxo.txid,
    vout: utxo.vout,
    address: utxo.address ?? null,
    wallet_id: utxo.wallet_id ?? null,
    wallet_name: snapshotWalletName(utxo.wallet_id, wallets),
    amount_sats: utxo.amount_sats,
    group_id: utxo.group_id ?? null,
    cost_basis_usd: utxo.cost_basis_usd ?? null,
    received_at: utxo.received_at ?? null,
    fund_id: utxo.fund_id ?? null,
    label: utxo.label ?? null,
    allocations: sourceAllocations,
    group_snapshot: groupSnapshot,
  };
}

function restoreUtxoFromSource(source: TransferSource): Utxo {
  return {
    id: source.utxo_id,
    txid: source.txid,
    vout: source.vout,
    amount_sats: source.amount_sats,
    address: source.address ?? null,
    wallet_id: source.wallet_id ?? null,
    group_id: source.group_id ?? null,
    cost_basis_usd: source.cost_basis_usd ?? null,
    received_at: source.received_at ?? null,
    fund_id: source.fund_id ?? null,
    label: source.label ?? null,
    fees_sats: null,
  };
}

function groupFromDestinationAllocations(
  groupId: string,
  allocations: TransferAllocation[],
  createdAt: string,
): PurchaseGroup {
  const purchaseIds = [
    ...new Set(
      allocations
        .map((a) => a.purchase_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  const purchaseAllocations: PurchaseAllocation[] = allocations
    .filter((a) => a.sats > 0)
    .map((a) => ({
      purchase_id: a.purchase_id,
      sats: a.sats,
      fees_sats: a.fees_sats ?? 0,
      acquired_at: a.acquired_at ?? null,
      basis_usd_total: a.basis_usd_total ?? null,
      is_fallback: a.is_fallback ?? a.purchase_id === null,
    }));

  return {
    id: groupId,
    name: "Transferred",
    purchase_ids: purchaseIds,
    allocations: purchaseAllocations,
    created_at: createdAt,
  };
}

export function buildTransferResult(
  utxos: Utxo[],
  groups: PurchaseGroup[],
  purchases: Purchase[],
  input: ApplyTransferInput,
  wallets: Wallet[] = [],
  transfers: Transfer[] = [],
): ApplyTransferResult {
  assertUniqueActiveGroupOwnership(utxos);
  if (new Set(input.sourceUtxoIds).size !== input.sourceUtxoIds.length) {
    throw new Error("Source UTXO ids must be unique");
  }
  const sourceIds = input.sourceUtxoIds;
  if (sourceIds.length === 0) {
    throw new Error("Select at least one UTXO to transfer");
  }

  const sources: Utxo[] = [];
  for (const id of sourceIds) {
    const utxo = utxos.find((item) => item.id === id);
    if (!utxo) {
      throw new Error(`UTXO ${id} not found in active list`);
    }
    assertCanTransferUtxo(utxo, transfers);
    assertSafeSats(utxo.amount_sats, `UTXO ${id} amount`);
    sources.push(utxo);
  }

  assertSafeSats(input.networkFeesSats, "Network fees");
  const fees = input.networkFeesSats;
  const totalSourceSats = sumSafeSats(
    sources.map((utxo) => utxo.amount_sats),
    "Total source sats",
  );
  if (fees >= totalSourceSats) {
    throw new Error("Network fees must be less than total source sats");
  }
  const maxSendable = totalSourceSats - fees;
  const destAmount =
    input.sendAmountSats == null
      ? maxSendable
      : Math.trunc(input.sendAmountSats);
  assertSafeSats(destAmount, "Amount to send");
  if (destAmount < 1) {
    throw new Error("Amount to send must be at least 1 sat");
  }
  if (destAmount > maxSendable) {
    throw new Error(
      "Amount to send plus network fees cannot exceed the selected UTXO total",
    );
  }
  const changeAmount = maxSendable - destAmount;

  const walletId = input.walletId.trim();
  if (!walletId) {
    throw new Error("Destination wallet is required");
  }
  const destinationWallet = wallets.find((wallet) => wallet.id === walletId);
  if (wallets.length > 0 && !destinationWallet) {
    throw new Error("Destination wallet no longer exists");
  }
  if (destinationWallet?.archived_at) {
    throw new Error("Archived wallets cannot receive new assignments");
  }
  const address = input.address.trim();
  if (!address) {
    throw new Error("Destination address is required");
  }

  const sourceSnapshots: TransferSource[] = [];
  const allLots: TransferLot[] = [];
  for (const utxo of sources) {
    const lots = resolveSourceLots(utxo, groups, purchases);
    sourceSnapshots.push(
      snapshotSource(
        utxo,
        lots,
        utxo.group_id ? groups.find((group) => group.id === utxo.group_id) ?? null : null,
        wallets,
      ),
    );
    allLots.push(...lots);
  }

  const merged = mergeLots(allLots);
  for (const lot of merged) {
    assertSafeSats(lot.sats, "Lot sats");
    if (
      lot.isFallback &&
      (!lot.acquiredAt || Number.isNaN(Date.parse(lot.acquiredAt)))
    ) {
      throw new Error(
        "Fallback source lots require a valid original received/acquisition date",
      );
    }
  }
  const { remaining, feeAllocations } = applyNetworkFeesToLots(merged, fees);
  const remainingSum = sumSafeSats(
    remaining.map((lot) => lot.sats),
    "Remaining lot sats",
  );
  if (remainingSum !== maxSendable) {
    throw new Error(
      `Internal lot math mismatch: remaining ${remainingSum} != ${maxSendable}`,
    );
  }
  const { taken, leftover } = splitLots(remaining, destAmount);
  const takenSum = sumSafeSats(
    taken.map((lot) => lot.sats),
    "Destination lot sats",
  );
  const leftoverSum = sumSafeSats(
    leftover.map((lot) => lot.sats),
    "Change lot sats",
  );
  if (takenSum !== destAmount || leftoverSum !== changeAmount) {
    throw new Error(
      `Internal lot split mismatch: sent ${takenSum}/${destAmount}, change ${leftoverSum}/${changeAmount}`,
    );
  }
  const { dest: destAllocations, change: changeAllocations } =
    allocationsAfterSplit(taken, leftover, feeAllocations);

  const operationId = transferOperationId(input);
  const transferId = `transfer-${operationId}`;
  const groupId = `group-${operationId}`;
  const destTxid = input.destinationTxid?.trim() || "pending";
  const destVout = input.destinationVout ?? 0;
  assertSafeSats(destVout, "Destination vout");
  const destUtxoId =
    destTxid === "pending" ? `pending#${operationId}` : `${destTxid}#${destVout}`;
  if (utxos.some((utxo) => utxo.id === destUtxoId && !sourceIds.includes(utxo.id))) {
    throw new Error(`Destination outpoint ${destUtxoId} already exists`);
  }
  const transferDate = input.transferDate.trim() || new Date().toISOString();
  if (Number.isNaN(Date.parse(transferDate))) {
    throw new Error("Transfer date must be a valid date");
  }

  const destination: TransferDestination = {
    utxo_id: destUtxoId,
    txid: destTxid,
    vout: destVout,
    address,
    wallet_id: walletId,
    wallet_name: destinationWallet?.name ?? walletId,
    fund_id: input.fundId?.trim() || null,
    amount_sats: destAmount,
    group_id: groupId,
    label: input.label?.trim() || null,
    allocations: destAllocations.filter(
      (allocation) => allocation.sats > 0 || (allocation.fees_sats ?? 0) > 0,
    ),
  };

  const primarySource = sources[0];
  const changeGroupId = `group-${operationId}-change`;
  const changeUtxoId = `pending#${operationId}-change`;
  const changeAddress = input.changeAddress?.trim() || "";
  if (changeAmount > 0 && !changeAddress) {
    throw new Error(
      "Change address is required when leftover sats remain. Bitcoin sends change to a new address, not the original UTXO address.",
    );
  }
  if (changeAddress && changeAddress === address) {
    throw new Error(
      "Change address must be different from the destination address.",
    );
  }
  const change: TransferDestination | null =
    changeAmount > 0
      ? {
          utxo_id: changeUtxoId,
          txid: "pending",
          vout: 0,
          address: changeAddress,
          wallet_id: primarySource.wallet_id ?? null,
          wallet_name: snapshotWalletName(primarySource.wallet_id, wallets),
          fund_id: primarySource.fund_id ?? null,
          amount_sats: changeAmount,
          group_id: changeGroupId,
          label: "Change",
          allocations: changeAllocations.filter(
            (allocation) =>
              allocation.sats > 0 || (allocation.fees_sats ?? 0) > 0,
          ),
        }
      : null;

  const transfer: Transfer = {
    id: transferId,
    operation_id: operationId,
    status: "committed",
    revision: 1,
    transfer_date: transferDate,
    label: input.label?.trim() || null,
    network_fees_sats: fees,
    sources: sourceSnapshots,
    destination,
    change,
  };

  const destinationGroup = groupFromDestinationAllocations(
    groupId,
    destination.allocations,
    transferDate,
  );
  const changeGroup = change
    ? groupFromDestinationAllocations(
        change.group_id,
        change.allocations,
        primarySource.received_at ?? transferDate,
      )
    : null;

  const destinationUtxo: Utxo = {
    id: destUtxoId,
    txid: destTxid,
    vout: destVout,
    amount_sats: destAmount,
    label: input.label?.trim() || null,
    wallet_id: walletId,
    address,
    cost_basis_usd: costBasisUsdPerBtcFromLots(taken),
    fees_sats: destAllocations.reduce(
      (sum, allocation) => sum + (allocation.fees_sats ?? 0),
      0,
    ),
    group_id: groupId,
    received_at: transferDate,
    fund_id: input.fundId?.trim() || null,
  };
  const changeUtxo: Utxo | null = change
    ? {
        id: change.utxo_id,
        txid: change.txid,
        vout: change.vout,
        amount_sats: change.amount_sats,
        label: change.label ?? "Change",
        wallet_id: change.wallet_id ?? null,
        address: change.address ?? null,
        cost_basis_usd: costBasisUsdPerBtcFromLots(leftover),
        fees_sats: changeAllocations.reduce(
          (sum, allocation) => sum + (allocation.fees_sats ?? 0),
          0,
        ),
        group_id: change.group_id,
        received_at: primarySource.received_at ?? transferDate,
        fund_id: change.fund_id ?? null,
      }
    : null;

  const removedUtxoIds = sources.map((s) => s.id);
  const removedSet = new Set(removedUtxoIds);
  const nextUtxos = [
    ...utxos.filter((utxo) => !removedSet.has(utxo.id)),
    destinationUtxo,
    ...(changeUtxo ? [changeUtxo] : []),
  ];
  assertUniqueActiveGroupOwnership(nextUtxos);

  const activeGroupIds = new Set(
    nextUtxos.map((utxo) => utxo.group_id).filter((id): id is string => !!id),
  );
  const transferredSourceGroupIds = new Set(
    sources.map((source) => source.group_id).filter((id): id is string => !!id),
  );
  const nextGroups = [
    ...groups.filter(
      (group) =>
        !transferredSourceGroupIds.has(group.id) || activeGroupIds.has(group.id),
    ),
    destinationGroup,
    ...(changeGroup ? [changeGroup] : []),
  ];
  const nextPurchases = syncAllPurchaseGroupIds(purchases, nextGroups);

  return {
    transfer,
    destinationUtxo,
    destinationGroup,
    changeUtxo,
    changeGroup,
    removedUtxoIds,
    nextUtxos,
    nextGroups,
    nextPurchases,
  };
}

function snapshotWalletName(
  walletId: string | null | undefined,
  wallets: Wallet[],
): string | null {
  if (!walletId) return null;
  return (
    wallets.find((wallet) => wallet.id === walletId)?.name ??
    `Deleted wallet (${walletId})`
  );
}

export function isPendingUtxo(utxo: Pick<Utxo, "id" | "txid">): boolean {
  return utxo.txid.trim().toLowerCase() === "pending" ||
    utxo.id.trim().toLowerCase().startsWith("pending#");
}

/** True when this coin is the still-unlinked output of a recorded transfer. */
export function isUnfinalizedTransferDestination(
  utxo: Pick<Utxo, "id" | "txid">,
  transfers: Transfer[],
): boolean {
  return transfers.some(
    (transfer) =>
      transfer.destination.utxo_id === utxo.id &&
      (transfer.destination.txid.trim().toLowerCase() === "pending" ||
        isPendingUtxo(utxo)),
  );
}

export function canSelectUtxoForTransfer(
  utxo: Pick<Utxo, "id" | "txid">,
  transfers: Transfer[],
): boolean {
  return !isUnfinalizedTransferDestination(utxo, transfers);
}

export function assertCanTransferUtxo(
  utxo: Pick<Utxo, "id" | "txid">,
  transfers: Transfer[],
): void {
  if (!isUnfinalizedTransferDestination(utxo, transfers)) return;
  throw new Error(
    `Pending UTXO ${utxo.id} cannot be transferred until its original transfer destination is finalized.`,
  );
}

export function assertFinalizedUtxo(
  utxo: Utxo,
  action: "transfer" | "spend",
  transfers: Transfer[] = [],
): void {
  if (action === "transfer") {
    assertCanTransferUtxo(utxo, transfers);
    return;
  }
  if (!isPendingUtxo(utxo)) return;
  throw new Error(
    `Pending UTXO ${utxo.id} cannot be spent until its original transfer destination is finalized.`,
  );
}

function utxoFromTransferOutput(
  output: TransferDestination,
  purchases: Purchase[],
  receivedAt: string,
  feesSats: number,
): Utxo {
  return {
    id: output.utxo_id,
    txid: output.txid,
    vout: output.vout,
    amount_sats: output.amount_sats,
    label: output.label ?? null,
    wallet_id: output.wallet_id ?? null,
    address: output.address ?? null,
    cost_basis_usd: costBasisUsdPerBtcFromLots(
      output.allocations
        .filter((allocation) => allocation.sats > 0)
        .map((allocation) => ({
          purchaseId: allocation.purchase_id,
          sats: allocation.sats,
          priceUsdPerBtc:
            allocation.purchase_id == null
              ? null
              : purchases.find(
                  (purchase) => purchase.id === allocation.purchase_id,
                )?.btc_price_usd ?? null,
          acquiredAt: allocation.acquired_at ?? null,
          basisUsdTotal: allocation.basis_usd_total ?? null,
          isFallback: Boolean(allocation.is_fallback),
        })),
    ),
    fees_sats: feesSats,
    group_id: output.group_id,
    received_at: receivedAt,
    fund_id: output.fund_id ?? null,
  };
}

export function reconcileTransferProjection(
  transfer: Transfer,
  utxos: Utxo[],
  groups: PurchaseGroup[],
  purchases: Purchase[],
): ApplyTransferResult {
  assertUniqueActiveGroupOwnership(utxos);
  const sourceIds = new Set(transfer.sources.map((source) => source.utxo_id));
  const outputIds = new Set(transferOutputIds(transfer));
  const destFees = transfer.destination.allocations.reduce(
    (sum, allocation) => sum + (allocation.fees_sats ?? 0),
    0,
  );
  const changeFees =
    transfer.change?.allocations.reduce(
      (sum, allocation) => sum + (allocation.fees_sats ?? 0),
      0,
    ) ?? 0;
  const destinationUtxo = utxoFromTransferOutput(
    transfer.destination,
    purchases,
    transfer.transfer_date,
    destFees,
  );
  const changeUtxo = transfer.change
    ? utxoFromTransferOutput(
        transfer.change,
        purchases,
        transfer.sources[0]?.received_at ?? transfer.transfer_date,
        changeFees,
      )
    : null;
  const nextUtxos = [
    ...utxos.filter(
      (utxo) => !sourceIds.has(utxo.id) && !outputIds.has(utxo.id),
    ),
    destinationUtxo,
    ...(changeUtxo ? [changeUtxo] : []),
  ];
  assertUniqueActiveGroupOwnership(nextUtxos);
  const activeGroupIds = new Set(
    nextUtxos.map((utxo) => utxo.group_id).filter((id): id is string => !!id),
  );
  const sourceGroupIds = new Set(
    transfer.sources
      .map((source) => source.group_id)
      .filter((id): id is string => !!id),
  );
  const destinationGroup = groupFromDestinationAllocations(
    transfer.destination.group_id,
    transfer.destination.allocations,
    transfer.transfer_date,
  );
  const changeGroup = transfer.change
    ? groupFromDestinationAllocations(
        transfer.change.group_id,
        transfer.change.allocations,
        transfer.sources[0]?.received_at ?? transfer.transfer_date,
      )
    : null;
  const outputGroupIds = new Set(
    [transfer.destination.group_id, transfer.change?.group_id].filter(
      (id): id is string => !!id,
    ),
  );
  const nextGroups = [
    ...groups.filter(
      (group) =>
        !outputGroupIds.has(group.id) &&
        (!sourceGroupIds.has(group.id) || activeGroupIds.has(group.id)),
    ),
    destinationGroup,
    ...(changeGroup ? [changeGroup] : []),
  ];
  return {
    transfer: { ...transfer, status: "committed" },
    destinationUtxo,
    destinationGroup,
    changeUtxo,
    changeGroup,
    removedUtxoIds: [...sourceIds],
    nextUtxos,
    nextGroups,
    nextPurchases: syncAllPurchaseGroupIds(purchases, nextGroups),
  };
}

export function canReverseTransfer(
  transfer: Transfer,
  utxos: Utxo[],
  transfers: Transfer[],
  spends: Spend[],
): { ok: true } | { ok: false; reason: string } {
  const outputIds = transferOutputIds(transfer);
  for (const destId of outputIds) {
    const destStillActive = utxos.some((utxo) => utxo.id === destId);
    if (!destStillActive) {
      return {
        ok: false,
        reason: "A transfer output is no longer active (spent or moved again).",
      };
    }

    const laterTransfer = transfers.some(
      (item) =>
        item.id !== transfer.id &&
        item.sources.some((source) => source.utxo_id === destId),
    );
    if (laterTransfer) {
      return {
        ok: false,
        reason: "A transfer output was moved onward; reverse that transfer first.",
      };
    }

    const spent = spends.some(
      (spend) =>
        spend.utxo_ids.includes(destId) ||
        spend.utxo_disposals?.some((d) => d.utxo_id === destId),
    );
    if (spent) {
      return {
        ok: false,
        reason: "A transfer output was spent; reverse the spend first.",
      };
    }
  }

  for (const source of transfer.sources) {
    if (utxos.some((utxo) => utxo.id === source.utxo_id)) {
      return {
        ok: false,
        reason: `Source UTXO ${source.utxo_id} is already active; cannot reverse safely.`,
      };
    }
  }

  return { ok: true };
}

export function reverseTransfer(
  transfer: Transfer,
  utxos: Utxo[],
  groups: PurchaseGroup[],
  purchases: Purchase[],
  transfers: Transfer[],
  spends: Spend[],
): ReverseTransferResult {
  const guard = canReverseTransfer(transfer, utxos, transfers, spends);
  if (!guard.ok) {
    throw new Error(guard.reason);
  }

  const outputIds = new Set(transferOutputIds(transfer));
  const outputGroupIds = new Set(
    [transfer.destination.group_id, transfer.change?.group_id].filter(
      (id): id is string => !!id,
    ),
  );
  const restoredUtxos = transfer.sources.map(restoreUtxoFromSource);
  const nextUtxos = [
    ...utxos.filter((utxo) => !outputIds.has(utxo.id)),
    ...restoredUtxos,
  ];
  const restoredSnapshots = new Map<string, PurchaseGroup>();
  for (const source of transfer.sources) {
    if (source.group_snapshot) {
      restoredSnapshots.set(source.group_snapshot.id, structuredClone(source.group_snapshot));
    }
  }
  const nextGroups = [
    ...groups.filter(
      (group) =>
        !outputGroupIds.has(group.id) && !restoredSnapshots.has(group.id),
    ),
    ...restoredSnapshots.values(),
  ];
  const nextPurchases = syncAllPurchaseGroupIds(purchases, nextGroups);
  const nextTransfers = transfers.filter((item) => item.id !== transfer.id);

  return {
    restoredUtxos,
    nextUtxos,
    nextGroups,
    nextPurchases,
    nextTransfers,
  };
}

export function reconcileReverseProjection(
  transfer: Transfer,
  utxos: Utxo[],
  groups: PurchaseGroup[],
  purchases: Purchase[],
  transfers: Transfer[],
): ReverseTransferResult {
  const restoredUtxos = transfer.sources.map(restoreUtxoFromSource);
  const restoredIds = new Set(restoredUtxos.map((utxo) => utxo.id));
  const outputIds = new Set(transferOutputIds(transfer));
  const nextUtxos = [
    ...utxos.filter(
      (utxo) => !outputIds.has(utxo.id) && !restoredIds.has(utxo.id),
    ),
    ...restoredUtxos,
  ];
  const snapshots = new Map<string, PurchaseGroup>();
  transfer.sources.forEach((source) => {
    if (source.group_snapshot) snapshots.set(source.group_snapshot.id, source.group_snapshot);
  });
  const outputGroupIds = new Set(
    [transfer.destination.group_id, transfer.change?.group_id].filter(
      (id): id is string => !!id,
    ),
  );
  const nextGroups = [
    ...groups.filter(
      (group) => !outputGroupIds.has(group.id) && !snapshots.has(group.id),
    ),
    ...snapshots.values(),
  ];
  return {
    restoredUtxos,
    nextUtxos,
    nextGroups,
    nextPurchases: syncAllPurchaseGroupIds(purchases, nextGroups),
    nextTransfers: transfers.filter((item) => item.id !== transfer.id),
  };
}

function assertSafeSats(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a nonnegative safe integer`);
  }
}

function sumSafeSats(values: number[], label: string): number {
  let total = 0;
  for (const value of values) {
    assertSafeSats(value, label);
    total += value;
    assertSafeSats(total, label);
  }
  return total;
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

/** Preview rows for the transfer UI lot table. */
export function previewTransferLots(
  utxos: Utxo[],
  groups: PurchaseGroup[],
  purchases: Purchase[],
  sourceUtxoIds: string[],
  networkFeesSats: number,
  sendAmountSats?: number | null,
): {
  sourceSats: number;
  feesSats: number;
  destinationSats: number;
  changeSats: number;
  maxSendable: number;
  lotsIn: TransferLot[];
  lotsOut: TransferLot[];
  changeLots: TransferLot[];
} {
  const sources = sourceUtxoIds
    .map((id) => utxos.find((u) => u.id === id))
    .filter((u): u is Utxo => !!u);
  const sourceSats = sources.reduce((sum, u) => sum + u.amount_sats, 0);
  const feesSats = Math.max(0, Math.trunc(networkFeesSats));
  const maxSendable = Math.max(0, sourceSats - feesSats);
  const destinationSats =
    sendAmountSats == null
      ? maxSendable
      : Math.min(maxSendable, Math.max(0, Math.trunc(sendAmountSats)));
  const lotsIn = mergeLots(
    sources.flatMap((utxo) => resolveSourceLots(utxo, groups, purchases)),
  );
  const { remaining } = applyNetworkFeesToLots(lotsIn, feesSats);
  const { taken, leftover } = splitLots(remaining, destinationSats);
  return {
    sourceSats,
    feesSats,
    destinationSats,
    changeSats: Math.max(0, maxSendable - destinationSats),
    maxSendable,
    lotsIn,
    lotsOut: taken,
    changeLots: leftover,
  };
}
