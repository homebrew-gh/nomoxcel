import type { AppDataRecord } from "./api";

export const D_TAG_PURCHASES = "io.nomoxcel.utxo.purchases";
export const D_TAG_UTXOS = "io.nomoxcel.utxo.utxos";
export const D_TAG_WALLETS = "io.nomoxcel.utxo.wallets";
export const D_TAG_FUNDS = "io.nomoxcel.utxo.funds";
export const D_TAG_PURCHASE_GROUPS = "io.nomoxcel.utxo.purchase_groups";
export const D_TAG_SPENDS = "io.nomoxcel.utxo.spends";
export const D_TAG_TRANSFERS = "io.nomoxcel.utxo.transfers";
export const D_TAG_TAX_PROFILE = "io.nomoxcel.utxo.tax_profile";
export const D_TAG_SAVINGS_GOALS = "io.nomoxcel.utxo.savings_goals";
const SHARD_COUNT = 4;

export type Purchase = {
  id: string;
  exchange: string;
  purchase_date: string;
  btc_amount_sats: number;
  btc_price_usd: number;
  reference_number?: string | null;
  group_id?: string | null;
};

export type Utxo = {
  id: string;
  txid: string;
  vout: number;
  amount_sats: number;
  label?: string | null;
  block_height?: number | null;
  derivation_hint?: string | null;
  wallet_id?: string | null;
  address?: string | null;
  cost_basis_usd?: number | null;
  fees_sats?: number | null;
  group_id?: string | null;
  received_at?: string | null;
  fund_id?: string | null;
};

export type Wallet = {
  id: string;
  name: string;
  created_at?: string | null;
  archived_at?: string | null;
};

export type Fund = {
  id: string;
  name: string;
  created_at?: string | null;
};

export type PurchaseAllocation = {
  purchase_id: string | null;
  sats: number;
  fees_sats?: number | null;
  acquired_at?: string | null;
  basis_usd_total?: number | null;
  is_fallback?: boolean | null;
};

export type PurchaseGroup = {
  id: string;
  name: string;
  purchase_ids: string[];
  /** Per-purchase sats assigned to the UTXO linked to this group. When omitted, [purchase_ids] are fully allocated. */
  allocations?: PurchaseAllocation[] | null;
  created_at?: string | null;
};

export type UtxoDisposal = {
  utxo_id: string;
  sats_disposed: number;
  cost_basis_usd?: number | null;
  lots?: DisposalLotSnapshot[] | null;
};

export type DisposalLotSnapshot = {
  purchase_id: string | null;
  acquired_at: string | null;
  sats_disposed: number;
  basis_usd: number;
  is_fallback: boolean;
};

export type SpendSourceSnapshot = {
  utxo: Utxo;
  group_snapshot: PurchaseGroup | null;
};

export type Spend = {
  id: string;
  operation_id?: string;
  status?: "intent" | "committed";
  revision?: number;
  utxo_ids: string[];
  total_sats: number;
  sell_price_usd: number;
  exchange_vendor: string;
  reference_number?: string | null;
  spend_date?: string | null;
  sale_fees_usd?: number | null;
  utxo_disposals?: UtxoDisposal[] | null;
  source_snapshots?: SpendSourceSnapshot[] | null;
  memo?: string | null;
};

/** Lot allocation snapshotted on a transfer source/destination. */
export type TransferAllocation = {
  purchase_id: string | null;
  sats: number;
  fees_sats?: number | null;
  acquired_at?: string | null;
  /** Total USD basis for fallback lots (not $/BTC). */
  basis_usd_total?: number | null;
  is_fallback?: boolean | null;
};

export type TransferSource = {
  utxo_id: string;
  txid: string;
  vout: number;
  address?: string | null;
  wallet_id?: string | null;
  /** Wallet display name captured when the transfer was recorded. */
  wallet_name?: string | null;
  amount_sats: number;
  group_id?: string | null;
  cost_basis_usd?: number | null;
  received_at?: string | null;
  fund_id?: string | null;
  label?: string | null;
  allocations: TransferAllocation[];
  /** Exact group removed from active ownership, restored on reversal. */
  group_snapshot?: PurchaseGroup | null;
};

export type TransferDestination = {
  utxo_id: string;
  txid: string;
  vout: number;
  address?: string | null;
  wallet_id?: string | null;
  /** Wallet display name captured when the transfer was recorded. */
  wallet_name?: string | null;
  fund_id?: string | null;
  amount_sats: number;
  group_id: string;
  label?: string | null;
  allocations: TransferAllocation[];
};

/** Non-sale move/consolidation (N inputs → 1 or 2 outputs). */
export type Transfer = {
  id: string;
  operation_id: string;
  status: "intent" | "committed" | "reversing";
  revision: number;
  transfer_date: string;
  label?: string | null;
  network_fees_sats: number;
  sources: TransferSource[];
  destination: TransferDestination;
  /** Leftover output when only part of the source sats are sent. */
  change?: TransferDestination | null;
};

export type TaxProfile = {
  filing_status: "single" | "married_joint";
  taxable_ordinary_income_usd: number;
  /** Two-letter US state or DC residency code. */
  state: string;
  tax_rules_year: number;
  /** Optional static effective % for states without built-in bracket data (not used for MD). */
  state_cap_gains_rate_pct: number | null;
  /** Optional label for state rate line in calculator results. */
  state_rate_label: string | null;
  /** Optional flat % of net capital gain (county/city/local). */
  local_cap_gains_rate_pct: number | null;
  /** Optional label for local rate line (e.g. county name). */
  local_rate_label: string | null;
  /** Free-form notes about where rates came from. */
  rate_notes: string | null;
  /**
   * Maryland: apply 2% net capital gains surtax when estimated federal AGI exceeds
   * $350,000 (TY2025+). Defaults to true for MD residents.
   */
  apply_md_cap_gains_surtax: boolean;
};

export type SavingsGoalScope = "overall" | "fund" | "wallet";

export type SavingsGoal = {
  id: string;
  name: string;
  scope: SavingsGoalScope;
  fund_id: string | null;
  wallet_id: string | null;
  target_unit: "usd" | "btc";
  target_value: number;
  created_at?: string | null;
};

type SpendListPayload = {
  v: number;
  updated_at: string;
  spends: Spend[];
};

type TransferListPayload = {
  v: number;
  updated_at: string;
  transfers: Transfer[];
};

type TaxProfilePayload = {
  v: number;
  updated_at: string;
  filing_status: TaxProfile["filing_status"];
  taxable_ordinary_income_usd: number;
  state: string;
  tax_rules_year: number;
  state_cap_gains_rate_pct?: number | null;
  state_rate_label?: string | null;
  local_cap_gains_rate_pct?: number | null;
  local_rate_label?: string | null;
  rate_notes?: string | null;
  apply_md_cap_gains_surtax?: boolean | null;
};

type SavingsGoalsPayload = {
  v: number;
  updated_at: string;
  goals: SavingsGoal[];
};

type PurchaseListPayload = {
  v: number;
  updated_at: string;
  purchases: Purchase[];
};

type PurchaseListManifest = {
  v: number;
  updated_at: string;
  chunk_count: number;
};

type PurchaseListChunk = {
  v: number;
  index: number;
  purchases: Purchase[];
};

type UtxoListPayload = {
  v: number;
  updated_at: string;
  utxos: Utxo[];
};

type WalletListPayload = {
  v: number;
  updated_at: string;
  wallets: Wallet[];
};

type FundListPayload = {
  v: number;
  updated_at: string;
  funds: Fund[];
};

type PurchaseGroupListPayload = {
  v: number;
  updated_at: string;
  groups: PurchaseGroup[];
};

export type ParsedRelayData = {
  purchases: Purchase[];
  purchasesUpdatedAt: string | null;
  utxos: Utxo[];
  utxosUpdatedAt: string | null;
  wallets: Wallet[];
  funds: Fund[];
  purchaseGroups: PurchaseGroup[];
  spends: Spend[];
  spendsUpdatedAt: string | null;
  transfers: Transfer[];
  transfersUpdatedAt: string | null;
  taxProfile: TaxProfile | null;
  taxProfileUpdatedAt: string | null;
  savingsGoals: SavingsGoal[];
  savingsGoalsUpdatedAt: string | null;
  recordCount: number;
  decryptedCount: number;
  errors: string[];
};

export function walletDisplayName(
  walletId: string | null | undefined,
  wallets: Wallet[],
): string {
  if (!walletId) return "Unassigned";
  return wallets.find((wallet) => wallet.id === walletId)?.name ?? walletId;
}

export function transferWalletDisplayName(
  walletId: string | null | undefined,
  walletName: string | null | undefined,
  wallets: Wallet[],
): string {
  if (walletName?.trim()) return walletName;
  if (!walletId) return "Unassigned";
  return (
    wallets.find((wallet) => wallet.id === walletId)?.name ??
    `Deleted wallet (${walletId})`
  );
}

export function activeWallets(wallets: Wallet[]): Wallet[] {
  return wallets.filter((wallet) => !wallet.archived_at);
}

export function fundDisplayName(
  fundId: string | null | undefined,
  funds: Fund[],
): string {
  if (!fundId) return "—";
  return funds.find((fund) => fund.id === fundId)?.name ?? fundId;
}

export function parseRelayData(records: AppDataRecord[]): ParsedRelayData {
  const errors = records
    .filter((record) => record.decrypt_error)
    .map((record) => `${record.d_tag ?? record.event_id}: ${record.decrypt_error}`);

  const purchasesResult = parsePurchases(records, errors);
  const utxosResult = parseUtxos(records, errors);
  const wallets = parseWallets(records, errors);
  const funds = parseFunds(records, errors);
  const purchaseGroups = parsePurchaseGroups(records, errors);
  const spendsResult = parseSpends(records, errors);
  const transfersResult = parseTransfers(records, errors);
  const taxProfileResult = parseTaxProfile(records, errors);
  const savingsGoalsResult = parseSavingsGoals(records, errors);

  const purchaseIds = new Set(purchasesResult.purchases.map((purchase) => purchase.id));
  const validatedGroups = purchaseGroups.filter((group, index) => {
    const valid = (group.allocations ?? []).every(
      (allocation) =>
        allocation.purchase_id === null || purchaseIds.has(allocation.purchase_id),
    );
    if (!valid) errors.push(`${D_TAG_PURCHASE_GROUPS}[${index}]: unknown purchase reference`);
    return valid;
  });
  const groupIds = new Set(validatedGroups.map((group) => group.id));
  const referencedUtxos = utxosResult.utxos.filter((utxo, index) => {
    const valid = !utxo.group_id || groupIds.has(utxo.group_id);
    if (!valid) errors.push(`${D_TAG_UTXOS}[${index}]: unknown purchase group reference`);
    return valid;
  });
  const ownersByGroup = new Map<string, Utxo[]>();
  referencedUtxos.forEach((utxo) => {
    if (!utxo.group_id) return;
    ownersByGroup.set(utxo.group_id, [
      ...(ownersByGroup.get(utxo.group_id) ?? []),
      utxo,
    ]);
  });
  const duplicateGroupIds = new Set(
    [...ownersByGroup.entries()]
      .filter(([, owners]) => owners.length > 1)
      .map(([groupId]) => groupId),
  );
  duplicateGroupIds.forEach((groupId) => {
    errors.push(`${D_TAG_UTXOS}: duplicate active ownership for purchase group ${groupId}`);
  });
  const validatedUtxos = referencedUtxos.filter(
    (utxo) => !utxo.group_id || !duplicateGroupIds.has(utxo.group_id),
  );
  return {
    purchases: purchasesResult.purchases,
    purchasesUpdatedAt: purchasesResult.updatedAt,
    utxos: validatedUtxos,
    utxosUpdatedAt: utxosResult.updatedAt,
    wallets,
    funds,
    purchaseGroups: validatedGroups,
    spends: spendsResult.spends,
    spendsUpdatedAt: spendsResult.updatedAt,
    transfers: transfersResult.transfers,
    transfersUpdatedAt: transfersResult.updatedAt,
    taxProfile: taxProfileResult.profile,
    taxProfileUpdatedAt: taxProfileResult.updatedAt,
    savingsGoals: savingsGoalsResult.goals,
    savingsGoalsUpdatedAt: savingsGoalsResult.updatedAt,
    recordCount: records.length,
    decryptedCount: records.filter((record) => record.plaintext).length,
    errors,
  };
}

function parsePurchases(
  records: AppDataRecord[],
  errors: string[],
): { purchases: Purchase[]; updatedAt: string | null } {
  const legacy = parseLegacyPurchases(records, errors);
  const sharded = parseShardedList<Purchase>(
    records,
    D_TAG_PURCHASES,
    "purchases",
    isPurchase,
    errors,
  );

  const shardIds = new Set(sharded.items.map((purchase) => purchase.id));
  const purchases = [
    ...legacy.purchases.filter((purchase) => !shardIds.has(purchase.id)),
    ...sharded.items,
  ];

  return {
    purchases,
    updatedAt: sharded.updatedAt ?? legacy.updatedAt,
  };
}

function parseLegacyPurchases(
  records: AppDataRecord[],
  errors: string[],
): { purchases: Purchase[]; updatedAt: string | null } {
  const main = records.find((record) => record.d_tag === D_TAG_PURCHASES);
  const mainPayload = parseJsonRecord<Partial<PurchaseListPayload | PurchaseListManifest>>(
    main,
    errors,
  );

  if (
    mainPayload &&
    "chunk_count" in mainPayload &&
    typeof mainPayload.chunk_count === "number"
  ) {
    const purchases: Purchase[] = [];
    for (let index = 0; index < mainPayload.chunk_count; index += 1) {
      const chunkTag = `${D_TAG_PURCHASES}.${index}`;
      const chunk = parseJsonRecord<Partial<PurchaseListChunk>>(
        records.find((record) => record.d_tag === chunkTag),
        errors,
      );
      if (chunk && Array.isArray(chunk.purchases)) {
        purchases.push(...chunk.purchases.filter(isPurchase));
      }
    }
    return {
      purchases,
      updatedAt: stringOrNull(mainPayload.updated_at),
    };
  }

  if (mainPayload && "purchases" in mainPayload && Array.isArray(mainPayload.purchases)) {
    return {
      purchases: mainPayload.purchases.filter(isPurchase),
      updatedAt: stringOrNull(mainPayload.updated_at),
    };
  }

  return { purchases: [], updatedAt: null };
}

function parseUtxos(
  records: AppDataRecord[],
  errors: string[],
): { utxos: Utxo[]; updatedAt: string | null } {
  const legacy = parseLegacyUtxos(records, errors);
  const sharded = parseShardedList<Utxo>(
    records,
    D_TAG_UTXOS,
    "utxos",
    isUtxo,
    errors,
  );

  const shardIds = new Set(sharded.items.map((utxo) => utxo.id));
  const utxos = [
    ...legacy.utxos.filter((utxo) => !shardIds.has(utxo.id)),
    ...sharded.items,
  ];

  return {
    utxos: rejectDuplicateIds(utxos, D_TAG_UTXOS, errors),
    updatedAt: sharded.updatedAt ?? legacy.updatedAt,
  };
}

function parseLegacyUtxos(
  records: AppDataRecord[],
  errors: string[],
): { utxos: Utxo[]; updatedAt: string | null } {
  const payload = parseJsonRecord<Partial<UtxoListPayload>>(
    records.find((record) => record.d_tag === D_TAG_UTXOS),
    errors,
  );
  if (!payload || !Array.isArray(payload.utxos)) {
    return { utxos: [], updatedAt: null };
  }
  return {
    utxos: payload.utxos.filter(isUtxo),
    updatedAt: stringOrNull(payload.updated_at),
  };
}

function parseWallets(records: AppDataRecord[], errors: string[]): Wallet[] {
  const payload = parseJsonRecord<Partial<WalletListPayload>>(
    records.find((record) => record.d_tag === D_TAG_WALLETS),
    errors,
  );
  if (!payload || !Array.isArray(payload.wallets)) return [];
  return payload.wallets.filter(isWallet);
}

function parseFunds(records: AppDataRecord[], errors: string[]): Fund[] {
  const payload = parseJsonRecord<Partial<FundListPayload>>(
    records.find((record) => record.d_tag === D_TAG_FUNDS),
    errors,
  );
  if (!payload || !Array.isArray(payload.funds)) return [];
  return payload.funds.filter(isFund);
}

function parsePurchaseGroups(
  records: AppDataRecord[],
  errors: string[],
): PurchaseGroup[] {
  const payload = parseJsonRecord<Partial<PurchaseGroupListPayload>>(
    records.find((record) => record.d_tag === D_TAG_PURCHASE_GROUPS),
    errors,
  );
  if (!payload || !Array.isArray(payload.groups)) return [];
  if (payload.v !== 2) {
    errors.push(`${D_TAG_PURCHASE_GROUPS}: unsupported payload version`);
    return [];
  }
  return rejectDuplicateIds(
    validateList(payload.groups, isPurchaseGroup, D_TAG_PURCHASE_GROUPS, errors),
    D_TAG_PURCHASE_GROUPS,
    errors,
  );
}

function parseSpends(
  records: AppDataRecord[],
  errors: string[],
): { spends: Spend[]; updatedAt: string | null } {
  const sharded = parseShardedList<Spend>(
    records,
    D_TAG_SPENDS,
    "spends",
    isSpend,
    errors,
  );
  const legacy = parseJsonRecord<Partial<SpendListPayload>>(
    records.find((record) => record.d_tag === D_TAG_SPENDS),
    errors,
  );
  const legacySpends = legacy?.spends?.filter(isSpend) ?? [];
  const shardIds = new Set(sharded.items.map((spend) => spend.id));
  const combined = [
    ...legacySpends.filter((spend) => !shardIds.has(spend.id)),
    ...sharded.items,
  ];
  return {
    spends: rejectDuplicateSpendKeys(combined, errors),
    updatedAt: sharded.updatedAt ?? stringOrNull(legacy?.updated_at),
  };
}

function rejectDuplicateSpendKeys(spends: Spend[], errors: string[]): Spend[] {
  const idCounts = new Map<string, number>();
  const operationCounts = new Map<string, number>();
  spends.forEach((spend) => {
    idCounts.set(spend.id, (idCounts.get(spend.id) ?? 0) + 1);
    if (spend.operation_id) {
      operationCounts.set(
        spend.operation_id,
        (operationCounts.get(spend.operation_id) ?? 0) + 1,
      );
    }
  });
  const duplicateIds = new Set(
    [...idCounts].filter(([, count]) => count > 1).map(([id]) => id),
  );
  const duplicateOperations = new Set(
    [...operationCounts]
      .filter(([, count]) => count > 1)
      .map(([operationId]) => operationId),
  );
  duplicateIds.forEach((id) => errors.push(`${D_TAG_SPENDS}: duplicate id ${id}`));
  duplicateOperations.forEach((operationId) =>
    errors.push(`${D_TAG_SPENDS}: duplicate operation_id ${operationId}`),
  );
  return spends.filter(
    (spend) =>
      !duplicateIds.has(spend.id) &&
      (!spend.operation_id || !duplicateOperations.has(spend.operation_id)),
  );
}

function parseTransfers(
  records: AppDataRecord[],
  errors: string[],
): { transfers: Transfer[]; updatedAt: string | null } {
  const payload = parseJsonRecord<Partial<TransferListPayload>>(
    records.find((record) => record.d_tag === D_TAG_TRANSFERS),
    errors,
  );
  if (!payload || !Array.isArray(payload.transfers)) {
    return { transfers: [], updatedAt: null };
  }
  if (payload.v !== 2) {
    errors.push(`${D_TAG_TRANSFERS}: unsupported payload version`);
    return { transfers: [], updatedAt: null };
  }
  const structurallyValid = validateList(
    payload.transfers,
    isTransfer,
    D_TAG_TRANSFERS,
    errors,
  );
  const duplicateKeys = duplicateTransferKeys(structurallyValid);
  duplicateKeys.forEach((key) => {
    errors.push(`${D_TAG_TRANSFERS}: duplicate ${key}`);
  });
  return {
    transfers: structurallyValid.filter(
      (transfer) =>
        !duplicateKeys.has(`id ${transfer.id}`) &&
        !duplicateKeys.has(`operation_id ${transfer.operation_id}`) &&
        !duplicateKeys.has(`destination outpoint ${transfer.destination.utxo_id}`) &&
        !duplicateKeys.has(`destination group ${transfer.destination.group_id}`) &&
        !(
          transfer.change &&
          (duplicateKeys.has(`destination outpoint ${transfer.change.utxo_id}`) ||
            duplicateKeys.has(`destination group ${transfer.change.group_id}`))
        ),
    ),
    updatedAt: stringOrNull(payload.updated_at),
  };
}

function duplicateTransferKeys(transfers: Transfer[]): Set<string> {
  const duplicates = new Set<string>();
  const seen = new Set<string>();
  for (const transfer of transfers) {
    for (const key of [
      `id ${transfer.id}`,
      `operation_id ${transfer.operation_id}`,
      `destination outpoint ${transfer.destination.utxo_id}`,
      `destination group ${transfer.destination.group_id}`,
      ...(transfer.change
        ? [
            `destination outpoint ${transfer.change.utxo_id}`,
            `destination group ${transfer.change.group_id}`,
          ]
        : []),
    ]) {
      if (seen.has(key)) duplicates.add(key);
      seen.add(key);
    }
  }
  return duplicates;
}

function parseTaxProfile(
  records: AppDataRecord[],
  errors: string[],
): { profile: TaxProfile | null; updatedAt: string | null } {
  const payload = parseJsonRecord<Partial<TaxProfilePayload>>(
    records.find((record) => record.d_tag === D_TAG_TAX_PROFILE),
    errors,
  );
  if (!payload || !isTaxProfilePayload(payload)) {
    return { profile: null, updatedAt: null };
  }
  return {
    profile: {
      filing_status: payload.filing_status,
      taxable_ordinary_income_usd: payload.taxable_ordinary_income_usd,
      state: payload.state.trim().toUpperCase(),
      tax_rules_year: payload.tax_rules_year,
      state_cap_gains_rate_pct: normalizeOptionalRate(payload.state_cap_gains_rate_pct),
      state_rate_label: normalizeOptionalLabel(payload.state_rate_label),
      local_cap_gains_rate_pct: normalizeOptionalRate(payload.local_cap_gains_rate_pct),
      local_rate_label: normalizeOptionalLabel(payload.local_rate_label),
      rate_notes: normalizeOptionalLabel(payload.rate_notes),
      apply_md_cap_gains_surtax: normalizeMdCapGainsSurtaxFlag(
        payload.apply_md_cap_gains_surtax,
        payload.state,
      ),
    },
    updatedAt: stringOrNull(payload.updated_at),
  };
}

function parseSavingsGoals(
  records: AppDataRecord[],
  errors: string[],
): { goals: SavingsGoal[]; updatedAt: string | null } {
  const payload = parseJsonRecord<Partial<SavingsGoalsPayload>>(
    records.find((record) => record.d_tag === D_TAG_SAVINGS_GOALS),
    errors,
  );
  if (!payload || !Array.isArray(payload.goals)) {
    return { goals: [], updatedAt: null };
  }
  return {
    goals: payload.goals.filter(isSavingsGoal),
    updatedAt: stringOrNull(payload.updated_at),
  };
}

function parseShardedList<T>(
  records: AppDataRecord[],
  legacyDTag: string,
  listKey: string,
  guard: (value: unknown) => value is T,
  errors: string[],
): { items: T[]; updatedAt: string | null } {
  const items: T[] = [];
  let updatedAt: string | null = null;

  for (let index = 0; index < SHARD_COUNT; index += 1) {
    const shard = parseJsonRecord<Record<string, unknown>>(
      records.find((record) => record.d_tag === `${legacyDTag}.s.${index}`),
      errors,
    );
    const list = shard?.[listKey];
    if (Array.isArray(list)) {
      items.push(...list.filter(guard));
      updatedAt = stringOrNull(shard?.updated_at) ?? updatedAt;
    }
  }

  return { items, updatedAt };
}

function parseJsonRecord<T>(
  record: AppDataRecord | undefined,
  errors: string[],
): T | null {
  if (!record?.plaintext) return null;
  try {
    return JSON.parse(record.plaintext) as T;
  } catch (error) {
    errors.push(
      `${record.d_tag ?? record.event_id}: ${
        error instanceof Error ? error.message : "invalid JSON"
      }`,
    );
    return null;
  }
}

function isPurchase(value: unknown): value is Purchase {
  const item = asObject(value);
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.exchange === "string" &&
    isValidDate(item.purchase_date) &&
    isSafeNonnegativeInteger(item.btc_amount_sats) &&
    isFiniteNonnegative(item.btc_price_usd)
  );
}

function isUtxo(value: unknown): value is Utxo {
  const item = asObject(value);
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.txid === "string" &&
    isSafeNonnegativeInteger(item.vout) &&
    isSafeNonnegativeInteger(item.amount_sats)
  );
}

function isWallet(value: unknown): value is Wallet {
  const item = asObject(value);
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    (item.created_at == null || isValidDate(item.created_at)) &&
    (item.archived_at == null || isValidDate(item.archived_at))
  );
}

function isFund(value: unknown): value is Fund {
  const item = asObject(value);
  return !!item && typeof item.id === "string" && typeof item.name === "string";
}

function isPurchaseGroup(value: unknown): value is PurchaseGroup {
  const item = asObject(value);
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    Array.isArray(item.purchase_ids) &&
    item.purchase_ids.every((id) => typeof id === "string") &&
    new Set(item.purchase_ids).size === item.purchase_ids.length &&
    (item.allocations == null ||
      (Array.isArray(item.allocations) &&
        item.allocations.every(isPurchaseAllocation)))
  );
}

function isSpend(value: unknown): value is Spend {
  const item = asObject(value);
  return (
    !!item &&
    typeof item.id === "string" &&
    (item.operation_id === undefined ||
      (typeof item.operation_id === "string" && item.operation_id.length > 0)) &&
    (item.status === undefined ||
      item.status === "intent" ||
      item.status === "committed") &&
    (item.revision === undefined ||
      (isSafeNonnegativeInteger(item.revision) && item.revision > 0)) &&
    Array.isArray(item.utxo_ids) &&
    item.utxo_ids.every((id) => typeof id === "string") &&
    new Set(item.utxo_ids).size === item.utxo_ids.length &&
    isSafeNonnegativeInteger(item.total_sats) &&
    isFiniteNonnegative(item.sell_price_usd) &&
    typeof item.exchange_vendor === "string" &&
    (item.utxo_disposals == null ||
      (Array.isArray(item.utxo_disposals) &&
        item.utxo_disposals.every(isUtxoDisposal) &&
        new Set(item.utxo_disposals.map((row) => row.utxo_id)).size ===
          item.utxo_disposals.length &&
        safeIntegerSum(
          item.utxo_disposals.map((row) => row.sats_disposed),
        ) === item.total_sats)) &&
    (item.source_snapshots == null ||
      (Array.isArray(item.source_snapshots) &&
        item.source_snapshots.every(isSpendSourceSnapshot) &&
        new Set(
          item.source_snapshots.map(
            (snapshot) => (snapshot as SpendSourceSnapshot).utxo.id,
          ),
        ).size === item.source_snapshots.length)) &&
    ((item.operation_id === undefined &&
      item.status === undefined &&
      item.revision === undefined &&
      item.source_snapshots == null) ||
      (typeof item.operation_id === "string" &&
        (item.status === "intent" || item.status === "committed") &&
        isSafeNonnegativeInteger(item.revision) &&
        item.revision > 0 &&
        Array.isArray(item.source_snapshots) &&
        item.source_snapshots.length === item.utxo_ids.length &&
        spendLifecycleSnapshotsMatch(item)))
  );
}

const TRANSFER_KEYS = new Set([
  "id",
  "operation_id",
  "status",
  "revision",
  "transfer_date",
  "label",
  "network_fees_sats",
  "sources",
  "destination",
  "change",
]);
const TRANSFER_SOURCE_KEYS = new Set([
  "utxo_id",
  "txid",
  "vout",
  "address",
  "wallet_id",
  "wallet_name",
  "amount_sats",
  "group_id",
  "cost_basis_usd",
  "received_at",
  "fund_id",
  "label",
  "allocations",
  "group_snapshot",
]);
const TRANSFER_DESTINATION_KEYS = new Set([
  "utxo_id",
  "txid",
  "vout",
  "address",
  "wallet_id",
  "wallet_name",
  "fund_id",
  "amount_sats",
  "group_id",
  "label",
  "allocations",
]);
const TRANSFER_ALLOCATION_KEYS = new Set([
  "purchase_id",
  "sats",
  "fees_sats",
  "acquired_at",
  "basis_usd_total",
  "is_fallback",
]);
const GROUP_SNAPSHOT_KEYS = new Set([
  "id",
  "name",
  "purchase_ids",
  "allocations",
  "created_at",
]);

function isTransferAllocation(value: unknown): value is TransferAllocation {
  const item = asObject(value);
  return (
    !!item &&
    hasOnlyKeys(item, TRANSFER_ALLOCATION_KEYS) &&
    (item.purchase_id === null || typeof item.purchase_id === "string") &&
    isSafeNonnegativeInteger(item.sats) &&
    optionalSafeNonnegativeInteger(item.fees_sats) &&
    optionalFiniteNonnegative(item.basis_usd_total) &&
    (item.acquired_at == null || isValidDate(item.acquired_at)) &&
    (item.purchase_id !== null ||
      (item.is_fallback === true &&
        isValidDate(item.acquired_at) &&
        isFiniteNonnegative(item.basis_usd_total)))
  );
}

function isTransferSource(value: unknown): value is TransferSource {
  const item = asObject(value);
  return (
    !!item &&
    hasOnlyKeys(item, TRANSFER_SOURCE_KEYS) &&
    typeof item.utxo_id === "string" &&
    typeof item.txid === "string" &&
    isSafeNonnegativeInteger(item.vout) &&
    optionalNullableString(item.wallet_id) &&
    optionalNullableString(item.wallet_name) &&
    isSafeNonnegativeInteger(item.amount_sats) &&
    Array.isArray(item.allocations) &&
    item.allocations.every(isTransferAllocation) &&
    groupSnapshotMatchesSource(
      item.group_snapshot,
      item.group_id,
      item.amount_sats,
      item.allocations,
    ) &&
    safeIntegerSum(item.allocations.map((allocation) => allocation.sats)) ===
      item.amount_sats
  );
}

function groupSnapshotMatchesSource(
  snapshot: unknown,
  groupId: unknown,
  amountSats: unknown,
  sourceAllocations: unknown,
): boolean {
  if (snapshot == null) return true;
  if (
    !isPurchaseGroupSnapshot(snapshot) ||
    typeof groupId !== "string" ||
    snapshot.id !== groupId
  ) {
    return false;
  }
  return (
    safeIntegerSum(snapshot.allocations?.map((allocation) => allocation.sats) ?? []) ===
      amountSats &&
    normalizedAllocationsEqual(
      snapshot.allocations ?? [],
      Array.isArray(sourceAllocations)
        ? (sourceAllocations as TransferAllocation[])
        : [],
    )
  );
}

function isTransferDestination(value: unknown): value is TransferDestination {
  const item = asObject(value);
  return (
    !!item &&
    hasOnlyKeys(item, TRANSFER_DESTINATION_KEYS) &&
    typeof item.utxo_id === "string" &&
    typeof item.txid === "string" &&
    isSafeNonnegativeInteger(item.vout) &&
    optionalNullableString(item.wallet_id) &&
    optionalNullableString(item.wallet_name) &&
    isSafeNonnegativeInteger(item.amount_sats) &&
    typeof item.group_id === "string" &&
    Array.isArray(item.allocations) &&
    item.allocations.every(isTransferAllocation)
  );
}

function isTransfer(value: unknown): value is Transfer {
  const item = asObject(value);
  return (
    !!item &&
    hasOnlyKeys(item, TRANSFER_KEYS) &&
    typeof item.id === "string" &&
    item.id.length > 0 &&
    typeof item.operation_id === "string" &&
    item.operation_id.length > 0 &&
    (item.status === "intent" ||
      item.status === "committed" ||
      item.status === "reversing") &&
    isSafeNonnegativeInteger(item.revision) &&
    item.revision > 0 &&
    isValidDate(item.transfer_date) &&
    isSafeNonnegativeInteger(item.network_fees_sats) &&
    Array.isArray(item.sources) &&
    item.sources.length > 0 &&
    item.sources.every(isTransferSource) &&
    new Set(item.sources.map((source) => source.utxo_id)).size ===
      item.sources.length &&
    uniqueNonNullStrings(item.sources.map((source) => source.group_id)) &&
    isTransferDestination(item.destination) &&
    (item.change == null || isTransferDestination(item.change)) &&
    (item.change == null ||
      (item.change.utxo_id !== item.destination.utxo_id &&
        item.change.group_id !== item.destination.group_id)) &&
    transferArithmeticValid(
      item.sources,
      item.destination,
      item.network_fees_sats,
      item.change ?? null,
    )
  );
}

function uniqueNonNullStrings(values: (string | null | undefined)[]): boolean {
  const present = values.filter((value): value is string => Boolean(value));
  return new Set(present).size === present.length;
}

function transferArithmeticValid(
  sources: TransferSource[],
  destination: TransferDestination,
  networkFeesSats: number,
  change: TransferDestination | null,
): boolean {
  const sourceSats = safeIntegerSum(sources.map((source) => source.amount_sats));
  const destinationSats = safeIntegerSum(
    destination.allocations.map((allocation) => allocation.sats),
  );
  const changeSats = change
    ? safeIntegerSum(change.allocations.map((allocation) => allocation.sats))
    : 0;
  const allocationFees = safeIntegerSum([
    ...destination.allocations.map((allocation) => allocation.fees_sats ?? 0),
    ...(change?.allocations.map((allocation) => allocation.fees_sats ?? 0) ??
      []),
  ]);
  const outputsPlusFees = safeIntegerSum([
    destination.amount_sats,
    change?.amount_sats ?? 0,
    networkFeesSats,
  ]);
  return (
    sourceSats != null &&
    destinationSats === destination.amount_sats &&
    (change == null || changeSats === change.amount_sats) &&
    allocationFees === networkFeesSats &&
    outputsPlusFees === sourceSats
  );
}

function isPurchaseGroupSnapshot(value: unknown): value is PurchaseGroup {
  const item = asObject(value);
  if (
    !item ||
    !hasOnlyKeys(item, GROUP_SNAPSHOT_KEYS) ||
    typeof item.id !== "string" ||
    item.id.length === 0 ||
    typeof item.name !== "string" ||
    !Array.isArray(item.purchase_ids) ||
    !item.purchase_ids.every((id) => typeof id === "string" && id.length > 0) ||
    new Set(item.purchase_ids).size !== item.purchase_ids.length ||
    !Array.isArray(item.allocations) ||
    !item.allocations.every(isPurchaseAllocation) ||
    !isValidDate(item.created_at)
  ) {
    return false;
  }
  const allocationPurchaseIds = item.allocations
    .map((allocation) => allocation.purchase_id)
    .filter((id): id is string => typeof id === "string");
  const purchaseIds = item.purchase_ids as string[];
  return (
    new Set(allocationPurchaseIds).size === allocationPurchaseIds.length &&
    allocationPurchaseIds.length === purchaseIds.length &&
    allocationPurchaseIds.every((id) => purchaseIds.includes(id))
  );
}

function isPurchaseAllocation(value: unknown): value is PurchaseAllocation {
  return isTransferAllocation(value);
}

function normalizedAllocationsEqual(
  left: TransferAllocation[],
  right: TransferAllocation[],
): boolean {
  const normalize = (allocation: TransferAllocation) => ({
    purchase_id: allocation.purchase_id,
    sats: allocation.sats,
    fees_sats: allocation.fees_sats ?? 0,
    acquired_at: allocation.acquired_at ?? null,
    basis_usd_total: allocation.basis_usd_total ?? null,
    is_fallback: allocation.is_fallback ?? allocation.purchase_id === null,
  });
  const key = (allocation: TransferAllocation) =>
    JSON.stringify(normalize(allocation));
  return [...left].map(key).sort().join("\n") ===
    [...right].map(key).sort().join("\n");
}

function isUtxoDisposal(value: unknown): value is UtxoDisposal {
  const item = asObject(value);
  return (
    !!item &&
    typeof item.utxo_id === "string" &&
    isSafeNonnegativeInteger(item.sats_disposed) &&
    item.sats_disposed > 0 &&
    optionalFiniteNonnegative(item.cost_basis_usd) &&
    (item.lots == null ||
      (Array.isArray(item.lots) &&
        item.lots.every((lot) => {
          const row = asObject(lot);
          return (
            !!row &&
            (row.purchase_id === null || typeof row.purchase_id === "string") &&
            (row.acquired_at === null || isValidDate(row.acquired_at)) &&
            isSafeNonnegativeInteger(row.sats_disposed) &&
            row.sats_disposed > 0 &&
            isFiniteNonnegative(row.basis_usd) &&
            typeof row.is_fallback === "boolean"
          );
        }) &&
        item.lots.reduce(
          (sum, lot) => sum + (asObject(lot)?.sats_disposed as number),
          0,
        ) === item.sats_disposed))
  );
}

function isSpendSourceSnapshot(value: unknown): value is SpendSourceSnapshot {
  const item = asObject(value);
  if (
    !item ||
    !hasOnlyKeys(item, new Set(["utxo", "group_snapshot"])) ||
    !isUtxo(item.utxo)
  ) {
    return false;
  }
  const utxoGroupId = asObject(item.utxo)?.group_id;
  if (item.group_snapshot === null) return utxoGroupId == null;
  const group = asObject(item.group_snapshot);
  return (
    isPurchaseGroupSnapshot(item.group_snapshot) &&
    typeof group?.id === "string" &&
    group.id === (asObject(item.utxo)?.group_id ?? null)
  );
}

function spendLifecycleSnapshotsMatch(
  item: Record<string, unknown>,
): boolean {
  if (
    !Array.isArray(item.utxo_ids) ||
    !Array.isArray(item.utxo_disposals) ||
    !Array.isArray(item.source_snapshots)
  ) {
    return false;
  }
  const ids = [...item.utxo_ids].sort().join("\n");
  const disposalIds = item.utxo_disposals
    .map((value) => asObject(value)?.utxo_id)
    .sort()
    .join("\n");
  const sourceIds = item.source_snapshots
    .map((value) => asObject(asObject(value)?.utxo)?.id)
    .sort()
    .join("\n");
  return (
    ids === disposalIds &&
    ids === sourceIds &&
    item.utxo_disposals.every((value) => {
      const disposal = asObject(value);
      return disposal && Array.isArray(disposal.lots) && disposal.lots.length > 0;
    })
  );
}

function isTaxProfilePayload(value: Partial<TaxProfilePayload>): value is TaxProfilePayload {
  return (
    typeof value.filing_status === "string" &&
    (value.filing_status === "single" || value.filing_status === "married_joint") &&
    typeof value.taxable_ordinary_income_usd === "number" &&
    typeof value.state === "string" &&
    typeof value.tax_rules_year === "number"
  );
}

function isSavingsGoal(value: unknown): value is SavingsGoal {
  const item = asObject(value);
  return (
    !!item &&
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    (item.scope === "overall" || item.scope === "fund" || item.scope === "wallet") &&
    (item.fund_id === null || typeof item.fund_id === "string") &&
    (item.wallet_id === null || typeof item.wallet_id === "string") &&
    (item.target_unit === "usd" || item.target_unit === "btc") &&
    typeof item.target_value === "number" &&
    item.target_value > 0
  );
}

function normalizeOptionalRate(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

function normalizeOptionalLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeMdCapGainsSurtaxFlag(
  value: unknown,
  state: string,
): boolean {
  if (typeof value === "boolean") return value;
  return state.trim().toUpperCase() === "MD";
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function isSafeNonnegativeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
}

function optionalSafeNonnegativeInteger(value: unknown): boolean {
  return value == null || isSafeNonnegativeInteger(value);
}

function isFiniteNonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function optionalFiniteNonnegative(value: unknown): boolean {
  return value == null || isFiniteNonnegative(value);
}

function optionalNullableString(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

function safeIntegerSum(values: number[]): number | null {
  let total = 0;
  for (const value of values) {
    total += value;
    if (!Number.isSafeInteger(total) || total < 0) return null;
  }
  return total;
}

function isValidDate(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && !Number.isNaN(Date.parse(value));
}

function validateList<T>(
  values: unknown[],
  guard: (value: unknown) => value is T,
  label: string,
  errors: string[],
): T[] {
  const valid: T[] = [];
  values.forEach((value, index) => {
    if (guard(value)) valid.push(value);
    else errors.push(`${label}[${index}]: invalid record`);
  });
  return valid;
}

function rejectDuplicateIds<T extends { id: string }>(
  values: T[],
  label: string,
  errors: string[],
): T[] {
  const counts = new Map<string, number>();
  values.forEach((value) => counts.set(value.id, (counts.get(value.id) ?? 0) + 1));
  const duplicates = new Set(
    [...counts.entries()].filter(([, count]) => count > 1).map(([id]) => id),
  );
  duplicates.forEach((id) => errors.push(`${label}: duplicate id ${id}`));
  return values.filter((value) => !duplicates.has(value.id));
}
