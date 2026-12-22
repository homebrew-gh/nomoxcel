import { api } from "./api";
import {
  D_TAG_FUNDS,
  D_TAG_WALLETS,
  type Fund,
  type SavingsGoal,
  type Spend,
  type Transfer,
  type Utxo,
  type Wallet,
} from "./appData";

const PAYLOAD_VERSION = 2;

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

function nowIso(): string {
  return new Date().toISOString();
}

export async function publishWallets(wallets: Wallet[]): Promise<void> {
  const payload: WalletListPayload = {
    v: PAYLOAD_VERSION,
    updated_at: nowIso(),
    wallets,
  };
  await api.publishAppData({
    d_tag: D_TAG_WALLETS,
    plaintext: JSON.stringify(payload),
  });
}

export async function publishFunds(funds: Fund[]): Promise<void> {
  const payload: FundListPayload = {
    v: PAYLOAD_VERSION,
    updated_at: nowIso(),
    funds,
  };
  await api.publishAppData({
    d_tag: D_TAG_FUNDS,
    plaintext: JSON.stringify(payload),
  });
}

export function createWallet(name: string): Wallet {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    created_at: nowIso(),
  };
}

export function createFund(name: string): Fund {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    created_at: nowIso(),
  };
}

export async function addWallet(current: Wallet[], name: string): Promise<void> {
  await publishWallets([...current, createWallet(name)]);
}

export async function renameWallet(
  current: Wallet[],
  id: string,
  name: string,
): Promise<void> {
  const trimmed = name.trim();
  await publishWallets(
    current.map((wallet) =>
      wallet.id === id ? { ...wallet, name: trimmed } : wallet,
    ),
  );
}

export function walletReferenceReasons(
  walletId: string,
  utxos: Utxo[],
  transfers: Transfer[],
  spends: Spend[],
): string[] {
  const reasons: string[] = [];
  if (utxos.some((utxo) => utxo.wallet_id === walletId)) {
    reasons.push("an active UTXO");
  }
  if (
    transfers.some(
      (transfer) =>
        transfer.destination.wallet_id === walletId ||
        transfer.change?.wallet_id === walletId ||
        transfer.sources.some((source) => source.wallet_id === walletId),
    )
  ) {
    reasons.push("transfer history");
  }
  if (
    spends.some((spend) =>
      spend.source_snapshots?.some(
        (snapshot) => snapshot.utxo.wallet_id === walletId,
      ),
    )
  ) {
    reasons.push("spend history");
  }
  return reasons;
}

export async function archiveWallet(
  current: Wallet[],
  id: string,
): Promise<void> {
  await publishWallets(
    current.map((wallet) =>
      wallet.id === id
        ? { ...wallet, archived_at: wallet.archived_at ?? nowIso() }
        : wallet,
    ),
  );
}

export async function restoreWallet(
  current: Wallet[],
  id: string,
): Promise<void> {
  await publishWallets(
    current.map((wallet) =>
      wallet.id === id ? { ...wallet, archived_at: null } : wallet,
    ),
  );
}

export async function deleteWallet(
  current: Wallet[],
  id: string,
  references: { utxos: Utxo[]; transfers: Transfer[]; spends: Spend[] },
): Promise<void> {
  const reasons = walletReferenceReasons(
    id,
    references.utxos,
    references.transfers,
    references.spends,
  );
  if (reasons.length > 0) {
    throw new Error(
      `This wallet cannot be permanently deleted because it is referenced by ${reasons.join(
        ", ",
      )}. Archive it instead.`,
    );
  }
  if (!current.some((wallet) => wallet.id === id)) {
    throw new Error(`Wallet ${id} not found`);
  }
  await publishWallets(current.filter((wallet) => wallet.id !== id));
}

export async function addFund(current: Fund[], name: string): Promise<void> {
  await publishFunds([...current, createFund(name)]);
}

export async function renameFund(
  current: Fund[],
  id: string,
  name: string,
): Promise<void> {
  const trimmed = name.trim();
  await publishFunds(
    current.map((fund) => (fund.id === id ? { ...fund, name: trimmed } : fund)),
  );
}

export function fundReferenceReasons(
  fundId: string,
  utxos: Utxo[],
  savingsGoals: SavingsGoal[] = [],
): string[] {
  const reasons: string[] = [];
  const assignedCount = utxos.filter((utxo) => utxo.fund_id === fundId).length;
  if (assignedCount === 1) {
    reasons.push("1 assigned UTXO");
  } else if (assignedCount > 1) {
    reasons.push(`${assignedCount} assigned UTXOs`);
  }
  if (
    savingsGoals.some(
      (goal) => goal.scope === "fund" && goal.fund_id === fundId,
    )
  ) {
    reasons.push("a savings goal");
  }
  return reasons;
}

export async function deleteFund(
  current: Fund[],
  id: string,
  references: { utxos: Utxo[]; savingsGoals?: SavingsGoal[] },
): Promise<void> {
  const reasons = fundReferenceReasons(
    id,
    references.utxos,
    references.savingsGoals ?? [],
  );
  if (reasons.length > 0) {
    throw new Error(
      `This fund cannot be deleted because it still has ${reasons.join(
        " and ",
      )}. Move or unassign those first.`,
    );
  }
  if (!current.some((fund) => fund.id === id)) {
    throw new Error(`Fund ${id} not found`);
  }
  await publishFunds(current.filter((fund) => fund.id !== id));
}
