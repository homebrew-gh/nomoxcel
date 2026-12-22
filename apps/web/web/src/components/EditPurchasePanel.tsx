import { useState, type FormEvent } from "react";
import type { Purchase } from "../lib/appData";
import { normalizePurchaseDateInput } from "../lib/relayMutations";

export type EditPurchaseInput = {
  exchange: string;
  purchaseDate: string;
  btcAmountSats: number;
  btcPriceUsd: number;
  referenceNumber?: string | null;
};

export function EditPurchasePanel({
  purchase,
  onClose,
  onSubmit,
  busy,
}: {
  purchase: Purchase;
  onClose: () => void;
  onSubmit: (input: EditPurchaseInput) => Promise<void>;
  busy: boolean;
}) {
  const [exchange, setExchange] = useState(purchase.exchange);
  const [purchaseDate, setPurchaseDate] = useState(purchase.purchase_date.slice(0, 10));
  const [btcAmountSats, setBtcAmountSats] = useState(String(purchase.btc_amount_sats));
  const [btcPriceUsd, setBtcPriceUsd] = useState(String(purchase.btc_price_usd));
  const [referenceNumber, setReferenceNumber] = useState(purchase.reference_number ?? "");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const exchangeTrim = exchange.trim();
    const sats = Number(btcAmountSats.trim());
    const price = Number(btcPriceUsd.trim());
    const normalizedDate = normalizePurchaseDateInput(purchaseDate);

    if (!exchangeTrim) {
      setError("Enter exchange name");
      return;
    }
    if (!purchaseDate.trim()) {
      setError("Enter purchase date");
      return;
    }
    if (!normalizedDate) {
      setError("Invalid date format (use YYYY-MM-DD)");
      return;
    }
    if (!Number.isFinite(sats) || sats < 0) {
      setError("Enter a valid amount in sats");
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      setError("Enter a valid USD price per BTC");
      return;
    }

    try {
      await onSubmit({
        exchange: exchangeTrim,
        purchaseDate: normalizedDate,
        btcAmountSats: Math.trunc(sats),
        btcPriceUsd: price,
        referenceNumber: referenceNumber.trim() || null,
      });
      onClose();
    } catch {
      // syncError shown by parent
    }
  };

  return (
    <form className="space-y-3" onSubmit={submit}>
      <label className="block text-sm text-onSurfaceVariant">
        Vendor / exchange
        <input
          className="input mt-1"
          value={exchange}
          onChange={(event) => {
            setExchange(event.target.value);
            setError(null);
          }}
          autoFocus
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Purchase date
        <input
          className="input mt-1"
          placeholder="YYYY-MM-DD"
          value={purchaseDate}
          onChange={(event) => {
            setPurchaseDate(event.target.value);
            setError(null);
          }}
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Amount (sats)
        <input
          className="input mt-1"
          inputMode="numeric"
          value={btcAmountSats}
          onChange={(event) => {
            setBtcAmountSats(event.target.value);
            setError(null);
          }}
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        BTC price (USD)
        <input
          className="input mt-1"
          inputMode="decimal"
          value={btcPriceUsd}
          onChange={(event) => {
            setBtcPriceUsd(event.target.value);
            setError(null);
          }}
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Reference (optional)
        <input
          className="input mt-1"
          value={referenceNumber}
          onChange={(event) => setReferenceNumber(event.target.value)}
        />
      </label>
      {purchase.group_id ? (
        <p className="text-xs text-onSurfaceVariant">
          This lot is assigned to a UTXO. Editing amounts or dates does not change the assignment.
        </p>
      ) : null}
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
