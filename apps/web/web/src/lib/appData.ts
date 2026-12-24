/** The records the screens show, and their names. `lib/server/records.ts` fills them from the server. */
export type Purchase = {
  id: string;
  exchange: string;
  purchase_date: string;
  btc_amount_sats: number;
  btc_price_usd: number;
  reference_number?: string | null;
  group_id?: string | null;
  /** Sats already used up that no lot shows any more. */
  used_elsewhere_sats?: number;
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

/** Everything the screens show. */
export type HouseholdRecords = {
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
