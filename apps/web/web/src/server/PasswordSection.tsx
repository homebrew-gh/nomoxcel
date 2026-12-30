/** Changing the password. The first one is random, made by StartOS. */
import { useState } from "react";
import { SecretInput } from "../components/SecretInput";
import { changePassword, MIN_PASSWORD } from "../lib/server/session";
import { ActionForm, Field } from "./forms";
import { useHousehold } from "./SessionContext";

export function PasswordSection({ onChanged }: { onChanged: () => void }) {
  const { me } = useHousehold();
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const show = (o: boolean) => {
    setOpen(o);
    setDone(false);
    setCurrent("");
    setNext("");
  };

  return (
    <section className="card space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">Password</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">
          You sign in as <span className="font-medium text-onSurface">{me.username}</span>.
        </p>
      </div>
      {!me.has_password ? (
        <p className="text-sm text-onSurfaceVariant">You have no password yet. To set one, run “Reset an Account” for NoMoXcel on your server and open the link it gives.</p>
      ) : open ? (
        <div className="space-y-3">
          <ActionForm
            label="Change password"
            busyLabel="Changing…"
            disabled={!current || next.length < MIN_PASSWORD}
            run={async () => {
              await changePassword(current, next);
              show(false);
              setDone(true);
              onChanged();
            }}
          >
            <p className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-onSurface">
              Your phone and other browsers will have to sign in again. Keys you made here stop working too, so if FiatLife reads your wallets, make it a new key under FiatLife below.
            </p>
            {/* So that a password manager knows whose password this is. */}
            <input className="sr-only" tabIndex={-1} aria-hidden type="text" autoComplete="username" value={me.username} readOnly />
            <Field id="current-password" label="Current password">
              <SecretInput id="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
            </Field>
            <Field id="changed-password" label="New password" hint={`At least ${MIN_PASSWORD} characters. Save it in your password manager.`}>
              <SecretInput id="changed-password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
            </Field>
          </ActionForm>
          <button type="button" className="btn-ghost w-full" onClick={() => show(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <>
          {done ? (
            <p className="text-sm text-successDot" role="status">
              Password changed. Other devices have to sign in again.
            </p>
          ) : null}
          <button type="button" className="btn-ghost w-full" onClick={() => show(true)}>
            Change password
          </button>
        </>
      )}
    </section>
  );
}
