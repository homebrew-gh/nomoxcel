/** Settings on NoMoXcel's own server. */
import { useCallback, useEffect, useState } from "react";
import { DisplaySection } from "../components/DisplaySection";
import { NamedListSection } from "../components/NamedListSection";
import * as session from "../lib/server/session";
import type { Invitation } from "../lib/server/session";
import { useHouseholdData } from "../lib/householdData";
import { fundReferenceReasons, walletReferenceReasons } from "../lib/walletFund";
import { FiatLifeSection } from "./FiatLifeSection";
import { ActionForm, Field } from "./forms";
import { ImportSection } from "./ImportSection";
import { NostrKeysSection } from "./NostrKeysSection";
import { PasswordSection } from "./PasswordSection";
import { useGettingStarted } from "./useGettingStarted";
import { FRESH, isShown } from "../lib/gettingStarted";
import { NoticesSection } from "./NoticesSection";
import { useServerData } from "./ServerData";
import { useHousehold, useSession } from "./SessionContext";

export default function ServerSettings() {
  const { household } = useHousehold();
  const { wallets, funds, utxos, transfers, spends, savingsGoals } = useHouseholdData();
  const { addNamed, renameNamed, deleteNamed, archiveWallet } = useServerData();
  // A new password ends FiatLife's key, so that list is read again.
  const [passwords, setPasswords] = useState(0);
  return (
    <div className="space-y-4 p-4 sm:p-6">
      <DisplaySection />
      <NamedListSection
        title="Wallets"
        noun="wallet"
        description="Archive wallets you no longer use. Archived wallets stay visible in existing UTXOs and history, but are hidden from new assignments."
        emptyLabel="No wallets yet."
        addLabel="Add wallet"
        nameLabel="Wallet name"
        namePlaceholder="e.g. Cold storage"
        items={wallets.map((w) => ({
          id: w.id,
          name: w.name,
          archived: Boolean(w.archived_at),
          deleteBlockedBy: walletReferenceReasons(w.id, utxos, transfers, spends),
        }))}
        onAdd={(name) => addNamed("wallets", name)}
        onRename={(id, name) => renameNamed("wallets", id, name)}
        onArchive={(id) => archiveWallet(id, true)}
        onRestore={(id) => archiveWallet(id, false)}
        onDelete={(id) => deleteNamed("wallets", id)}
      />
      <NamedListSection
        title="Funds"
        noun="fund"
        description="Funds let you group UTXOs (e.g. Emergency Fund, House Fund). Assign them on the UTXO tab. Empty funds can be deleted."
        emptyLabel="No funds yet."
        addLabel="Add fund"
        nameLabel="Fund name"
        namePlaceholder="e.g. Emergency Fund"
        items={funds.map((f) => ({ id: f.id, name: f.name, deleteBlockedBy: fundReferenceReasons(f.id, utxos, savingsGoals) }))}
        onAdd={(name) => addNamed("funds", name)}
        onRename={(id, name) => renameNamed("funds", id, name)}
        onDelete={(id) => deleteNamed("funds", id)}
      />
      <HouseholdSection />
      <PasswordSection onChanged={() => setPasswords((n) => n + 1)} />
      <NostrKeysSection />
      <NoticesSection />
      <FiatLifeSection key={passwords} />
      {household.role === "owner" ? <ImportSection /> : null}
      <section className="card p-6">
        <h2 className="text-lg font-semibold text-onSurface">Your data</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">
          Your records are kept in a database on this server and nowhere else. NoMoXcel never asks for, or holds, the keys to your bitcoin.
        </p>
      </section>
      <GettingStartedAgain />
    </div>
  );
}

/** Brings the Getting started card back to Home. */
function GettingStartedAgain() {
  const records = useHouseholdData();
  const { state, ready, save, error } = useGettingStarted();
  const shown = isShown(state, records);
  if (!ready) return null;
  return (
    <section className="card space-y-3 p-6">
      <h2 className="text-lg font-semibold text-onSurface">Getting started</h2>
      <p className="text-sm text-onSurfaceVariant">{shown ? "The steps for your phone and a backup are on Home." : "See the steps for your phone and a backup on Home again."}</p>
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      {shown ? null : (
        <button type="button" className="btn-ghost w-full" onClick={() => void save(FRESH)}>
          Show Getting started
        </button>
      )}
    </section>
  );
}

function HouseholdSection() {
  const { me, household, members } = useHousehold();
  const { state, choose } = useSession();
  const owner = household.role === "owner";
  const households = state.status === "signed-in" ? state.households : [];
  const [open, setOpen] = useState<Invitation[]>([]);
  const [who, setWho] = useState("");
  const [made, setMade] = useState<{ link: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (owner) setOpen(await session.invitations());
  }, [owner]);
  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  return (
    <section className="card space-y-4 p-6">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">People</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">Who can open {household.title}.</p>
      </div>
      {households.length > 1 ? (
        <Field id="household" label="Household">
          <select id="household" className="input" value={household.slug} onChange={(e) => choose(e.target.value)}>
            {households.map((h) => (
              <option key={h.slug} value={h.slug}>
                {h.title}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <ul className="divide-y divide-outline rounded-card border border-outline text-sm text-onSurface">
        {members.map((m) => (
          <li key={m.user_id} className="flex justify-between gap-3 px-4 py-3">
            <span>
              {m.display_name}
              {m.user_id === me.id ? " (you)" : ""}
            </span>
            <span className="text-onSurfaceVariant">{m.role}</span>
          </li>
        ))}
        {open.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="min-w-0 truncate text-onSurfaceVariant">Invited: {i.email ?? i.nostr_pubkey}</span>
            <button
              type="button"
              className="btn-ghost shrink-0 px-3 py-1 text-xs"
              onClick={() => session.revokeInvitation(i.id).then(load).catch((e: Error) => setError(e.message))}
            >
              Take back
            </button>
          </li>
        ))}
      </ul>
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      {owner ? (
        <ActionForm
          label="Invite"
          busyLabel="Inviting…"
          disabled={!who.trim()}
          run={async () => {
            const w = who.trim();
            setMade(await session.invite(w.startsWith("npub1") ? { npub: w } : { email: w }));
            setWho("");
            await load();
          }}
        >
          <Field id="invite" label="Invite someone" hint="They will see every coin, purchase, sale and move here, and can change them. Only your tax profile stays yours.">
            <input id="invite" className="input" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Email address or npub1…" autoCapitalize="none" autoComplete="off" />
          </Field>
          {made ? (
            made.link ? (
              <div className="card-quiet space-y-1 p-3 text-sm text-onSurface">
                <p>Send them this link. It works once, for 7 days, and lets whoever has it join.</p>
                <p className="break-all font-mono text-xs">{made.link}</p>
              </div>
            ) : (
              <p className="card-quiet p-3 text-sm text-onSurface">They can join now by signing in here with that key.</p>
            )
          ) : null}
        </ActionForm>
      ) : null}
    </section>
  );
}
