import { useMemo, useState, type FormEvent } from "react";
import type { Purchase, PurchaseGroup, Utxo } from "../lib/appData";
import { useBtcUnit } from "../lib/btcUnit";
import { formatUsd, formatUtxoPrimaryLabel } from "../lib/format";
import { normalizePurchaseDateInput } from "../lib/purchaseMath";
import type { RecordSpendInput } from "../lib/spendMath";
import {
  buildSpendDisposals,
  previewSpendDisposals,
} from "../lib/spendMath";
import { isPendingUtxo } from "../lib/transferMath";

export function RecordSpendPanel({
  utxos,
  purchases,
  purchaseGroups,
  busy,
  initial,
  onClose,
  onSubmit,
}: {
  utxos: Utxo[];
  purchases: Purchase[];
  purchaseGroups: PurchaseGroup[];
  busy: boolean;
  /** Coins and a date to start from, for a sale already seen on the chain. */
  initial?: { utxoIds: string[]; date: string | null };
  onClose: () => void;
  onSubmit: (input: RecordSpendInput) => Promise<void>;
}) {
  const { formatAmount } = useBtcUnit();
  const [selected, setSelected] = useState<Set<string>>(new Set(initial?.utxoIds));
  const [satsById, setSatsById] = useState<Record<string, string>>({});
  const [sellPrice, setSellPrice] = useState("");
  const [vendor, setVendor] = useState("");
  const [fees, setFees] = useState("");
  const [date, setDate] = useState(initial?.date ?? "");
  const [reference, setReference] = useState("");
  const [memo, setMemo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const parsedPrice = Number(sellPrice);
  const parsedFees = fees.trim() ? Number(fees) : 0;
  const previewDisposals = useMemo(
    () =>
      utxos
        .filter((utxo) => selected.has(utxo.id))
        .map((utxo) => ({
          utxoId: utxo.id,
          satsDisposed: Number(satsById[utxo.id] ?? utxo.amount_sats),
        }))
        .filter(
          (row) =>
            Number.isSafeInteger(row.satsDisposed) && row.satsDisposed > 0,
        ),
    [satsById, selected, utxos],
  );
  const preview = useMemo(
    () =>
      previewSpendDisposals(
        utxos,
        purchaseGroups,
        purchases,
        previewDisposals,
        Number.isFinite(parsedPrice) ? parsedPrice : 0,
        Number.isFinite(parsedFees) ? parsedFees : 0,
      ),
    [
      parsedFees,
      parsedPrice,
      previewDisposals,
      purchaseGroups,
      purchases,
      utxos,
    ],
  );

  const unproven = utxos.filter((utxo) => selected.has(utxo.id) && isPendingUtxo(utxo)).length;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const price = Number(sellPrice);
    const saleFees = fees.trim() ? Number(fees) : null;
    const spendDate = date.trim() ? normalizePurchaseDateInput(date) : null;
    if (selected.size === 0) return setError("Select at least one UTXO.");
    if (!Number.isFinite(price) || price < 0) return setError("Enter a valid sell price.");
    if (!vendor.trim()) return setError("Enter an exchange or vendor.");
    if (saleFees != null && (!Number.isFinite(saleFees) || saleFees < 0)) {
      return setError("Enter valid sale fees.");
    }
    if (date.trim() && !spendDate) return setError("Use YYYY-MM-DD for spend date.");
    try {
      const disposals = buildSpendDisposals(utxos, selected, satsById);
      await onSubmit({
        disposals,
        sellPriceUsd: price,
        exchangeVendor: vendor.trim(),
        saleFeesUsd: saleFees,
        spendDate,
        referenceNumber: reference.trim() || null,
        memo: memo.trim() || null,
      });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not record spend.");
    }
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-onSurfaceVariant">
        Select outputs and enter the sats disposed from each. Purchase lots,
        acquisition dates, and basis are snapshotted now.
      </p>
      <div className="max-h-56 space-y-2 overflow-y-auto">
        {utxos.map((utxo) => {
          const name = formatUtxoPrimaryLabel(utxo);
          return (
          <label
            key={utxo.id}
            className="flex items-center justify-between gap-3 rounded-card border border-outline bg-bg px-3 py-2 text-sm"
          >
            <span className="flex min-w-0 items-center gap-3">
              <input
                type="checkbox"
                checked={selected.has(utxo.id)}
                onChange={(event) => {
                  const next = new Set(selected);
                  if (event.target.checked) {
                    next.add(utxo.id);
                    setSatsById((current) => ({
                      ...current,
                      [utxo.id]: String(utxo.amount_sats),
                    }));
                  } else next.delete(utxo.id);
                  setSelected(next);
                }}
                disabled={busy}
              />
              <span className="truncate font-mono text-onSurface">
                {name}
                {isPendingUtxo(utxo) ? (
                  <span className="block text-xs text-warnDot">No transaction id</span>
                ) : null}
              </span>
            </span>
            {selected.has(utxo.id) ? (
              <input
                className="input w-36 font-mono"
                type="number"
                inputMode="numeric"
                aria-label={`Sats disposed for ${name}`}
                value={satsById[utxo.id] ?? String(utxo.amount_sats)}
                onChange={(event) =>
                  setSatsById((current) => ({
                    ...current,
                    [utxo.id]: event.target.value,
                  }))
                }
                min={1}
                max={utxo.amount_sats}
                step={1}
                required
                disabled={busy}
              />
            ) : (
              <span className="shrink-0 text-onSurfaceVariant">
                {formatAmount(utxo.amount_sats)}
              </span>
            )}
          </label>
          );
        })}
      </div>
      {unproven > 0 ? (
        <p className="rounded-card border border-warnDot/40 bg-warnDot/10 px-3 py-2 text-sm text-warnDot" role="status">
          {unproven === 1 ? "One coin here has" : `${unproven} coins here have`} no transaction id. You can sell
          now and add it later on the UTXO tab, but until then the proof for your tax records is incomplete.
        </p>
      ) : null}
      <div className="grid gap-2 rounded-card border border-outline bg-bg p-3 text-sm sm:grid-cols-3">
        <span>Total: {formatAmount(preview.totalSats)}</span>
        <span>Net proceeds: {formatUsd(preview.proceedsUsd)}</span>
        <span>Basis: {formatUsd(preview.basisUsd)}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Sell price (USD/BTC)" value={sellPrice} onChange={setSellPrice} />
        <Field label="Vendor / exchange" value={vendor} onChange={setVendor} />
        <Field label="Selling fees USD (optional)" value={fees} onChange={setFees} />
        <Field label="Spend date (YYYY-MM-DD)" value={date} onChange={setDate} />
        <Field label="Reference (optional)" value={reference} onChange={setReference} />
        <Field label="Note (optional)" value={memo} onChange={setMemo} />
      </div>
      {error ? <p className="text-sm text-error">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Saving…" : "Record spend"}
        </button>
      </div>
    </form>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block text-sm text-onSurfaceVariant">
      {label}
      <input
        className="input mt-1"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}
