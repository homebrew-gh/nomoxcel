import { useState } from "react";
import {
  normalizePurchaseDateInput,
  todayPurchaseDate,
} from "../lib/relayMutations";

export function AddPurchasePanel({
  onClose,
  onSubmit,
  busy,
}: {
  onClose: () => void;
  onSubmit: (input: {
    exchange: string;
    purchaseDate: string;
    btcAmountSats: number;
    btcPriceUsd: number;
    referenceNumber?: string | null;
  }) => Promise<void>;
  busy: boolean;
}) {
  const [exchange, setExchange] = useState("");
  const [purchaseDate, setPurchaseDate] = useState(() => {
    const today = todayPurchaseDate();
    return today.slice(0, 10);
  });
  const [btcAmountSats, setBtcAmountSats] = useState("");
  const [btcPriceUsd, setBtcPriceUsd] = useState("");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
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
          placeholder="e.g. Swan, Coinbase"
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
          placeholder="100000"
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
          placeholder="95000"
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
          placeholder="Order or tx reference"
          value={referenceNumber}
          onChange={(event) => setReferenceNumber(event.target.value)}
        />
      </label>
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
          {busy ? "Saving…" : "Save purchase"}
        </button>
      </div>
    </form>
  );
}
