import { useState, type FormEvent } from "react";

export function FinalizeTransferPanel({
  busy,
  onClose,
  onSubmit,
}: {
  busy: boolean;
  onClose: () => void;
  onSubmit: (txid: string, vout: number) => Promise<void>;
}) {
  const [txid, setTxid] = useState("");
  const [vout, setVout] = useState("0");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const outputIndex = Number(vout);
    if (!/^[0-9a-fA-F]{64}$/.test(txid.trim())) {
      setError("Transaction id must be 64 hexadecimal characters.");
      return;
    }
    if (!Number.isSafeInteger(outputIndex) || outputIndex < 0) {
      setError("Vout must be a nonnegative integer.");
      return;
    }
    try {
      await onSubmit(txid.trim(), outputIndex);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not finalize outpoint.");
    }
  };

  return (
    <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-onSurfaceVariant">
        Replace the pending destination with its confirmed transaction outpoint.
      </p>
      <label className="block space-y-1 text-sm text-onSurfaceVariant">
        Transaction id
        <input
          className="input mt-1 font-mono"
          value={txid}
          onChange={(event) => setTxid(event.target.value)}
          autoFocus
          disabled={busy}
        />
      </label>
      <label className="block space-y-1 text-sm text-onSurfaceVariant">
        Vout
        <input
          className="input mt-1 font-mono"
          inputMode="numeric"
          value={vout}
          onChange={(event) => setVout(event.target.value)}
          disabled={busy}
        />
      </label>
      {error ? <p className="text-sm text-error">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? "Publishing…" : "Finalize outpoint"}
        </button>
      </div>
    </form>
  );
}
