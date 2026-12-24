/** Why a wallet or fund can't be deleted yet. */
import type { SavingsGoal, Spend, Transfer, Utxo } from "./appData";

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
