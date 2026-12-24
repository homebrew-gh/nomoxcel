/** The key FiatLife reads wallet totals with: make one, see the ones there are, remove one. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { send } from "../lib/server/http";
import { makePeers, type PeerKey } from "../lib/server/peers";
import { ActionForm, Field } from "./forms";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function FiatLifeSection() {
  const peers = useMemo(() => makePeers(send), []);
  const [keys, setKeys] = useState<PeerKey[]>([]);
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => peers.list().then(setKeys), [peers]);
  useEffect(() => {
    load().catch((e) => setError(said(e)));
  }, [load]);

  return (
    <section className="card space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">FiatLife</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">
          Let FiatLife count your bitcoin in your net worth. Make a key here and paste it into FiatLife&apos;s settings. It reads your wallets&apos; names and how many sats each holds, and nothing else.
        </p>
      </div>
      {keys.length ? (
        <ul className="divide-y divide-outline rounded-card border border-outline text-sm text-onSurface">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <span>
                {k.label} key
                <span className="block text-xs text-onSurfaceVariant">{k.lastUsed ? `Last used ${new Date(k.lastUsed).toLocaleString()}` : "Not used yet"}</span>
              </span>
              <button
                type="button"
                className="btn-ghost shrink-0 px-3 py-1 text-xs"
                onClick={() => {
                  if (!window.confirm("Remove this key? FiatLife stops reading your wallets at once.")) return;
                  setMade(null);
                  peers.remove(k.id).then(load).catch((e) => setError(said(e)));
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      {made ? (
        <Field id="fiatlife-key" label="Your key for FiatLife" hint="Copy it now. It's shown only this once.">
          <input id="fiatlife-key" className="input font-mono text-sm" readOnly value={made} onFocus={(e) => e.target.select()} autoComplete="off" spellCheck={false} />
        </Field>
      ) : (
        <ActionForm
          label={keys.length ? "Make another key" : "Make a key"}
          busyLabel="Making…"
          run={async () => {
            setMade(await peers.make());
            await load();
          }}
        />
      )}
    </section>
  );
}
