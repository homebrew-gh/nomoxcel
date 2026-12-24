/** The household's records and the changes to them, for every screen. `server/ServerData.tsx` fills it. */
import { createContext, useContext } from "react";
import type { HouseholdRecords, SavingsGoal, TaxProfile } from "./appData";
import type { AssignPurchasesInput } from "./purchaseMath";
import type { RecordSpendInput } from "./spendMath";
import type { ApplyTransferInput } from "./transferMath";

export type HouseholdDataValue = HouseholdRecords & {
  loading: boolean;
  error: string | null;
  loadedAt: string | null;
  syncing: boolean;
  syncError: string | null;
  reload: () => Promise<void>;
  addPurchase: (input: {
    exchange: string;
    purchaseDate: string;
    btcAmountSats: number;
    btcPriceUsd: number;
    referenceNumber?: string | null;
  }) => Promise<void>;
  addPurchasesBulk: (
    inputs: {
      exchange: string;
      purchaseDate: string;
      btcAmountSats: number;
      btcPriceUsd: number;
      referenceNumber?: string | null;
    }[],
  ) => Promise<void>;
  updatePurchase: (input: {
    id: string;
    exchange: string;
    purchaseDate: string;
    btcAmountSats: number;
    btcPriceUsd: number;
    referenceNumber?: string | null;
  }) => Promise<void>;
  deletePurchase: (purchaseId: string) => Promise<void>;
  assignPurchasesToUtxo: (input: AssignPurchasesInput) => Promise<void>;
  updateUtxo: (input: {
    id: string;
    address?: string | null;
    label?: string | null;
    amountSats: number;
    receivedAt?: string | null;
    walletId?: string | null;
    fundId?: string | null;
  }) => Promise<void>;
  deleteUtxo: (utxoId: string) => Promise<void>;
  updateSpend: (input: {
    id: string;
    sellPriceUsd: number;
    saleFeesUsd?: number | null;
    exchangeVendor: string;
    referenceNumber?: string | null;
    spendDate?: string | null;
    memo?: string | null;
  }) => Promise<void>;
  recordSpend: (input: RecordSpendInput) => Promise<void>;
  deleteSpend: (spendId: string) => Promise<void>;
  applyTransfer: (input: ApplyTransferInput) => Promise<void>;
  reverseTransferById: (transferId: string) => Promise<void>;
  saveTaxProfile: (profile: TaxProfile) => Promise<void>;
  saveSavingsGoals: (goals: SavingsGoal[]) => Promise<void>;
  clearSyncError: () => void;
};

export const HouseholdDataContext = createContext<HouseholdDataValue | null>(null);

export function useHouseholdData(): HouseholdDataValue {
  const ctx = useContext(HouseholdDataContext);
  if (!ctx) {
    throw new Error("useHouseholdData must be used inside <ServerDataProvider>");
  }
  return ctx;
}
