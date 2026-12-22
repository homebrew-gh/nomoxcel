import { useEffect, useState } from "react";
import clsx from "clsx";
import { useNavigate } from "react-router-dom";
import { RelayBackupSection } from "../../components/RelayBackupSection";
import { RelayStatusCards } from "../../components/RelayStatusCards";
import { ApiError, api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useBtcUnit } from "../../lib/btcUnit";
import {
  isAllowedRelayUrl,
  normalizeRelayUrls,
  relayUrlsFromStatus,
  RELAY_URL_POLICY,
} from "../../lib/relayUrl";
import { useRelayData } from "../../lib/useRelayData";
import {
  addFund,
  addWallet,
  archiveWallet,
  deleteFund,
  deleteWallet,
  fundReferenceReasons,
  renameFund,
  renameWallet,
  restoreWallet,
  walletReferenceReasons,
} from "../../lib/walletFund";

export function SettingsTab() {
  const { status, refresh, lock, wipe } = useAuth();
  const { unit, setUnit } = useBtcUnit();
  const { wallets, funds, utxos, transfers, spends, savingsGoals, reload } =
    useRelayData();
  const navigate = useNavigate();
  const [relayUrls, setRelayUrls] = useState<string[]>(() =>
    relayUrlsFromStatus(status),
  );
  const [newRelayInput, setNewRelayInput] = useState("");
  const [relayInputError, setRelayInputError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [wipePassphrase, setWipePassphrase] = useState("");
  const [wipeConfirm, setWipeConfirm] = useState("");
  const [wipeError, setWipeError] = useState<string | null>(null);
  const [wipeBusy, setWipeBusy] = useState(false);

  useEffect(() => {
    setRelayUrls(relayUrlsFromStatus(status));
  }, [status?.relay_url, status?.relay_urls, status?.detected_relay_url]);

  const saveRelayUrls = async (urls: string[]) => {
    const normalized = normalizeRelayUrls(urls);
    if (normalized.length === 0) {
      setError("At least one relay is required.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await api.setRelay({
        relay_urls: normalized,
        relay_url: normalized[0] ?? "",
      });
      await refresh();
      setRelayUrls(normalized);
      setSavedAt(Date.now());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await refresh();
        navigate("/unlock", { replace: true });
        return;
      }
      setError(e instanceof ApiError ? e.message : "Could not save relays.");
    } finally {
      setSubmitting(false);
    }
  };

  const onAddRelay = async (e: React.FormEvent) => {
    e.preventDefault();
    setRelayInputError(null);
    const candidate = newRelayInput.trim();
    if (!isAllowedRelayUrl(candidate)) {
      setRelayInputError(RELAY_URL_POLICY);
      return;
    }
    if (relayUrls.includes(candidate)) {
      setRelayInputError("Relay already in list.");
      return;
    }
    await saveRelayUrls([...relayUrls, candidate]);
    setNewRelayInput("");
  };

  const onLock = async () => {
    await lock();
    navigate("/unlock", { replace: true });
  };

  const onWipe = async (e: React.FormEvent) => {
    e.preventDefault();
    setWipeError(null);
    if (wipeConfirm.trim() !== "DELETE") {
      setWipeError('Type DELETE in the confirmation field.');
      return;
    }
    setWipeBusy(true);
    try {
      await wipe({ passphrase: wipePassphrase, confirmation: wipeConfirm.trim() });
      setWipePassphrase("");
      setWipeConfirm("");
      navigate("/setup", { replace: true });
    } catch (err) {
      setWipeError(err instanceof ApiError ? err.message : "Could not remove the key.");
    } finally {
      setWipeBusy(false);
    }
  };

  const onUnauthorized = async () => {
    await refresh();
    navigate("/unlock", { replace: true });
  };

  const publishAndReload = async (action: () => Promise<void>) => {
    try {
      await action();
      await reload();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        await onUnauthorized();
        return;
      }
      throw e;
    }
  };

  return (
    <div className="p-4 sm:p-6 space-y-4">
      <RelayStatusCards />

      <section className="card p-6">
        <h2 className="text-onSurface text-lg font-semibold">Display</h2>
        <p className="text-onSurfaceVariant text-sm mt-1">
          Choose how Bitcoin amounts appear across the app. Sats are easier to read for small
          holdings; BTC works better for larger balances.
        </p>
        <p className="text-onSurfaceVariant text-sm mt-3">Bitcoin unit</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className={clsx("filter-chip", unit === "sats" && "filter-chip-selected")}
            onClick={() => setUnit("sats")}
          >
            Sats
          </button>
          <button
            type="button"
            className={clsx("filter-chip", unit === "btc" && "filter-chip-selected")}
            onClick={() => setUnit("btc")}
          >
            BTC
          </button>
        </div>
      </section>

      <section className="card p-6">
        <h2 className="text-onSurface text-lg font-semibold">Account</h2>
        <p className="text-onSurfaceVariant text-sm mt-1">
          Public key (npub) bound to this server.
        </p>
        <div className="mt-3 break-all rounded-card bg-bg border border-outline px-3 py-2 text-sm text-onSurface">
          {status?.npub ?? "—"}
        </div>
      </section>

      <NamedListSection
        title="Wallet config"
        noun="wallet"
        description="Archive wallets you no longer use. Archived wallets stay visible in existing UTXOs and history, but are hidden from new assignments."
        emptyLabel="No wallets yet."
        addLabel="Add wallet"
        nameLabel="Wallet name"
        namePlaceholder="e.g. Cold storage"
        items={wallets.map((wallet) => ({
          id: wallet.id,
          name: wallet.name,
          archived: Boolean(wallet.archived_at),
          deleteBlockedBy: walletReferenceReasons(
            wallet.id,
            utxos,
            transfers,
            spends,
          ),
        }))}
        onAdd={async (name) => {
          await publishAndReload(() => addWallet(wallets, name));
        }}
        onRename={async (id, name) => {
          await publishAndReload(() => renameWallet(wallets, id, name));
        }}
        onArchive={async (id) => {
          await publishAndReload(() => archiveWallet(wallets, id));
        }}
        onRestore={async (id) => {
          await publishAndReload(() => restoreWallet(wallets, id));
        }}
        onDelete={async (id) => {
          await publishAndReload(() =>
            deleteWallet(wallets, id, { utxos, transfers, spends }),
          );
        }}
      />

      <NamedListSection
        title="Funds"
        noun="fund"
        description="Funds let you group UTXOs (e.g. Emergency Fund, House Fund). Assign them on the UTXO tab. Empty funds can be deleted."
        emptyLabel="No funds yet."
        addLabel="Add fund"
        nameLabel="Fund name"
        namePlaceholder="e.g. Emergency Fund"
        items={funds.map((fund) => ({
          id: fund.id,
          name: fund.name,
          deleteBlockedBy: fundReferenceReasons(fund.id, utxos, savingsGoals),
        }))}
        onAdd={async (name) => {
          await publishAndReload(() => addFund(funds, name));
        }}
        onRename={async (id, name) => {
          await publishAndReload(() => renameFund(funds, id, name));
        }}
        onDelete={async (id) => {
          await publishAndReload(() =>
            deleteFund(funds, id, { utxos, savingsGoals }),
          );
        }}
      />

      <RelayBackupSection
        npub={status?.npub}
        onImported={reload}
        onUnauthorized={onUnauthorized}
      />

      <section className="card p-6">
        <h2 className="text-onSurface text-lg font-semibold">Relays</h2>
        <p className="text-onSurfaceVariant text-sm mt-1">{RELAY_URL_POLICY}</p>

        {relayUrls.length === 0 ? (
          <p className="text-onSurfaceVariant text-sm mt-4">No relays configured.</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {relayUrls.map((url, index) => (
              <li
                key={url}
                className="flex items-start justify-between gap-3 rounded-card border border-outline bg-bg px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  {index === 0 ? (
                    <span className="inline-block rounded-full bg-primary/15 px-2 py-0.5 text-xs font-medium text-primary">
                      Primary
                    </span>
                  ) : null}
                  <p className="mt-1 break-all text-sm text-onSurface">{url}</p>
                </div>
                <button
                  type="button"
                  className="btn-ghost shrink-0 text-sm text-error disabled:opacity-40"
                  disabled={relayUrls.length <= 1 || submitting}
                  onClick={() => void saveRelayUrls(relayUrls.filter((_, i) => i !== index))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        {relayUrls.length === 1 ? (
          <p className="text-onSurfaceVariant text-xs mt-2">
            Add another relay before removing the only one.
          </p>
        ) : null}

        <form className="mt-4 space-y-3" onSubmit={onAddRelay}>
          <div>
            <label className="label" htmlFor="new-relay">
              Add a relay
            </label>
            <input
              id="new-relay"
              className="input"
              type="url"
              placeholder="wss://relay.example.com"
              value={newRelayInput}
              onChange={(e) => {
                setNewRelayInput(e.target.value);
                setRelayInputError(null);
              }}
            />
            {relayInputError ? (
              <p className="text-sm text-error mt-1" role="alert">
                {relayInputError}
              </p>
            ) : null}
          </div>
          {error ? (
            <p className="text-sm text-error" role="alert">
              {error}
            </p>
          ) : null}
          {savedAt ? <p className="text-sm text-successDot">Saved.</p> : null}
          <button type="submit" className="btn-primary" disabled={submitting}>
            {submitting ? "Saving…" : "Add relay"}
          </button>
        </form>
      </section>

      <section className="card p-6">
        <h2 className="text-onSurface text-lg font-semibold">Session</h2>
        <p className="text-onSurfaceVariant text-sm mt-1">
          Lock now clears the decrypted key from server memory. You can unlock again with your
          passphrase. Your encrypted key stays on this server until you log out below.
        </p>
        <div className="mt-4">
          <button type="button" className="btn-ghost" onClick={onLock}>
            Lock now
          </button>
        </div>
      </section>

      <section className="card p-6 border-error/30">
        <h2 className="text-onSurface text-lg font-semibold">Log out</h2>
        <p className="text-onSurfaceVariant text-sm mt-1">
          Removes the encrypted nsec from this server entirely. Your Nostr data remains on your
          relay; only the copy stored here is deleted. You will need to set up again with your nsec
          and a new passphrase.
        </p>
        <form className="mt-4 space-y-3" onSubmit={onWipe}>
          <label className="block text-sm text-onSurfaceVariant">
            Passphrase
            <input
              className="input mt-1"
              type="password"
              autoComplete="current-password"
              value={wipePassphrase}
              onChange={(e) => {
                setWipePassphrase(e.target.value);
                setWipeError(null);
              }}
            />
          </label>
          <label className="block text-sm text-onSurfaceVariant">
            Type DELETE to confirm
            <input
              className="input mt-1 font-mono"
              value={wipeConfirm}
              onChange={(e) => {
                setWipeConfirm(e.target.value);
                setWipeError(null);
              }}
              placeholder="DELETE"
            />
          </label>
          {wipeError ? (
            <p className="text-sm text-error" role="alert">
              {wipeError}
            </p>
          ) : null}
          <button
            type="submit"
            className="btn-primary bg-error hover:bg-error/90"
            disabled={wipeBusy}
          >
            {wipeBusy ? "Removing…" : "Log out and remove key"}
          </button>
        </form>
      </section>
    </div>
  );
}

type NamedItem = {
  id: string;
  name: string;
  archived?: boolean;
  deleteBlockedBy?: string[];
};

function NamedListSection({
  title,
  noun = "item",
  description,
  emptyLabel,
  addLabel,
  nameLabel,
  namePlaceholder,
  items,
  onAdd,
  onRename,
  onArchive,
  onRestore,
  onDelete,
}: {
  title: string;
  noun?: string;
  description: string;
  emptyLabel: string;
  addLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  items: NamedItem[];
  onAdd: (name: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onArchive?: (id: string) => Promise<void>;
  onRestore?: (id: string) => Promise<void>;
  onDelete?: (id: string) => Promise<void>;
}) {
  const [newName, setNewName] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [addBusy, setAddBusy] = useState(false);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const flashSaved = (message: string) => {
    setSavedMessage(message);
    window.setTimeout(() => setSavedMessage(null), 2500);
  };

  const onSubmitAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    const name = newName.trim();
    if (!name) {
      setAddError(`Enter a ${nameLabel.toLowerCase()}`);
      return;
    }
    setAddBusy(true);
    try {
      await onAdd(name);
      setNewName("");
      flashSaved("Saved to relay.");
    } catch (err) {
      setAddError(
        err instanceof ApiError ? err.message : "Could not save to relay.",
      );
    } finally {
      setAddBusy(false);
    }
  };

  const startEdit = (item: NamedItem) => {
    setEditingId(item.id);
    setEditName(item.name);
    setEditError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName("");
    setEditError(null);
  };

  const onSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    setEditError(null);
    const name = editName.trim();
    if (!name) {
      setEditError(`Enter a ${nameLabel.toLowerCase()}`);
      return;
    }
    setEditBusy(true);
    try {
      await onRename(editingId, name);
      cancelEdit();
      flashSaved("Updated on relay.");
    } catch (err) {
      setEditError(
        err instanceof ApiError ? err.message : "Could not update on relay.",
      );
    } finally {
      setEditBusy(false);
    }
  };

  const runItemAction = async (
    item: NamedItem,
    action: (id: string) => Promise<void>,
    success: string,
  ) => {
    setActionError(null);
    setActionBusyId(item.id);
    try {
      await action(item.id);
      flashSaved(success);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : `Could not update ${noun}.`,
      );
    } finally {
      setActionBusyId(null);
    }
  };

  return (
    <section className="card p-6">
      <h2 className="text-onSurface text-lg font-semibold">{title}</h2>
      <p className="text-onSurfaceVariant text-sm mt-1">{description}</p>

      <div className="mt-4 space-y-2">
        {items.length === 0 ? (
          <p className="text-sm text-onSurfaceVariant">{emptyLabel}</p>
        ) : (
          items.map((item) =>
            editingId === item.id ? (
              <form
                key={item.id}
                className="flex flex-col gap-2 sm:flex-row sm:items-start"
                onSubmit={onSubmitEdit}
              >
                <input
                  className="input flex-1"
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value);
                    setEditError(null);
                  }}
                  aria-label={`Rename ${item.name}`}
                  autoFocus
                />
                <div className="flex gap-2 shrink-0">
                  <button
                    type="submit"
                    className="btn-primary text-sm"
                    disabled={editBusy}
                  >
                    {editBusy ? "Saving…" : "Save"}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost text-sm"
                    onClick={cancelEdit}
                    disabled={editBusy}
                  >
                    Cancel
                  </button>
                </div>
                {editError ? (
                  <p className="text-sm text-error sm:basis-full" role="alert">
                    {editError}
                  </p>
                ) : null}
              </form>
            ) : (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 rounded-card border border-outline bg-bg px-3 py-2"
              >
                <div>
                  <span className="text-sm text-onSurface">{item.name}</span>
                  {item.archived ? (
                    <span className="ml-2 rounded-full bg-outline/30 px-2 py-0.5 text-xs text-onSurfaceVariant">
                      Archived
                    </span>
                  ) : null}
                  {item.deleteBlockedBy?.length ? (
                    <p className="mt-1 text-xs text-onSurfaceVariant">
                      Referenced by {item.deleteBlockedBy.join(", ")}
                      {onArchive
                        ? "; archive only."
                        : ". Move or unassign those first to delete."}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    className="btn-ghost text-sm shrink-0"
                    onClick={() => startEdit(item)}
                    disabled={actionBusyId === item.id}
                  >
                    Edit
                  </button>
                  {item.archived && onRestore ? (
                    <button
                      type="button"
                      className="btn-ghost text-sm shrink-0"
                      onClick={() =>
                        void runItemAction(
                          item,
                          onRestore,
                          `${noun.charAt(0).toUpperCase()}${noun.slice(1)} restored.`,
                        )
                      }
                      disabled={actionBusyId === item.id}
                    >
                      Restore
                    </button>
                  ) : !item.archived && onArchive ? (
                    <button
                      type="button"
                      className="btn-ghost text-sm shrink-0"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Archive this ${noun}? It will be hidden from new assignments, while existing UTXOs and history keep their ${noun} name.`,
                          )
                        ) {
                          void runItemAction(
                            item,
                            onArchive,
                            `${noun.charAt(0).toUpperCase()}${noun.slice(1)} archived.`,
                          );
                        }
                      }}
                      disabled={actionBusyId === item.id}
                    >
                      Archive
                    </button>
                  ) : null}
                  {onDelete && !item.deleteBlockedBy?.length ? (
                    <button
                      type="button"
                      className="btn-ghost text-sm shrink-0 text-error"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Permanently delete this unused ${noun}? This cannot be undone.`,
                          )
                        ) {
                          void runItemAction(
                            item,
                            onDelete,
                            `${noun.charAt(0).toUpperCase()}${noun.slice(1)} deleted.`,
                          );
                        }
                      }}
                      disabled={actionBusyId === item.id}
                    >
                      Delete permanently
                    </button>
                  ) : null}
                </div>
              </div>
            ),
          )
        )}
      </div>
      {actionError ? (
        <p className="mt-2 text-sm text-error" role="alert">{actionError}</p>
      ) : null}

      <form className="mt-4 space-y-3" onSubmit={onSubmitAdd}>
        <label className="block text-sm text-onSurfaceVariant">{nameLabel}</label>
        <input
          className="input"
          value={newName}
          placeholder={namePlaceholder}
          onChange={(e) => {
            setNewName(e.target.value);
            setAddError(null);
          }}
        />
        {addError ? (
          <p className="text-sm text-error" role="alert">
            {addError}
          </p>
        ) : null}
        {savedMessage ? (
          <p className="text-sm text-successDot">{savedMessage}</p>
        ) : null}
        <button type="submit" className="btn-primary" disabled={addBusy}>
          {addBusy ? "Saving…" : addLabel}
        </button>
      </form>
    </section>
  );
}
