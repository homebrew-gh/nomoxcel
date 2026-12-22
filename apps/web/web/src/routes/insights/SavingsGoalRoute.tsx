import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { DataPage, EmptyState, MetricCard } from "../../components/DataPage";
import {
  activeWallets,
  type SavingsGoal,
  type SavingsGoalScope,
} from "../../lib/appData";
import { useBtcUnit } from "../../lib/btcUnit";
import { useBtcPrice } from "../../lib/btcPrice";
import { formatUsd } from "../../lib/format";
import {
  computeFundHoldingsBreakdown,
  computeSavingsGoalProgress,
  computeWalletHoldingsBreakdown,
  createSavingsGoal,
  type SavingsGoalProgress,
} from "../../lib/savingsGoals";
import { unspentUtxos } from "../../lib/taxImpactCalculator";
import { spendableSatsFromUtxos } from "../../lib/summaryFilters";
import { wealthScopeMetrics } from "../../lib/wealthProjector";
import { useRelayData } from "../../lib/useRelayData";

function parseTargetInput(raw: string): number | null {
  const value = raw.replace(/,/g, "").replace(/%/g, "").trim();
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function formatPct(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${Math.min(999, value).toFixed(1)}%`;
}

export function SavingsGoalRoute() {
  const {
    funds,
    wallets,
    utxos,
    spends,
    savingsGoals,
    saveSavingsGoals,
    loading,
    syncing,
    syncError,
  } = useRelayData();
  const { usd: spotUsd } = useBtcPrice();
  const { formatAmount } = useBtcUnit();

  const [name, setName] = useState("");
  const [scope, setScope] = useState<SavingsGoalScope>("overall");
  const [fundId, setFundId] = useState("");
  const [walletId, setWalletId] = useState("");
  const [targetUnit, setTargetUnit] = useState<SavingsGoal["target_unit"]>("usd");
  const [targetStr, setTargetStr] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const heldUtxos = useMemo(() => unspentUtxos(utxos, spends), [utxos, spends]);

  const portfolio = useMemo(() => {
    if (spotUsd == null) return null;
    return wealthScopeMetrics({
      utxos,
      spends,
      purchases: [],
      fundId: null,
      spotUsd,
    });
  }, [spotUsd, spends, utxos]);

  const goalProgress = useMemo(
    () =>
      savingsGoals.map((goal) =>
        computeSavingsGoalProgress(goal, utxos, spends, spotUsd, funds, wallets),
      ),
    [funds, savingsGoals, spends, spotUsd, utxos, wallets],
  );

  const fundBreakdown = useMemo(
    () => computeFundHoldingsBreakdown(utxos, spends, funds, spotUsd),
    [funds, spends, spotUsd, utxos],
  );

  const walletBreakdown = useMemo(
    () => computeWalletHoldingsBreakdown(utxos, spends, wallets, spotUsd),
    [spends, spotUsd, utxos, wallets],
  );

  const fundsWithUtxos = useMemo(() => {
    const ids = new Set(
      heldUtxos
        .map((utxo) => utxo.fund_id?.trim())
        .filter((id): id is string => !!id),
    );
    return funds.filter((fund) => ids.has(fund.id));
  }, [funds, heldUtxos]);

  const walletsWithUtxos = useMemo(() => {
    const ids = new Set(
      heldUtxos
        .map((utxo) => utxo.wallet_id?.trim())
        .filter((id): id is string => !!id),
    );
    return activeWallets(wallets).filter((wallet) => ids.has(wallet.id));
  }, [heldUtxos, wallets]);

  const onAddGoal = async () => {
    setFormError(null);
    setSavedMessage(null);

    const targetValue = parseTargetInput(targetStr);
    if (!name.trim()) {
      setFormError("Enter a goal name.");
      return;
    }
    if (targetValue == null) {
      setFormError("Enter a valid target amount.");
      return;
    }
    if (scope === "fund" && !fundId) {
      setFormError("Select a fund for this goal.");
      return;
    }
    if (scope === "wallet" && !walletId) {
      setFormError("Select a wallet for this goal.");
      return;
    }

    const goal = createSavingsGoal({
      name,
      scope,
      fundId: scope === "fund" ? fundId : null,
      walletId: scope === "wallet" ? walletId : null,
      targetUnit,
      targetValue,
    });

    try {
      await saveSavingsGoals([...savingsGoals, goal]);
      setName("");
      setTargetStr("");
      setSavedMessage("Goal saved to relay.");
    } catch {
      setFormError("Could not save goal.");
    }
  };

  const onDeleteGoal = async (goalId: string) => {
    setSavedMessage(null);
    try {
      await saveSavingsGoals(savingsGoals.filter((goal) => goal.id !== goalId));
      setSavedMessage("Goal removed.");
    } catch {
      setFormError("Could not remove goal.");
    }
  };

  const totalSats = portfolio?.startingSats ?? spendableSatsFromUtxos(heldUtxos);

  return (
    <DataPage
      eyebrow="Insights"
      title="Savings Goals"
      description="Track progress toward BTC or USD targets across your unspent stack — by fund, wallet, or overall portfolio."
      actions={
        <Link
          to="/app/home/insights"
          className="text-sm text-primary hover:underline"
        >
          ← All tools
        </Link>
      }
    >
      {loading ? (
        <p className="text-sm text-onSurfaceVariant">Loading portfolio…</p>
      ) : heldUtxos.length === 0 ? (
        <EmptyState
          title="No unspent UTXOs"
          description="Import or assign UTXOs before tracking savings goals."
        />
      ) : (
        <div className="space-y-6">
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <MetricCard
              label="Total unspent"
              value={formatAmount(totalSats)}
              detail={
                portfolio?.currentValueUsd != null
                  ? formatUsd(portfolio.currentValueUsd)
                  : spotUsd == null
                    ? "Spot price unavailable"
                    : undefined
              }
              tone="primary"
            />
            <MetricCard
              label="Active goals"
              value={String(savingsGoals.length)}
              detail={
                goalProgress.filter((row) => row.isComplete).length > 0
                  ? `${goalProgress.filter((row) => row.isComplete).length} complete`
                  : "Relay-synced across devices"
              }
            />
            <MetricCard
              label="UTXOs tracked"
              value={String(heldUtxos.length)}
              detail={`${fundsWithUtxos.length} funds · ${walletsWithUtxos.length} wallets`}
            />
          </section>

          {goalProgress.length > 0 ? (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold text-onSurface">Your goals</h2>
              <div className="grid gap-3">
                {goalProgress.map((row) => (
                  <GoalProgressCard
                    key={row.goal.id}
                    row={row}
                    formatAmount={formatAmount}
                    onDelete={() => void onDeleteGoal(row.goal.id)}
                    deleting={syncing}
                  />
                ))}
              </div>
            </section>
          ) : null}

          <section className="rounded-card border border-outline bg-bg/50 p-4 space-y-4">
            <h2 className="text-base font-semibold text-onSurface">Add a goal</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block sm:col-span-2">
                <span className="label">Goal name</span>
                <input
                  className="input"
                  placeholder="e.g. Emergency fund, House down payment"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>

              <label className="block">
                <span className="label">Scope</span>
                <select
                  className="input"
                  value={scope}
                  onChange={(event) =>
                    setScope(event.target.value as SavingsGoalScope)
                  }
                >
                  <option value="overall">Overall portfolio</option>
                  <option value="fund">Specific fund</option>
                  <option value="wallet">Specific wallet</option>
                </select>
              </label>

              {scope === "fund" ? (
                <label className="block">
                  <span className="label">Fund</span>
                  <select
                    className="input"
                    value={fundId}
                    onChange={(event) => setFundId(event.target.value)}
                  >
                    <option value="">Select fund…</option>
                    {fundsWithUtxos.map((fund) => (
                      <option key={fund.id} value={fund.id}>
                        {fund.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : scope === "wallet" ? (
                <label className="block">
                  <span className="label">Wallet</span>
                  <select
                    className="input"
                    value={walletId}
                    onChange={(event) => setWalletId(event.target.value)}
                  >
                    <option value="">Select wallet…</option>
                    {walletsWithUtxos.map((wallet) => (
                      <option key={wallet.id} value={wallet.id}>
                        {wallet.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <div className="hidden sm:block" />
              )}

              <div>
                <span className="label">Target unit</span>
                <div className="inline-flex rounded-pill border border-outline bg-bg p-0.5">
                  <button
                    type="button"
                    className={clsx(
                      "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
                      targetUnit === "usd"
                        ? "bg-primary text-onPrimary"
                        : "text-onSurfaceVariant hover:text-onSurface",
                    )}
                    onClick={() => setTargetUnit("usd")}
                  >
                    USD
                  </button>
                  <button
                    type="button"
                    className={clsx(
                      "rounded-pill px-4 py-1.5 text-sm font-medium transition-colors",
                      targetUnit === "btc"
                        ? "bg-primary text-onPrimary"
                        : "text-onSurfaceVariant hover:text-onSurface",
                    )}
                    onClick={() => setTargetUnit("btc")}
                  >
                    BTC
                  </button>
                </div>
              </div>

              <label className="block">
                <span className="label">
                  Target {targetUnit === "usd" ? "amount (USD)" : "amount (BTC)"}
                </span>
                <input
                  className="input"
                  inputMode="decimal"
                  placeholder={targetUnit === "usd" ? "e.g. 250000" : "e.g. 1.5"}
                  value={targetStr}
                  onChange={(event) =>
                    setTargetStr(event.target.value.replace(/[^\d.]/g, ""))
                  }
                />
              </label>
            </div>

            {formError ? <p className="text-sm text-error">{formError}</p> : null}
            {savedMessage ? (
              <p className="text-sm text-successDot">{savedMessage}</p>
            ) : null}
            {syncError ? <p className="text-sm text-warnDot">{syncError}</p> : null}

            <button
              type="button"
              className="btn btn-primary"
              disabled={syncing}
              onClick={() => void onAddGoal()}
            >
              {syncing ? "Saving…" : "Save goal"}
            </button>
          </section>

          <section className="grid gap-6 lg:grid-cols-2">
            <HoldingsBreakdown
              title="By fund"
              rows={fundBreakdown}
              formatAmount={formatAmount}
            />
            <HoldingsBreakdown
              title="By wallet"
              rows={walletBreakdown}
              formatAmount={formatAmount}
            />
          </section>

          <p className="text-xs text-onSurfaceVariant">
            Progress uses spendable sats from unspent UTXOs (amount minus on-chain fees).
            USD targets mark to market at the current spot price. Goals sync via your relay —
            not financial advice.
          </p>
        </div>
      )}
    </DataPage>
  );
}

function GoalProgressCard({
  row,
  formatAmount,
  onDelete,
  deleting,
}: {
  row: SavingsGoalProgress;
  formatAmount: (sats: number) => string;
  onDelete: () => void;
  deleting: boolean;
}) {
  const pct = row.pctComplete ?? 0;
  const barPct = Math.min(100, Math.max(0, pct));

  const targetLabel =
    row.goal.target_unit === "usd"
      ? row.targetUsd != null
        ? formatUsd(row.targetUsd)
        : `$${row.goal.target_value.toLocaleString()}`
      : `${row.goal.target_value} BTC`;

  const currentLabel =
    row.goal.target_unit === "usd"
      ? row.currentUsd != null
        ? formatUsd(row.currentUsd)
        : formatAmount(row.currentSats)
      : formatAmount(row.currentSats);

  const remainingLabel =
    row.goal.target_unit === "usd"
      ? row.remainingUsd != null
        ? formatUsd(row.remainingUsd)
        : row.remainingSats != null
          ? formatAmount(row.remainingSats)
          : "—"
      : row.remainingSats != null
        ? formatAmount(row.remainingSats)
        : "—";

  return (
    <article className="rounded-card border border-outline bg-surface p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-onSurface">{row.goal.name}</h3>
          <p className="mt-0.5 text-xs text-onSurfaceVariant">
            {row.scopeLabel} · {row.utxoCount} UTXO{row.utxoCount === 1 ? "" : "s"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {row.isComplete ? (
            <span className="rounded-pill bg-successDot/10 px-2 py-0.5 text-xs font-medium text-successDot">
              Complete
            </span>
          ) : null}
          <button
            type="button"
            className="text-xs text-onSurfaceVariant hover:text-error"
            disabled={deleting}
            onClick={onDelete}
          >
            Remove
          </button>
        </div>
      </div>

      <div>
        <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
          <span
            className={clsx(
              "font-mono font-semibold",
              row.isComplete ? "text-successDot" : "text-onSurface",
            )}
          >
            {formatPct(row.pctComplete)}
          </span>
          <span className="text-xs text-onSurfaceVariant">
            {currentLabel} / {targetLabel}
          </span>
        </div>
        <div className="h-2 overflow-hidden rounded-pill bg-outline/40">
          <div
            className={clsx(
              "h-full rounded-pill transition-all",
              row.isComplete ? "bg-successDot" : "bg-primary",
            )}
            style={{ width: `${barPct}%` }}
          />
        </div>
      </div>

      <div className="grid gap-2 text-xs sm:grid-cols-3">
        <div>
          <p className="text-onSurfaceVariant">Current</p>
          <p className="font-mono text-onSurface">{currentLabel}</p>
          {row.currentUsd != null && row.goal.target_unit === "btc" ? (
            <p className="text-onSurfaceVariant">{formatUsd(row.currentUsd)}</p>
          ) : null}
        </div>
        <div>
          <p className="text-onSurfaceVariant">Target</p>
          <p className="font-mono text-onSurface">{targetLabel}</p>
          {row.targetUsd != null && row.goal.target_unit === "btc" ? (
            <p className="text-onSurfaceVariant">{formatUsd(row.targetUsd)}</p>
          ) : null}
        </div>
        <div>
          <p className="text-onSurfaceVariant">Remaining</p>
          <p className="font-mono text-onSurface">
            {row.isComplete ? "—" : remainingLabel}
          </p>
        </div>
      </div>
    </article>
  );
}

function HoldingsBreakdown({
  title,
  rows,
  formatAmount,
}: {
  title: string;
  rows: ReturnType<typeof computeFundHoldingsBreakdown>;
  formatAmount: (sats: number) => string;
}) {
  if (rows.length === 0) return null;

  const maxSats = Math.max(...rows.map((row) => row.sats), 1);

  return (
    <section className="rounded-card border border-outline bg-bg/50 p-4 space-y-3">
      <h2 className="text-base font-semibold text-onSurface">{title}</h2>
      <div className="space-y-3">
        {rows.map((row) => (
          <div key={row.key}>
            <div className="mb-1 flex items-baseline justify-between gap-2 text-sm">
              <span className="text-onSurface">{row.label}</span>
              <span className="font-mono text-xs text-onSurfaceVariant">
                {formatAmount(row.sats)}
                {row.usd != null ? ` · ${formatUsd(row.usd)}` : ""}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-pill bg-outline/40">
              <div
                className="h-full rounded-pill bg-primary/70"
                style={{ width: `${(row.sats / maxSats) * 100}%` }}
              />
            </div>
            <p className="mt-0.5 text-[10px] text-onSurfaceVariant">
              {row.utxoCount} UTXO{row.utxoCount === 1 ? "" : "s"}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
