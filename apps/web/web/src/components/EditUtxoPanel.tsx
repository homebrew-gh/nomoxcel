import { useMemo, useState, type FormEvent } from "react";
import { activeWallets, type Fund, type Utxo, type Wallet } from "../lib/appData";
import { normalizePurchaseDateInput } from "../lib/purchaseMath";
import { formatUtxoPrimaryLabel } from "../lib/format";

export type EditUtxoInput = {
  address?: string | null;
  label?: string | null;
  amountSats: number;
  receivedAt?: string | null;
  walletId?: string | null;
  fundId?: string | null;
};

export function EditUtxoPanel({
  utxo,
  wallets,
  funds,
  onClose,
  onSubmit,
  busy,
}: {
  utxo: Utxo;
  wallets: Wallet[];
  funds: Fund[];
  onClose: () => void;
  onSubmit: (input: EditUtxoInput) => Promise<void>;
  busy: boolean;
}) {
  const [address, setAddress] = useState(utxo.address ?? "");
  const [label, setLabel] = useState(utxo.label ?? "");
  const [amountSats, setAmountSats] = useState(String(utxo.amount_sats));
  const [receivedAt, setReceivedAt] = useState(
    utxo.received_at?.slice(0, 10) ?? "",
  );
  const [walletId, setWalletId] = useState(utxo.wallet_id ?? "");
  const [fundId, setFundId] = useState(utxo.fund_id ?? "");
  const [error, setError] = useState<string | null>(null);
  const selectableWallets = activeWallets(wallets);

  const todayLabel = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}/${m}/${d}`;
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const amount = Number(amountSats.trim());
    if (!Number.isFinite(amount) || amount < 0) {
      setError("Enter a valid amount (sats)");
      return;
    }

    let normalizedReceived: string | null = null;
    const receivedTrimmed = receivedAt.trim();
    if (receivedTrimmed) {
      normalizedReceived = normalizePurchaseDateInput(receivedTrimmed);
      if (!normalizedReceived) {
        setError("Use YYYY-MM-DD or YYYY/MM/DD for date received");
        return;
      }
    }

    try {
      await onSubmit({
        address: address.trim() || null,
        label: label.trim() || null,
        amountSats: Math.trunc(amount),
        receivedAt: normalizedReceived,
        walletId: walletId.trim() || null,
        fundId: fundId.trim() || null,
      });
      onClose();
    } catch {
      // syncError shown by parent
    }
  };

  return (
    <form className="space-y-3" onSubmit={submit}>
      <p className="text-sm text-onSurfaceVariant">
        Editing <span className="font-medium text-onSurface">{formatUtxoPrimaryLabel(utxo)}</span>
      </p>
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
        Amount (sats), set by its purchases
        <input
          className="input mt-1 disabled:opacity-60"
          inputMode="numeric"
          disabled
          value={amountSats}
          onChange={(event) => {
            setAmountSats(event.target.value);
            setError(null);
          }}
        />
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
        <legend className="text-sm text-onSurfaceVariant">Wallet (optional)</legend>
        <button
          type="button"
          className={walletId === "" ? "btn-primary w-full text-sm" : "btn-ghost w-full text-sm"}
          onClick={() => setWalletId("")}
        >
          {walletId === "" ? "✓ None" : "None"}
        </button>
        {selectableWallets.map((wallet) => (
          <button
            key={wallet.id}
            type="button"
            className={
              walletId === wallet.id ? "btn-primary w-full text-sm" : "btn-ghost w-full text-sm"
            }
            onClick={() => setWalletId(wallet.id)}
          >
            {walletId === wallet.id ? `✓ ${wallet.name}` : wallet.name}
          </button>
        ))}
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm text-onSurfaceVariant">Fund (optional)</legend>
        <button
          type="button"
          className={fundId === "" ? "btn-primary w-full text-sm" : "btn-ghost w-full text-sm"}
          onClick={() => setFundId("")}
        >
          {fundId === "" ? "✓ None" : "None"}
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
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}
