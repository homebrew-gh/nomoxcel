import { useState, type FormEvent } from "react";
import type { Spend } from "../lib/appData";
import { normalizePurchaseDateInput } from "../lib/relayMutations";
import { useBtcUnit } from "../lib/btcUnit";

export type EditSpendInput = {
  sellPriceUsd: number;
  saleFeesUsd?: number | null;
  exchangeVendor: string;
  referenceNumber?: string | null;
  spendDate?: string | null;
  memo?: string | null;
};

export function EditSpendPanel({
  spend,
  onClose,
  onSubmit,
  busy,
}: {
  spend: Spend;
  onClose: () => void;
  onSubmit: (input: EditSpendInput) => Promise<void>;
  busy: boolean;
}) {
  const [sellPriceUsd, setSellPriceUsd] = useState(
    Number.isInteger(spend.sell_price_usd)
      ? String(spend.sell_price_usd)
      : String(spend.sell_price_usd),
  );
  const [saleFeesUsd, setSaleFeesUsd] = useState(
    spend.sale_fees_usd != null ? String(spend.sale_fees_usd) : "",
  );
  const [exchangeVendor, setExchangeVendor] = useState(spend.exchange_vendor);
  const [referenceNumber, setReferenceNumber] = useState(spend.reference_number ?? "");
  const [spendDate, setSpendDate] = useState(spend.spend_date?.slice(0, 10) ?? "");
  const [memo, setMemo] = useState(spend.memo ?? "");
  const [error, setError] = useState<string | null>(null);
  const { unit, formatAmount } = useBtcUnit();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const price = Number(sellPriceUsd.trim());
    const exchangeTrim = exchangeVendor.trim();
    const feesTrim = saleFeesUsd.trim();
    const feesUsd = feesTrim ? Number(feesTrim) : null;

    if (!Number.isFinite(price) || price < 0) {
      setError("Enter a valid sell price (USD per BTC)");
      return;
    }
    if (!exchangeTrim) {
      setError("Enter exchange or vendor");
      return;
    }
    if (feesUsd != null && (!Number.isFinite(feesUsd) || feesUsd < 0)) {
      setError("Enter valid selling fees (USD)");
      return;
    }

    let normalizedDate: string | null = null;
    const dateTrimmed = spendDate.trim();
    if (dateTrimmed) {
      normalizedDate = normalizePurchaseDateInput(dateTrimmed);
      if (!normalizedDate) {
        setError("Use YYYY-MM-DD or YYYY/MM/DD for spend date");
        return;
      }
    }

    try {
      await onSubmit({
        sellPriceUsd: price,
        saleFeesUsd: feesUsd,
        exchangeVendor: exchangeTrim,
        referenceNumber: referenceNumber.trim() || null,
        spendDate: normalizedDate,
        memo: memo.trim() || null,
      });
      onClose();
    } catch {
      // syncError shown by parent
    }
  };

  return (
    <form className="space-y-3" onSubmit={submit}>
      <p className="text-sm text-onSurfaceVariant">
        UTXO breakdown and {unit === "btc" ? "BTC" : "sats"} total stay the same (
        {formatAmount(spend.total_sats)}). Adjust price, vendor, dates, or notes.
      </p>
      <label className="block text-sm text-onSurfaceVariant">
        Sell price (USD per BTC)
        <input
          className="input mt-1"
          inputMode="decimal"
          value={sellPriceUsd}
          onChange={(event) => {
            setSellPriceUsd(event.target.value);
            setError(null);
          }}
          autoFocus
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Selling fees (USD, optional)
        <input
          className="input mt-1"
          inputMode="decimal"
          value={saleFeesUsd}
          onChange={(event) => setSaleFeesUsd(event.target.value)}
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Vendor / exchange
        <input
          className="input mt-1"
          value={exchangeVendor}
          onChange={(event) => {
            setExchangeVendor(event.target.value);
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
      <label className="block text-sm text-onSurfaceVariant">
        Spend date (optional)
        <input
          className="input mt-1"
          placeholder="YYYY-MM-DD"
          value={spendDate}
          onChange={(event) => {
            setSpendDate(event.target.value);
            setError(null);
          }}
        />
      </label>
      <label className="block text-sm text-onSurfaceVariant">
        Note (optional)
        <textarea
          className="input mt-1 min-h-20"
          value={memo}
          onChange={(event) => setMemo(event.target.value)}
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
          {busy ? "Saving…" : "Save changes"}
        </button>
      </div>
    </form>
  );
}
