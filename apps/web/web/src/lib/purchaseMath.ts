/** What a new purchase and an assignment to a coin look like, for previews. The server decides what is stored. */
import type { Purchase, PurchaseGroup, Utxo } from "./appData";
import { splitGrossWithFees, syncAllPurchaseGroupIds, unassignedSatsForPurchase } from "./purchaseAllocations";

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
