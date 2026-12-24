import { useState, type FormEvent, type ReactNode } from "react";

/** A form whose button waits for `run`, and which shows what went wrong. */
export function ActionForm({
  run,
  label,
  busyLabel,
  disabled,
  children,
}: {
  run: () => Promise<unknown>;
  label: string;
  busyLabel: string;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      {children}
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" className="btn-primary w-full" disabled={busy || disabled}>
        {busy ? busyLabel : label}
      </button>
    </form>
  );
}

export function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      {children}
      {hint ? <p className="text-xs text-onSurfaceVariant mt-1">{hint}</p> : null}
    </div>
  );
}
