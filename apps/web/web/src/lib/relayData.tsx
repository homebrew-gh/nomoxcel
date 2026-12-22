import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, api } from "./api";
import {
  parseRelayData,
  type Fund,
  type ParsedRelayData,
  type Purchase,
  type PurchaseGroup,
  type SavingsGoal,
  type Spend,
  type TaxProfile,
  type Transfer,
  type Utxo,
  type Wallet,
} from "./appData";
import {
  createPurchase,
  publishAddPurchase,
  publishAddPurchases,
  computeAssignPurchasesResult,
  publishAssignPurchasesResult,
  publishApplyTransfer,
  publishDeletePurchase,
  publishDeleteSpend,
  publishDeleteUtxo,
  publishFinalizePendingTransferDestination,
  publishReconcileSpendIntents,
  publishRecordSpend,
  publishReverseTransfer,
  publishUpdatePurchase,
  publishUpdateSpend,
  publishUpdateUtxo,
  type AssignPurchasesInput,
  type RecordSpendInput,
} from "./relayMutations";
import { reverseSpendOnUtxos } from "./spendReverse";
import { reverseSpendProjection } from "./spendMath";
import { publishTaxProfile } from "./taxProfile";
import { publishSavingsGoals } from "./savingsGoals";
import type { ApplyTransferInput } from "./transferMath";

type RelayDataContextValue = ParsedRelayData & {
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
  finalizeTransferDestination: (
    transferId: string,
    txid: string,
    vout: number,
  ) => Promise<void>;
  saveTaxProfile: (profile: TaxProfile) => Promise<void>;
  saveSavingsGoals: (goals: SavingsGoal[]) => Promise<void>;
  clearSyncError: () => void;
};

const RelayDataContext = createContext<RelayDataContextValue | null>(null);

function applyParsed(parsed: ParsedRelayData) {
  return {
    purchases: parsed.purchases,
    utxos: parsed.utxos,
    wallets: parsed.wallets,
    funds: parsed.funds,
    purchaseGroups: parsed.purchaseGroups,
    spends: parsed.spends,
    spendsUpdatedAt: parsed.spendsUpdatedAt,
    transfers: parsed.transfers,
    transfersUpdatedAt: parsed.transfersUpdatedAt,
    taxProfile: parsed.taxProfile,
    taxProfileUpdatedAt: parsed.taxProfileUpdatedAt,
    savingsGoals: parsed.savingsGoals,
    savingsGoalsUpdatedAt: parsed.savingsGoalsUpdatedAt,
    purchasesUpdatedAt: parsed.purchasesUpdatedAt,
    utxosUpdatedAt: parsed.utxosUpdatedAt,
    recordCount: parsed.recordCount,
    decryptedCount: parsed.decryptedCount,
    errors: parsed.errors,
  };
}

export function RelayDataProvider({ children }: { children: ReactNode }) {
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [utxos, setUtxos] = useState<Utxo[]>([]);
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [funds, setFunds] = useState<Fund[]>([]);
  const [purchaseGroups, setPurchaseGroups] = useState<PurchaseGroup[]>([]);
  const [spends, setSpends] = useState<Spend[]>([]);
  const [spendsUpdatedAt, setSpendsUpdatedAt] = useState<string | null>(null);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [transfersUpdatedAt, setTransfersUpdatedAt] = useState<string | null>(null);
  const [taxProfile, setTaxProfile] = useState<TaxProfile | null>(null);
  const [taxProfileUpdatedAt, setTaxProfileUpdatedAt] = useState<string | null>(null);
  const [savingsGoals, setSavingsGoals] = useState<SavingsGoal[]>([]);
  const [savingsGoalsUpdatedAt, setSavingsGoalsUpdatedAt] = useState<string | null>(null);
  const [purchasesUpdatedAt, setPurchasesUpdatedAt] = useState<string | null>(null);
  const [utxosUpdatedAt, setUtxosUpdatedAt] = useState<string | null>(null);
  const [recordCount, setRecordCount] = useState(0);
  const [decryptedCount, setDecryptedCount] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  const inflight = useRef<Promise<void> | null>(null);
  const generation = useRef(0);
  const purchasesRef = useRef(purchases);
  const utxosRef = useRef(utxos);
  const walletsRef = useRef(wallets);
  const purchaseGroupsRef = useRef(purchaseGroups);
  const spendsRef = useRef(spends);
  const transfersRef = useRef(transfers);
  const taxProfileRef = useRef(taxProfile);
  const savingsGoalsRef = useRef(savingsGoals);

  purchasesRef.current = purchases;
  utxosRef.current = utxos;
  walletsRef.current = wallets;
  purchaseGroupsRef.current = purchaseGroups;
  spendsRef.current = spends;
  transfersRef.current = transfers;
  taxProfileRef.current = taxProfile;
  savingsGoalsRef.current = savingsGoals;

  const syncFromParsed = useCallback((parsed: ParsedRelayData) => {
    const next = applyParsed(parsed);
    setPurchases(next.purchases);
    setUtxos(next.utxos);
    setWallets(next.wallets);
    setFunds(next.funds);
    setPurchaseGroups(next.purchaseGroups);
    setSpends(next.spends);
    setSpendsUpdatedAt(next.spendsUpdatedAt);
    setTransfers(next.transfers);
    setTransfersUpdatedAt(next.transfersUpdatedAt);
    setTaxProfile(next.taxProfile);
    setTaxProfileUpdatedAt(next.taxProfileUpdatedAt);
    setSavingsGoals(next.savingsGoals);
    setSavingsGoalsUpdatedAt(next.savingsGoalsUpdatedAt);
    setPurchasesUpdatedAt(next.purchasesUpdatedAt);
    setUtxosUpdatedAt(next.utxosUpdatedAt);
    setRecordCount(next.recordCount);
    setDecryptedCount(next.decryptedCount);
    setErrors(next.errors);
  }, []);

  const reload = useCallback(async () => {
    if (inflight.current) {
      return inflight.current;
    }

    const run = (async () => {
      const gen = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const next = await api.listAppData();
        if (gen !== generation.current) return;
        let parsed = parseRelayData(next);
        if (parsed.spends.some((spend) => spend.status === "intent")) {
          const reconciled = await publishReconcileSpendIntents(
            parsed.utxos,
            parsed.purchaseGroups,
            parsed.purchases,
            parsed.spends,
          );
          parsed = {
            ...parsed,
            utxos: reconciled.utxos,
            purchaseGroups: reconciled.groups,
            purchases: reconciled.purchases,
            spends: reconciled.spends,
          };
        }
        for (const transfer of parsed.transfers) {
          const pendingId = `pending#${transfer.operation_id}`;
          if (
            transfer.destination.txid === "pending" ||
            !parsed.utxos.some((utxo) => utxo.id === pendingId) ||
            parsed.utxos.some(
              (utxo) => utxo.id === transfer.destination.utxo_id,
            )
          ) {
            continue;
          }
          const finalized = await publishFinalizePendingTransferDestination(
            parsed.utxos,
            parsed.transfers,
            transfer.id,
            transfer.destination.txid,
            transfer.destination.vout,
          );
          parsed = {
            ...parsed,
            utxos: finalized.nextUtxos,
            transfers: finalized.nextTransfers,
          };
        }
        syncFromParsed(parsed);
      } catch (err) {
        if (gen !== generation.current) return;
        setError(
          err instanceof ApiError ? err.message : "Could not load relay data.",
        );
      } finally {
        if (gen === generation.current) {
          setLoading(false);
          setLoadedAt(new Date().toISOString());
        }
      }
    })();

    inflight.current = run;
    try {
      await run;
    } finally {
      if (inflight.current === run) {
        inflight.current = null;
      }
    }
  }, [syncFromParsed]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const runOptimistic = useCallback(
    async (
      mutate: () => void,
      revert: () => void,
      publish: () => Promise<void>,
    ) => {
      mutate();
      setSyncing(true);
      setSyncError(null);
      try {
        await publish();
        await reload();
      } catch (err) {
        revert();
        setSyncError(
          err instanceof ApiError ? err.message : "Could not save to relay.",
        );
        throw err;
      } finally {
        setSyncing(false);
      }
    },
    [reload],
  );

  const addPurchase = useCallback(
    async (input: {
      exchange: string;
      purchaseDate: string;
      btcAmountSats: number;
      btcPriceUsd: number;
      referenceNumber?: string | null;
    }) => {
      const purchase = createPurchase(input);
      const previous = purchasesRef.current;
      await runOptimistic(
        () => setPurchases([...previous, purchase]),
        () => setPurchases(previous),
        () => publishAddPurchase(previous, purchase),
      );
    },
    [runOptimistic],
  );

  const addPurchasesBulk = useCallback(
    async (
      inputs: {
        exchange: string;
        purchaseDate: string;
        btcAmountSats: number;
        btcPriceUsd: number;
        referenceNumber?: string | null;
      }[],
    ) => {
      if (inputs.length === 0) return;
      const newPurchases = inputs.map((input) => createPurchase(input));
      const previous = purchasesRef.current;
      await runOptimistic(
        () => setPurchases([...previous, ...newPurchases]),
        () => setPurchases(previous),
        () => publishAddPurchases(previous, newPurchases),
      );
    },
    [runOptimistic],
  );

  const updatePurchase = useCallback(
    async (input: {
      id: string;
      exchange: string;
      purchaseDate: string;
      btcAmountSats: number;
      btcPriceUsd: number;
      referenceNumber?: string | null;
    }) => {
      const previous = purchasesRef.current;
      const existing = previous.find((purchase) => purchase.id === input.id);
      if (!existing) {
        throw new Error(`Purchase ${input.id} not found`);
      }
      const updated: Purchase = {
        ...existing,
        exchange: input.exchange,
        purchase_date: input.purchaseDate,
        btc_amount_sats: input.btcAmountSats,
        btc_price_usd: input.btcPriceUsd,
        reference_number: input.referenceNumber ?? null,
      };

      await runOptimistic(
        () =>
          setPurchases(
            previous.map((purchase) => (purchase.id === updated.id ? updated : purchase)),
          ),
        () => setPurchases(previous),
        () => publishUpdatePurchase(previous, updated),
      );
    },
    [runOptimistic],
  );

  const deletePurchase = useCallback(
    async (purchaseId: string) => {
      const previous = purchasesRef.current;
      await runOptimistic(
        () => setPurchases(previous.filter((purchase) => purchase.id !== purchaseId)),
        () => setPurchases(previous),
        () => publishDeletePurchase(previous, purchaseId),
      );
    },
    [runOptimistic],
  );

  const assignPurchasesToUtxo = useCallback(
    async (input: AssignPurchasesInput) => {
      const previousPurchases = purchasesRef.current;
      const previousUtxos = utxosRef.current;
      const previousGroups = purchaseGroupsRef.current;
      const result = computeAssignPurchasesResult(previousPurchases, input, previousGroups);

      await runOptimistic(
        () => {
          setPurchaseGroups([...previousGroups, result.group]);
          setUtxos([...previousUtxos, result.utxo]);
          setPurchases(result.purchases);
        },
        () => {
          setPurchases(previousPurchases);
          setUtxos(previousUtxos);
          setPurchaseGroups(previousGroups);
        },
        () =>
          publishAssignPurchasesResult(
            previousPurchases,
            previousUtxos,
            previousGroups,
            result,
          ),
      );
    },
    [runOptimistic],
  );

  const updateUtxo = useCallback(
    async (input: {
      id: string;
      address?: string | null;
      label?: string | null;
      amountSats: number;
      receivedAt?: string | null;
      walletId?: string | null;
      fundId?: string | null;
    }) => {
      const previousUtxos = utxosRef.current;
      const previousTransfers = transfersRef.current;
      const existing = previousUtxos.find((utxo) => utxo.id === input.id);
      if (!existing) {
        throw new Error(`UTXO ${input.id} not found`);
      }
      const updated: Utxo = {
        ...existing,
        address: input.address ?? null,
        label: input.label ?? null,
        amount_sats: input.amountSats,
        received_at: input.receivedAt ?? null,
        wallet_id: input.walletId ?? null,
        fund_id: input.fundId ?? null,
      };

      await runOptimistic(
        () => setUtxos(previousUtxos.map((utxo) => (utxo.id === updated.id ? updated : utxo))),
        () => setUtxos(previousUtxos),
        () => publishUpdateUtxo(previousUtxos, updated, previousTransfers),
      );
    },
    [runOptimistic],
  );

  const deleteUtxo = useCallback(
    async (utxoId: string) => {
      const previousUtxos = utxosRef.current;
      const previousPurchases = purchasesRef.current;
      const previousGroups = purchaseGroupsRef.current;
      const previousTransfers = transfersRef.current;
      const target = previousUtxos.find((utxo) => utxo.id === utxoId);
      const groupId = target?.group_id ?? null;

      await runOptimistic(
        () => {
          setUtxos(previousUtxos.filter((utxo) => utxo.id !== utxoId));
          if (groupId) {
            setPurchases(
              previousPurchases.map((purchase) =>
                purchase.group_id === groupId ? { ...purchase, group_id: null } : purchase,
              ),
            );
            setPurchaseGroups(previousGroups.filter((group) => group.id !== groupId));
          }
        },
        () => {
          setUtxos(previousUtxos);
          setPurchases(previousPurchases);
          setPurchaseGroups(previousGroups);
        },
        async () => {
          await publishDeleteUtxo(
            previousUtxos,
            previousPurchases,
            previousGroups,
            utxoId,
            previousTransfers,
          );
        },
      );
    },
    [runOptimistic],
  );

  const updateSpend = useCallback(
    async (input: {
      id: string;
      sellPriceUsd: number;
      saleFeesUsd?: number | null;
      exchangeVendor: string;
      referenceNumber?: string | null;
      spendDate?: string | null;
      memo?: string | null;
    }) => {
      const previousSpends = spendsRef.current;
      const existing = previousSpends.find((spend) => spend.id === input.id);
      if (!existing) {
        throw new Error(`Spend ${input.id} not found`);
      }
      const updated: Spend = {
        ...existing,
        sell_price_usd: input.sellPriceUsd,
        sale_fees_usd: input.saleFeesUsd ?? null,
        exchange_vendor: input.exchangeVendor,
        reference_number: input.referenceNumber ?? null,
        spend_date: input.spendDate ?? null,
        memo: input.memo ?? null,
      };

      await runOptimistic(
        () =>
          setSpends(
            previousSpends.map((spend) => (spend.id === updated.id ? updated : spend)),
          ),
        () => setSpends(previousSpends),
        () => publishUpdateSpend(previousSpends, updated),
      );
    },
    [runOptimistic],
  );

  const recordSpend = useCallback(
    async (input: RecordSpendInput) => {
      const previousUtxos = utxosRef.current;
      const previousGroups = purchaseGroupsRef.current;
      const previousPurchases = purchasesRef.current;
      const previousSpends = spendsRef.current;
      setSyncing(true);
      setSyncError(null);
      try {
        const result = await publishRecordSpend(
          previousUtxos,
          previousGroups,
          previousPurchases,
          previousSpends,
          input,
        );
        setUtxos(result.nextUtxos);
        setPurchaseGroups(result.nextGroups);
        setPurchases(result.nextPurchases);
        setSpends(result.nextSpends);
        await reload();
      } catch (error) {
        setUtxos(previousUtxos);
        setPurchaseGroups(previousGroups);
        setPurchases(previousPurchases);
        setSpends(previousSpends);
        setSyncError("Spend publication was interrupted. Refresh before retrying.");
        throw error;
      } finally {
        setSyncing(false);
      }
    },
    [reload],
  );

  const deleteSpend = useCallback(
    async (spendId: string) => {
      const previousSpends = spendsRef.current;
      const previousUtxos = utxosRef.current;
      const previousGroups = purchaseGroupsRef.current;
      const previousPurchases = purchasesRef.current;
      const spend = previousSpends.find((item) => item.id === spendId);
      if (!spend) {
        throw new Error(`Spend ${spendId} not found`);
      }

      let restoredUtxos: Utxo[] = previousUtxos;
      let restoredGroups = previousGroups;
      let restoredPurchases = previousPurchases;
      try {
        if (spend.source_snapshots?.length) {
          const restored = reverseSpendProjection(
            spend,
            previousUtxos,
            previousGroups,
            previousPurchases,
          );
          restoredUtxos = restored.nextUtxos;
          restoredGroups = restored.nextGroups;
          restoredPurchases = restored.nextPurchases;
        } else {
          restoredUtxos = reverseSpendOnUtxos(spend, previousUtxos);
        }
      } catch {
        // Optimistic UI only when disposals exist; publish will fail with same error.
      }

      await runOptimistic(
        () => {
          setSpends(previousSpends.filter((item) => item.id !== spendId));
          setUtxos(restoredUtxos);
          setPurchaseGroups(restoredGroups);
          setPurchases(restoredPurchases);
        },
        () => {
          setSpends(previousSpends);
          setUtxos(previousUtxos);
          setPurchaseGroups(previousGroups);
          setPurchases(previousPurchases);
        },
        async () => {
          await publishDeleteSpend(
            previousSpends,
            previousUtxos,
            previousGroups,
            previousPurchases,
            spendId,
          );
        },
      );
    },
    [runOptimistic],
  );

  const applyTransfer = useCallback(
    async (input: ApplyTransferInput) => {
      const previousUtxos = utxosRef.current;
      const previousGroups = purchaseGroupsRef.current;
      const previousPurchases = purchasesRef.current;
      const previousTransfers = transfersRef.current;

      setSyncing(true);
      setSyncError(null);
      try {
        const published = await publishApplyTransfer(
          previousUtxos,
          previousGroups,
          previousPurchases,
          previousTransfers,
          input,
          walletsRef.current,
        );
        setUtxos(published.nextUtxos);
        setPurchaseGroups(published.nextGroups);
        setPurchases(published.nextPurchases);
        setTransfers(published.nextTransfers);
        try {
          await reload();
        } catch {
          setSyncError(
            "Transfer was committed, but relay reload failed. Refresh to verify the reconciled state.",
          );
        }
      } catch (error) {
        setUtxos(previousUtxos);
        setPurchaseGroups(previousGroups);
        setPurchases(previousPurchases);
        setTransfers(previousTransfers);
        setSyncError(
          "Transfer publication was interrupted. Retry the same transfer to reconcile its intent.",
        );
        throw error;
      } finally {
        setSyncing(false);
      }
    },
    [reload],
  );

  const reverseTransferById = useCallback(
    async (transferId: string) => {
      const previousUtxos = utxosRef.current;
      const previousGroups = purchaseGroupsRef.current;
      const previousPurchases = purchasesRef.current;
      const previousTransfers = transfersRef.current;
      const previousSpends = spendsRef.current;

      await runOptimistic(
        () => {
          // Soft optimistic: clear after publish via reload; keep prior until then.
        },
        () => {
          setUtxos(previousUtxos);
          setPurchaseGroups(previousGroups);
          setPurchases(previousPurchases);
          setTransfers(previousTransfers);
        },
        async () => {
          const published = await publishReverseTransfer(
            previousUtxos,
            previousGroups,
            previousPurchases,
            previousTransfers,
            previousSpends,
            transferId,
          );
          setUtxos(published.nextUtxos);
          setPurchaseGroups(published.nextGroups);
          setPurchases(published.nextPurchases);
          setTransfers(published.nextTransfers);
        },
      );
    },
    [runOptimistic],
  );

  const finalizeTransferDestination = useCallback(
    async (transferId: string, txid: string, vout: number) => {
      const previousUtxos = utxosRef.current;
      const previousTransfers = transfersRef.current;
      setSyncing(true);
      setSyncError(null);
      try {
        const result = await publishFinalizePendingTransferDestination(
          previousUtxos,
          previousTransfers,
          transferId,
          txid,
          vout,
        );
        setUtxos(result.nextUtxos);
        setTransfers(result.nextTransfers);
        await reload();
      } catch (error) {
        setUtxos(previousUtxos);
        setTransfers(previousTransfers);
        setSyncError(
          "Outpoint finalization was interrupted. Retry the same txid and vout to reconcile.",
        );
        throw error;
      } finally {
        setSyncing(false);
      }
    },
    [reload],
  );

  const clearSyncError = useCallback(() => setSyncError(null), []);

  const saveTaxProfile = useCallback(
    async (profile: TaxProfile) => {
      const previous = taxProfileRef.current;
      await runOptimistic(
        () => setTaxProfile(profile),
        () => setTaxProfile(previous),
        () => publishTaxProfile(profile),
      );
    },
    [runOptimistic],
  );

  const saveSavingsGoals = useCallback(
    async (goals: SavingsGoal[]) => {
      const previous = savingsGoalsRef.current;
      await runOptimistic(
        () => setSavingsGoals(goals),
        () => setSavingsGoals(previous),
        () => publishSavingsGoals(goals),
      );
    },
    [runOptimistic],
  );

  const value = useMemo<RelayDataContextValue>(
    () => ({
      purchases,
      purchasesUpdatedAt,
      utxos,
      utxosUpdatedAt,
      wallets,
      funds,
      purchaseGroups,
      spends,
      spendsUpdatedAt,
      transfers,
      transfersUpdatedAt,
      taxProfile,
      taxProfileUpdatedAt,
      savingsGoals,
      savingsGoalsUpdatedAt,
      recordCount,
      decryptedCount,
      errors,
      loading,
      error,
      loadedAt,
      syncing,
      syncError,
      reload,
      addPurchase,
      addPurchasesBulk,
      updatePurchase,
      deletePurchase,
      assignPurchasesToUtxo,
      updateUtxo,
      deleteUtxo,
      updateSpend,
      recordSpend,
      deleteSpend,
      applyTransfer,
      reverseTransferById,
      finalizeTransferDestination,
      saveTaxProfile,
      saveSavingsGoals,
      clearSyncError,
    }),
    [
      purchases,
      purchasesUpdatedAt,
      utxos,
      utxosUpdatedAt,
      wallets,
      funds,
      purchaseGroups,
      spends,
      spendsUpdatedAt,
      transfers,
      transfersUpdatedAt,
      taxProfile,
      taxProfileUpdatedAt,
      savingsGoals,
      savingsGoalsUpdatedAt,
      recordCount,
      decryptedCount,
      errors,
      loading,
      error,
      loadedAt,
      syncing,
      syncError,
      reload,
      addPurchase,
      addPurchasesBulk,
      updatePurchase,
      deletePurchase,
      assignPurchasesToUtxo,
      updateUtxo,
      deleteUtxo,
      updateSpend,
      recordSpend,
      deleteSpend,
      applyTransfer,
      reverseTransferById,
      finalizeTransferDestination,
      saveTaxProfile,
      saveSavingsGoals,
      clearSyncError,
    ],
  );

  return (
    <RelayDataContext.Provider value={value}>{children}</RelayDataContext.Provider>
  );
}

export function useRelayData(): RelayDataContextValue {
  const ctx = useContext(RelayDataContext);
  if (!ctx) {
    throw new Error("useRelayData must be used inside <RelayDataProvider>");
  }
  return ctx;
}
