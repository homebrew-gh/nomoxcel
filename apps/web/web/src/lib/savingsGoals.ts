import { api } from "./api";
import {
  D_TAG_SAVINGS_GOALS,
  fundDisplayName,
  walletDisplayName,
  type Fund,
  type SavingsGoal,
  type Spend,
  type Utxo,
  type Wallet,
} from "./appData";
import { satsToUsd } from "./btcPrice";
import { unspentUtxos } from "./taxImpactCalculator";
import { spendableSatsFromUtxos } from "./summaryFilters";

const PAYLOAD_VERSION = 1;
const SATS_PER_BTC = 100_000_000;

type SavingsGoalsPayload = {
  v: number;
  updated_at: string;
  goals: SavingsGoal[];
};

function nowIso(): string {
  return new Date().toISOString();
}

export function createSavingsGoal(input: {
  name: string;
  scope: SavingsGoal["scope"];
  fundId: string | null;
  walletId: string | null;
  targetUnit: SavingsGoal["target_unit"];
  targetValue: number;
}): SavingsGoal {
  return {
    id: crypto.randomUUID(),
    name: input.name.trim(),
    scope: input.scope,
    fund_id: input.scope === "fund" ? input.fundId : null,
    wallet_id: input.scope === "wallet" ? input.walletId : null,
    target_unit: input.targetUnit,
    target_value: input.targetValue,
    created_at: nowIso(),
  };
}

export function normalizeSavingsGoal(input: {
  name: string;
  scope: SavingsGoal["scope"];
  fundId: string | null;
  walletId: string | null;
  targetUnit: SavingsGoal["target_unit"];
  targetValue: number;
}): SavingsGoal | null {
  const name = input.name.trim();
  if (!name) return null;
  if (!Number.isFinite(input.targetValue) || input.targetValue <= 0) return null;
  if (input.scope === "fund" && !input.fundId?.trim()) return null;
  if (input.scope === "wallet" && !input.walletId?.trim()) return null;

  return createSavingsGoal(input);
}

export function hasSavingsGoals(goals: SavingsGoal[]): boolean {
  return goals.length > 0;
}

export function savingsGoalScopeLabel(
  goal: SavingsGoal,
  funds: Fund[],
  wallets: Wallet[],
): string {
  switch (goal.scope) {
    case "fund":
      return fundDisplayName(goal.fund_id, funds);
    case "wallet":
      return walletDisplayName(goal.wallet_id, wallets);
    default:
      return "All unspent UTXOs";
  }
}

export function unspentUtxosForGoal(
  utxos: Utxo[],
  spends: Spend[],
  goal: SavingsGoal,
): Utxo[] {
  const pool = unspentUtxos(utxos, spends);
  if (goal.scope === "overall") return pool;
  if (goal.scope === "fund" && goal.fund_id) {
    const fundId = goal.fund_id.trim();
    return pool.filter((utxo) => utxo.fund_id?.trim() === fundId);
  }
  if (goal.scope === "wallet" && goal.wallet_id) {
    const walletId = goal.wallet_id.trim();
    return pool.filter((utxo) => utxo.wallet_id?.trim() === walletId);
  }
  return [];
}

export type SavingsGoalProgress = {
  goal: SavingsGoal;
  scopeLabel: string;
  currentSats: number;
  currentUsd: number | null;
  targetSats: number | null;
  targetUsd: number | null;
  pctComplete: number | null;
  remainingSats: number | null;
  remainingUsd: number | null;
  isComplete: boolean;
  utxoCount: number;
};

export function targetSatsForGoal(
  goal: SavingsGoal,
  spotUsd: number | null,
): number | null {
  if (goal.target_unit === "btc") {
    return goal.target_value * SATS_PER_BTC;
  }
  if (spotUsd == null || spotUsd <= 0) return null;
  return (goal.target_value / spotUsd) * SATS_PER_BTC;
}

export function targetUsdForGoal(
  goal: SavingsGoal,
  spotUsd: number | null,
): number | null {
  if (goal.target_unit === "usd") return goal.target_value;
  if (spotUsd == null || spotUsd <= 0) return null;
  return goal.target_value * spotUsd;
}

export function computeSavingsGoalProgress(
  goal: SavingsGoal,
  utxos: Utxo[],
  spends: Spend[],
  spotUsd: number | null,
  funds: Fund[],
  wallets: Wallet[],
): SavingsGoalProgress {
  const scopedUtxos = unspentUtxosForGoal(utxos, spends, goal);
  const currentSats = spendableSatsFromUtxos(scopedUtxos);
  const currentUsd = satsToUsd(currentSats, spotUsd);
  const targetSats = targetSatsForGoal(goal, spotUsd);
  const targetUsd = targetUsdForGoal(goal, spotUsd);

  let pctComplete: number | null = null;
  let remainingSats: number | null = null;
  let remainingUsd: number | null = null;

  if (goal.target_unit === "btc" && targetSats != null && targetSats > 0) {
    pctComplete = (currentSats / targetSats) * 100;
    remainingSats = Math.max(0, targetSats - currentSats);
    remainingUsd =
      spotUsd != null ? satsToUsd(remainingSats, spotUsd) : null;
  } else if (goal.target_unit === "usd" && targetUsd != null && targetUsd > 0) {
    pctComplete = currentUsd != null ? (currentUsd / targetUsd) * 100 : null;
    remainingUsd =
      currentUsd != null ? Math.max(0, targetUsd - currentUsd) : null;
    remainingSats =
      remainingUsd != null && spotUsd != null && spotUsd > 0
        ? (remainingUsd / spotUsd) * SATS_PER_BTC
        : null;
  }

  const isComplete = pctComplete != null && pctComplete >= 100;

  return {
    goal,
    scopeLabel: savingsGoalScopeLabel(goal, funds, wallets),
    currentSats,
    currentUsd,
    targetSats,
    targetUsd,
    pctComplete,
    remainingSats,
    remainingUsd,
    isComplete,
    utxoCount: scopedUtxos.length,
  };
}

export type HoldingBreakdownRow = {
  key: string;
  label: string;
  sats: number;
  usd: number | null;
  utxoCount: number;
};

function groupHoldingsByKey(
  utxos: Utxo[],
  keyFor: (utxo: Utxo) => string,
  labelFor: (key: string) => string,
  spotUsd: number | null,
): HoldingBreakdownRow[] {
  const groups = new Map<string, Utxo[]>();
  for (const utxo of utxos) {
    const key = keyFor(utxo);
    const list = groups.get(key) ?? [];
    list.push(utxo);
    groups.set(key, list);
  }

  return [...groups.entries()]
    .map(([key, groupUtxos]) => {
      const sats = spendableSatsFromUtxos(groupUtxos);
      return {
        key,
        label: labelFor(key),
        sats,
        usd: satsToUsd(sats, spotUsd),
        utxoCount: groupUtxos.length,
      };
    })
    .sort((a, b) => b.sats - a.sats);
}

export function computeFundHoldingsBreakdown(
  utxos: Utxo[],
  spends: Spend[],
  funds: Fund[],
  spotUsd: number | null,
): HoldingBreakdownRow[] {
  const pool = unspentUtxos(utxos, spends);
  return groupHoldingsByKey(
    pool,
    (utxo) => utxo.fund_id?.trim() || "__unassigned__",
    (key) =>
      key === "__unassigned__"
        ? "Unassigned fund"
        : fundDisplayName(key, funds),
    spotUsd,
  );
}

export function computeWalletHoldingsBreakdown(
  utxos: Utxo[],
  spends: Spend[],
  wallets: Wallet[],
  spotUsd: number | null,
): HoldingBreakdownRow[] {
  const pool = unspentUtxos(utxos, spends);
  return groupHoldingsByKey(
    pool,
    (utxo) => utxo.wallet_id?.trim() || "__unassigned__",
    (key) =>
      key === "__unassigned__"
        ? "Unassigned wallet"
        : walletDisplayName(key, wallets),
    spotUsd,
  );
}

export async function publishSavingsGoals(goals: SavingsGoal[]): Promise<void> {
  const payload: SavingsGoalsPayload = {
    v: PAYLOAD_VERSION,
    updated_at: nowIso(),
    goals,
  };
  await api.publishAppData({
    d_tag: D_TAG_SAVINGS_GOALS,
    plaintext: JSON.stringify(payload),
  });
}

export async function addSavingsGoal(
  current: SavingsGoal[],
  input: Parameters<typeof createSavingsGoal>[0],
): Promise<void> {
  const goal = normalizeSavingsGoal({
    name: input.name,
    scope: input.scope,
    fundId: input.fundId,
    walletId: input.walletId,
    targetUnit: input.targetUnit,
    targetValue: input.targetValue,
  });
  if (!goal) throw new Error("Invalid savings goal.");
  await publishSavingsGoals([...current, goal]);
}

export async function deleteSavingsGoal(
  current: SavingsGoal[],
  goalId: string,
): Promise<void> {
  await publishSavingsGoals(current.filter((goal) => goal.id !== goalId));
}
