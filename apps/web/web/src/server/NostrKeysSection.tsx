/** The Nostr keys that sign in to this account: add this browser's or a signer app's, remove one. */
import { useCallback, useEffect, useState } from "react";
import { SecretInput } from "../components/SecretInput";
import * as session from "../lib/server/session";
import type { NostrKey } from "../lib/server/session";
import { extension, withBunker } from "../lib/server/signers";
import { ActionForm, Field } from "./forms";
import { useHousehold, useSession } from "./SessionContext";

/** Copy a key's public name, which is safe to share. */
function CopyNpub({ npub }: { npub: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = () =>
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(npub))
      .then(() => setCopied(true), () => setCopied(false));
  return (
    <button type="button" className="btn-ghost text-xs py-1" onClick={copy}>
      {copied === null ? "Copy" : copied ? "Copied" : "Select it to copy"}
    </button>
  );
}

const short = (k: NostrKey) => {
  const name = k.npub ?? k.pubkey;
  return `${name.slice(0, 12)}…${name.slice(-6)}`;
};

export function NostrKeysSection() {
  const { me } = useHousehold();
  const { refresh } = useSession();
  const [keys, setKeys] = useState<NostrKey[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<NostrKey | "add" | null>(null);
  const [password, setPassword] = useState("");
  const [link, setLink] = useState("");
  const [approve, setApprove] = useState<string | null>(null);

  const load = useCallback(() => session.nostrKeys().then(setKeys), []);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  const show = (what: NostrKey | "add" | null) => {
    setOpen(what);
    setPassword("");
    setLink("");
  };
  const done = async () => {
    show(null);
    await load();
  };

  const passwordField = (
    <Field id="keys-password" label="Your NoMoXcel password">
      <SecretInput id="keys-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
    </Field>
  );

  return (
    <section className="card p-5 space-y-4">
      <div>
        <h2 className="font-medium text-onSurface">Nostr keys</h2>
        <p className="text-sm text-onSurfaceVariant mt-1">Your public keys (npub). Any of these signs you in, and so does your password.</p>
      </div>
      {keys.length ? (
        <ul className="divide-y divide-outline rounded-card border border-outline text-sm">
          {keys.map((k) => (
            <li key={k.pubkey} className="flex items-center justify-between gap-3 px-4 py-3">
              <span className="min-w-0">
                <span className="block truncate">{k.label === "bootstrap" ? "First key" : k.label}</span>
                <span className="block break-all font-mono text-xs text-onSurfaceVariant">{k.npub ?? k.pubkey}</span>
              </span>
              <span className="flex shrink-0 flex-col gap-2 sm:flex-row">
                {k.npub ? <CopyNpub npub={k.npub} /> : null}
                {me.has_password ? (
                  <button type="button" className="btn-ghost text-xs py-1 shrink-0" onClick={() => show(k)}>
                    Remove
                  </button>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}

      {!me.has_password ? (
        <p className="text-sm text-onSurfaceVariant">To add or remove a key, first set a password: run “Reset an Account” for NoMoXcel on your server and open the link it gives.</p>
      ) : open === null ? (
        <button type="button" className="btn-ghost w-full" onClick={() => show("add")}>
          Add a key
        </button>
      ) : open === "add" ? (
        <div className="space-y-3">
          <ActionForm
            label={link.trim() ? "Add the signer app's key" : "Add this browser's key"}
            busyLabel="Waiting for the signer…"
            disabled={!password}
            run={async () => {
              if (link.trim()) {
                await withBunker(link, setApprove, (s) => session.addNostrKey(s, "Signer app", password)).finally(() => setApprove(null));
              } else {
                const signer = extension();
                if (!signer) throw new Error("This browser has no Nostr extension. Paste a signer link instead.");
                await session.addNostrKey(signer, "Browser extension", password);
              }
              await done();
            }}
          >
            {passwordField}
            <Field id="keys-link" label="Signer link (optional)" hint="Leave empty to add the key in this browser's extension. A signer app's link starts with bunker://">
              <input id="keys-link" className="input font-mono text-sm" value={link} onChange={(e) => setLink(e.target.value)} placeholder="bunker://" autoComplete="off" spellCheck={false} />
            </Field>
            {approve && /^https:/.test(approve) ? (
              <p className="card-quiet p-3 text-sm">
                The signer wants you to approve this first:{" "}
                <a href={approve} target="_blank" rel="noreferrer" className="text-primary underline">
                  open its page
                </a>
                .
              </p>
            ) : null}
          </ActionForm>
          <button type="button" className="btn-ghost w-full" onClick={() => show(null)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <ActionForm
            key={open.pubkey}
            label="Remove this key"
            busyLabel="Removing…"
            disabled={!password}
            run={async () => {
              await session.removeNostrKey(open.pubkey, password);
              await done();
              await refresh();
            }}
          >
            <p className="text-sm">
              <span className="font-mono text-xs">{short(open)}</span> won&apos;t sign you in any more, and anywhere signed in with it is signed out. An export made with it can&apos;t be imported again.
            </p>
            {passwordField}
          </ActionForm>
          <button type="button" className="btn-ghost w-full" onClick={() => show(null)}>
            Cancel
          </button>
        </div>
      )}
    </section>
  );
}
