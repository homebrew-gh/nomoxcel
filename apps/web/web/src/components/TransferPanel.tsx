import { useMemo, useState } from "react";
import type { Fund, Purchase, PurchaseGroup, Utxo, Wallet } from "../lib/appData";
import { activeWallets, walletDisplayName } from "../lib/appData";
import { useBtcUnit } from "../lib/btcUnit";
import { formatCalendarDate, formatUsd, formatUtxoPrimaryLabel } from "../lib/format";
import { normalizePurchaseDateInput } from "../lib/purchaseMath";
import {
  previewTransferLots,
  type ApplyTransferInput,
} from "../lib/transferMath";

export function TransferPanel({
  selectedUtxos,
  purchases,
  purchaseGroups,
  wallets,
  funds,
  busy,
  onClose,
  onSubmit,
}: {
  selectedUtxos: Utxo[];
  purchases: Purchase[];
  purchaseGroups: PurchaseGroup[];
  wallets: Wallet[];
  funds: Fund[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (input: ApplyTransferInput) => Promise<void>;
}) {
  const { formatAmount } = useBtcUnit();
  const selectableWallets = activeWallets(wallets);
  const defaultWallet =
    selectedUtxos.find((u) =>
      selectableWallets.some((wallet) => wallet.id === u.wallet_id),
    )?.wallet_id ?? selectableWallets[0]?.id ?? "";
  const [feesSats, setFeesSats] = useState("0");
  const sourceTotalSats = selectedUtxos.reduce(
    (sum, utxo) => sum + utxo.amount_sats,
    0,
  );
  const [sendAmountSats, setSendAmountSats] = useState(String(sourceTotalSats));
  const [address, setAddress] = useState("");
  const [changeAddress, setChangeAddress] = useState("");
  const [walletId, setWalletId] = useState(defaultWallet);
  const [fundId, setFundId] = useState<string>("");
  const [label, setLabel] = useState(
    selectedUtxos.length > 1 ? "Consolidate" : "Transfer",
  );
  const [transferDate, setTransferDate] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}`;
  });
  const [error, setError] = useState<string | null>(null);

  const sourceIds = selectedUtxos.map((u) => u.id);
  const parsedFees = Number(feesSats.trim());
  const feeTotal =
    Number.isFinite(parsedFees) && parsedFees > 0 ? Math.trunc(parsedFees) : 0;
  const parsedSend = Number(sendAmountSats.trim());
  const sendTotal =
    Number.isFinite(parsedSend) && parsedSend > 0
      ? Math.trunc(parsedSend)
      : 0;

  const preview = useMemo(
    () =>
      previewTransferLots(
        selectedUtxos,
        purchaseGroups,
        purchases,
        sourceIds,
        feeTotal,
        sendTotal > 0 ? sendTotal : null,
      ),
    [feeTotal, purchaseGroups, purchases, selectedUtxos, sendTotal, sourceIds],
  );
  const isPartial = preview.changeSats > 0;

  const unassignedSources = selectedUtxos.filter((u) => !u.wallet_id);
  const allFallback =
    preview.lotsIn.length > 0 &&
    preview.lotsIn.every((lot) => lot.isFallback && (lot.basisUsdTotal ?? 0) <= 0);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!address.trim()) {
      setError("Destination address is required.");
      return;
    }
    if (!walletId.trim()) {
      setError("Destination wallet is required.");
      return;
    }
    if (feeTotal >= preview.sourceSats) {
      setError("Network fees must be less than total source sats.");
      return;
    }
    if (sendTotal < 1) {
      setError("Amount to send must be at least 1 sat.");
      return;
    }
    const effectiveSend = Math.min(sendTotal, preview.maxSendable);
    if (effectiveSend < 1) {
      setError("Amount to send plus network fees cannot exceed the selected UTXO total.");
      return;
    }
    const leftoverSats = preview.sourceSats - effectiveSend - feeTotal;
    if (leftoverSats > 0 && !changeAddress.trim()) {
      setError(
        "Enter the change address. Leftover sats go to a new address, not the original UTXO address.",
      );
      return;
    }
    if (
      leftoverSats > 0 &&
      changeAddress.trim() === address.trim()
    ) {
      setError("Change address must be different from the destination address.");
      return;
    }
    const isoDate = normalizePurchaseDateInput(transferDate);
    if (!isoDate) {
      setError("Transfer date must be YYYY/MM/DD or YYYY-MM-DD.");
      return;
    }
    try {
      await onSubmit({
        sourceUtxoIds: sourceIds,
        networkFeesSats: feeTotal,
        address: address.trim(),
        walletId: walletId.trim(),
        fundId: fundId.trim() || null,
        label: label.trim() || null,
        transferDate: isoDate,
        sendAmountSats: effectiveSend,
        changeAddress: leftoverSats > 0 ? changeAddress.trim() : null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Transfer failed.");
    }
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-onSurfaceVariant">
        Move or consolidate {selectedUtxos.length} UTXO(s). This is{" "}
        <strong className="text-onSurface">not a sale</strong> — cost basis lots
        carry forward; network fees reduce sats only. To send a test amount to a
        new wallet, lower <strong className="text-onSurface">Amount to send</strong>{" "}
        below the source total. Leftover sats go to a new change address in the
        original wallet — not back to the spent UTXO's address.
      </p>

      <div className="rounded-card border border-outline bg-bg p-3 space-y-2 text-sm">
        <div className="font-medium text-onSurface">Sources</div>
        {selectedUtxos.map((utxo) => (
          <div
            key={utxo.id}
            className="flex justify-between gap-3 text-onSurfaceVariant"
          >
            <span className="truncate">
              {utxo.address ?? formatUtxoPrimaryLabel(utxo)} ·{" "}
              {walletDisplayName(utxo.wallet_id, wallets)}
            </span>
            <span className="font-mono shrink-0">
              {formatAmount(utxo.amount_sats)}
            </span>
          </div>
        ))}
        <div className="flex justify-between border-t border-outline pt-2 text-onSurface">
          <span>Total in</span>
          <span className="font-mono">{formatAmount(preview.sourceSats)}</span>
        </div>
      </div>

      {unassignedSources.length > 0 ? (
        <p className="text-sm text-warnDot">
          {unassignedSources.length} source UTXO(s) have no wallet assigned.
          Destination wallet is still required for the new hop.
        </p>
      ) : null}

      {allFallback ? (
        <p className="text-sm text-warnDot">
          No purchase lots linked — destination will carry unsubstantiated ($0)
          basis unless a manual cost basis exists. IRS treats missing basis as
          $0.
        </p>
      ) : null}

      <label className="block space-y-1 text-sm">
        <span className="text-onSurfaceVariant">Destination address</span>
        <input
          className="input font-mono"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          placeholder="bc1q…"
          required
          disabled={busy}
        />
        <span className="block text-xs text-onSurfaceVariant">
          Address that receives the sent amount.
        </span>
      </label>

      {isPartial ? (
        <label className="block space-y-1 text-sm">
          <span className="text-onSurfaceVariant">Change address</span>
          <input
            className="input font-mono"
            value={changeAddress}
            onChange={(e) => setChangeAddress(e.target.value)}
            placeholder="bc1q…"
            required
            disabled={busy}
          />
          <span className="block text-xs text-onSurfaceVariant">
            Leftover sats ({formatAmount(preview.changeSats)}) go here. This is
            a new address in the source wallet, not{" "}
            {selectedUtxos
              .map((utxo) => utxo.address)
              .filter(Boolean)
              .join(" or ") || "the spent UTXO address"}
            .
          </span>
        </label>
      ) : null}

      <label className="block space-y-1 text-sm">
        <span className="text-onSurfaceVariant">Destination wallet</span>
        <select
          className="input"
          value={walletId}
          onChange={(e) => setWalletId(e.target.value)}
          required
          disabled={busy}
        >
          <option value="">Select wallet…</option>
          {selectableWallets.map((wallet) => (
            <option key={wallet.id} value={wallet.id}>
              {wallet.name}
            </option>
          ))}
        </select>
      </label>

      <label className="block space-y-1 text-sm">
        <span className="text-onSurfaceVariant">Fund (optional)</span>
        <select
          className="input"
          value={fundId}
          onChange={(e) => setFundId(e.target.value)}
          disabled={busy}
        >
          <option value="">None</option>
          {funds.map((fund) => (
            <option key={fund.id} value={fund.id}>
              {fund.name}
            </option>
          ))}
        </select>
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-sm">
          <span className="text-onSurfaceVariant">Amount to send (sats)</span>
          <input
            className="input font-mono"
            value={sendAmountSats}
            onChange={(e) => setSendAmountSats(e.target.value)}
            inputMode="numeric"
            disabled={busy}
          />
          <span className="block text-xs text-onSurfaceVariant">
            Destination receives this many sats. Default is the full source
            total; reduce it for a test send or partial move.
          </span>
          <button
            type="button"
            className="btn-ghost text-xs"
            disabled={busy || preview.maxSendable <= 0}
            onClick={() => setSendAmountSats(String(preview.maxSendable))}
          >
            Send all leftover after fees ({formatAmount(preview.maxSendable)})
          </button>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-onSurfaceVariant">Network fees (sats)</span>
          <input
            className="input font-mono"
            value={feesSats}
            onChange={(e) => setFeesSats(e.target.value)}
            inputMode="numeric"
            disabled={busy}
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-onSurfaceVariant">Transfer date</span>
          <input
            className="input"
            value={transferDate}
            onChange={(e) => setTransferDate(e.target.value)}
            placeholder="YYYY/MM/DD"
            disabled={busy}
          />
        </label>
      </div>

      <label className="block space-y-1 text-sm">
        <span className="text-onSurfaceVariant">Label (optional)</span>
        <input
          className="input"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          disabled={busy}
        />
      </label>

      <div className="rounded-card border border-outline bg-bg p-3 space-y-2 text-sm">
        <div className="flex justify-between text-onSurface">
          <span>Destination receives</span>
          <span className="font-mono">
            {formatAmount(preview.destinationSats)}
          </span>
        </div>
        <div className="flex justify-between text-onSurfaceVariant">
          <span>Network fees</span>
          <span className="font-mono">{formatAmount(preview.feesSats)}</span>
        </div>
        {isPartial ? (
          <div className="flex justify-between gap-3 text-onSurface">
            <span>
              Change to{" "}
              <span className="font-mono">
                {changeAddress.trim() || "new source-wallet address"}
              </span>
            </span>
            <span className="font-mono shrink-0">
              {formatAmount(preview.changeSats)}
            </span>
          </div>
        ) : null}
        <div className="font-medium text-onSurface pt-1">Lot preview</div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-onSurfaceVariant">
                <th className="py-1 pr-2">Purchase</th>
                <th className="py-1 pr-2">Acquired</th>
                <th className="py-1 pr-2">In</th>
                <th className="py-1 pr-2">Out</th>
                <th className="py-1">Basis</th>
              </tr>
            </thead>
            <tbody>
              {preview.lotsOut.map((lot) => {
                const purchase = lot.purchaseId
                  ? purchases.find((p) => p.id === lot.purchaseId)
                  : null;
                const inLot = preview.lotsIn.find(
                  (l) =>
                    (l.purchaseId ?? null) === (lot.purchaseId ?? null) &&
                    l.isFallback === lot.isFallback,
                );
                const basisUsd = lot.isFallback
                  ? lot.basisUsdTotal ?? 0
                  : lot.sats * ((lot.priceUsdPerBtc ?? 0) / 100_000_000);
                return (
                  <tr key={`${lot.purchaseId ?? "fb"}-${lot.acquiredAt}`}>
                    <td className="py-1 pr-2 text-onSurface">
                      {purchase?.exchange ??
                        (lot.isFallback ? "Unsubstantiated" : "—")}
                    </td>
                    <td className="py-1 pr-2 text-onSurfaceVariant">
                      {formatCalendarDate(lot.acquiredAt)}
                    </td>
                    <td className="py-1 pr-2 font-mono text-onSurfaceVariant">
                      {formatAmount(inLot?.sats ?? lot.sats)}
                    </td>
                    <td className="py-1 pr-2 font-mono text-onSurface">
                      {formatAmount(lot.sats)}
                    </td>
                    <td className="py-1 font-mono text-onSurfaceVariant">
                      {formatUsd(basisUsd)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {isPartial && preview.changeLots.length > 0 ? (
          <div className="pt-2 text-xs text-onSurfaceVariant">
            Change keeps {formatAmount(preview.changeSats)} across{" "}
            {preview.changeLots.length} lot(s) in the source wallet, with the
            same purchase dates.
          </div>
        ) : null}
      </div>

      {error ? <p className="text-sm text-error">{error}</p> : null}

      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          className="btn-ghost text-sm"
          onClick={onClose}
          disabled={busy}
        >
          Cancel
        </button>
        <button type="submit" className="btn-primary text-sm" disabled={busy}>
          {busy ? "Saving…" : "Confirm transfer"}
        </button>
      </div>
    </form>
  );
}
