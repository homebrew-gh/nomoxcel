export function ConfirmDeletePanel({
  message,
  confirmLabel = "Delete",
  busy,
  onCancel,
  onConfirm,
}: {
  message: string;
  confirmLabel?: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <>
      <p className="text-sm text-onSurfaceVariant">{message}</p>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn-primary bg-error hover:bg-error/90"
          disabled={busy}
          onClick={() => void onConfirm()}
        >
          {busy ? "Deleting…" : confirmLabel}
        </button>
      </div>
    </>
  );
}
