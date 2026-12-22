import { useEffect, useMemo, useState } from "react";
import { activeWallets, type Fund, type Purchase, type Wallet } from "../lib/appData";
import type { AssignPurchasesInput } from "../lib/relayMutations";
import { useBtcUnit } from "../lib/btcUnit";

export type AssignPurchaseRow = {
  purchase: Purchase;
  unassignedSats: number;
};

export function AssignPurchasesPanel({
  rows,
  wallets,
  funds,
  onClose,
  onSubmit,
  busy,
}: {
  rows: AssignPurchaseRow[];
  wallets: Wallet[];
  funds: Fund[];
  onClose: () => void;
  onSubmit: (input: AssignPurchasesInput) => Promise<void>;
  busy: boolean;
}) {
  const [receivedInputs, setReceivedInputs] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((row) => [row.purchase.id, ""])),
  );
  const [useAllUnassigned, setUseAllUnassigned] = useState<Record<string, boolean>>({});
  const [feesSats, setFeesSats] = useState("0");
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [receivedAt, setReceivedAt] = useState("");
  const [walletId, setWalletId] = useState("");
  const [fundId, setFundId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { formatAmount } = useBtcUnit();
  const selectableWallets = activeWallets(wallets);

  useEffect(() => {
    setReceivedInputs(Object.fromEntries(rows.map((row) => [row.purchase.id, ""])));
    setUseAllUnassigned({});
    setFeesSats("0");
  }, [rows]);

  const grossRows = useMemo(() => {
    return rows
      .map((row) => {
        const raw = receivedInputs[row.purchase.id]?.trim() ?? "";
        const value = Number(raw);
        if (!Number.isFinite(value) || value <= 0) return null;
        return { purchaseId: row.purchase.id, sats: Math.trunc(value), row };
      })
      .filter(
        (
          entry,
        ): entry is {
          purchaseId: string;
          sats: number;
          row: AssignPurchaseRow;
        } => entry != null,
      );
  }, [receivedInputs, rows]);

  const totalGrossSats = grossRows.reduce((sum, row) => sum + row.sats, 0);
  const parsedFees = Number(feesSats.trim());
  const feeTotal = Number.isFinite(parsedFees) && parsedFees > 0 ? Math.trunc(parsedFees) : 0;
  const utxoAmountSats = Math.max(0, totalGrossSats - feeTotal);

  const todayLabel = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}/${m}/${d}`;
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (grossRows.length === 0) {
      setError("Enter sats from at least one purchase");
      return;
    }
    if (!Number.isFinite(parsedFees) || parsedFees < 0) {
      setError("Enter valid network fees (sats)");
      return;
    }
    if (feeTotal >= totalGrossSats) {
      setError("Network fees must be less than the total sats taken from purchases");
      return;
    }
    if (!walletId) {
      setError("Select a wallet");
      return;
    }

    for (const gross of grossRows) {
      if (gross.sats > gross.row.unassignedSats) {
        setError(
          `${gross.row.purchase.exchange}: ${formatAmount(gross.sats)} exceeds ${formatAmount(gross.row.unassignedSats)} unassigned`,
        );
        return;
      }
    }

    try {
      await onSubmit({
        allocations: grossRows.map(({ purchaseId, sats }) => ({ purchaseId, sats })),
        amountReceivedSats: utxoAmountSats,
        feesSats: feeTotal,
        address: address.trim() || null,
        label: label.trim() || null,
        receivedAt: receivedAt.trim() || null,
        walletId,
        fundId,
      });
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Failed to assign purchases",
      );
    }
  };

  return (
    <form className="space-y-3" onSubmit={submit}>
      <p className="text-sm text-onSurfaceVariant">
        For each purchase, enter the sats taken from that purchase for this UTXO (the
        full amount, before fees). Network fees are entered separately. The UTXO amount
        received on-chain equals total sats taken − fees.
      </p>
      <div className="space-y-2">
        {rows.map((row) => {
          const gross =
            Number(receivedInputs[row.purchase.id]?.trim()) > 0
              ? Math.trunc(Number(receivedInputs[row.purchase.id]?.trim()))
              : 0;
          const remainingAfter =
            gross > 0 ? Math.max(0, row.unassignedSats - gross) : row.unassignedSats;

          return (
            <label
              key={row.purchase.id}
              className="block rounded-card border border-outline bg-bg px-3 py-2 text-sm"
            >
              <span className="text-onSurface">
                {row.purchase.exchange} — {formatCalendarDate(row.purchase.purchase_date)}
              </span>
              <span className="mt-1 block text-xs text-onSurfaceVariant">
                {formatAmount(row.unassignedSats)} unassigned of{" "}
                {formatAmount(row.purchase.btc_amount_sats)}
              </span>
              <span className="mt-1 block text-xs text-onSurfaceVariant">
                Sats from this purchase
              </span>
              <input
                className="input mt-1"
                inputMode="numeric"
                value={receivedInputs[row.purchase.id] ?? ""}
                onChange={(event) => {
                  setUseAllUnassigned((current) => ({
                    ...current,
                    [row.purchase.id]: false,
                  }));
                  setReceivedInputs((current) => ({
                    ...current,
                    [row.purchase.id]: event.target.value,
                  }));
                  setError(null);
                }}
              />
              <label className="mt-2 flex items-center gap-2 text-xs text-onSurfaceVariant cursor-pointer">
                <input
                  type="checkbox"
                  checked={useAllUnassigned[row.purchase.id] ?? false}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setUseAllUnassigned((current) => ({
                      ...current,
                      [row.purchase.id]: checked,
                    }));
                    if (checked) {
                      setReceivedInputs((current) => ({
                        ...current,
                        [row.purchase.id]: String(row.unassignedSats),
                      }));
                    }
                    setError(null);
                  }}
                />
                Use all unassigned sats
              </label>
              {gross > 0 ? (
                <span className="mt-1 block text-xs text-onSurfaceVariant">
                  After this UTXO: {formatAmount(remainingAfter)} left to assign
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
      <p className="text-sm text-onSurfaceVariant">
        UTXO amount (sum of purchases − fees):{" "}
        <span className="font-mono">{formatAmount(utxoAmountSats)}</span>
      </p>
      <label className="block text-sm text-onSurfaceVariant">
        Network fees (sats)
        <input
          className="input mt-1"
          inputMode="numeric"
          value={feesSats}
          onChange={(event) => {
            setFeesSats(event.target.value);
            setError(null);
          }}
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Address (optional)
        <input
          className="input mt-1"
          placeholder="bc1q..."
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Label (optional)
        <input className="input mt-1" value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Date received (optional)
        <div className="mt-1 flex gap-2">
          <input
            className="input flex-1"
            placeholder="YYYY/MM/DD or YYYY-MM-DD"
            value={receivedAt}
            onChange={(event) => {
              setReceivedAt(event.target.value);
              setError(null);
            }}
          />
          <button
            type="button"
            className="btn-ghost shrink-0"
            onClick={() => {
              setReceivedAt(todayLabel);
              setError(null);
            }}
          >
            Today
          </button>
        </div>
      </label>
      <fieldset className="space-y-2">
        <legend className="text-sm text-onSurfaceVariant">Wallet</legend>
        {selectableWallets.length === 0 ? (
          <p className="text-sm text-onSurfaceVariant">No wallets. Add one in Settings.</p>
        ) : (
          selectableWallets.map((wallet) => (
            <button
              key={wallet.id}
              type="button"
              className={
                walletId === wallet.id
                  ? "btn-primary w-full text-sm"
                  : "btn-ghost w-full text-sm"
              }
              onClick={() => {
                setWalletId(wallet.id);
                setError(null);
              }}
            >
              {walletId === wallet.id ? `✓ ${wallet.name}` : wallet.name}
            </button>
          ))
        )}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm text-onSurfaceVariant">Fund (optional)</legend>
        <button
          type="button"
          className={
            fundId === null ? "btn-primary w-full text-sm" : "btn-ghost w-full text-sm"
          }
          onClick={() => setFundId(null)}
        >
          {fundId === null ? "✓ None" : "None"}
        </button>
        {funds.map((fund) => (
          <button
            key={fund.id}
            type="button"
            className={
              fundId === fund.id ? "btn-primary w-full text-sm" : "btn-ghost w-full text-sm"
            }
            onClick={() => setFundId(fund.id)}
          >
            {fundId === fund.id ? `✓ ${fund.name}` : fund.name}
          </button>
        ))}
      </fieldset>
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy || selectableWallets.length === 0}>
          {busy ? "Assigning…" : "Confirm"}
        </button>
      </div>
    </form>
  );
}

function formatCalendarDate(value: string): string {
  return value.length >= 10 ? value.slice(0, 10) : value;
}
