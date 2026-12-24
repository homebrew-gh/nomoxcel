import { useState } from "react";
import { ApiError } from "../lib/apiError";

type NamedItem = {
  id: string;
  name: string;
  archived?: boolean;
  deleteBlockedBy?: string[];
};

export function NamedListSection({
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
      flashSaved("Saved to your server.");
    } catch (err) {
      setAddError(
        err instanceof ApiError ? err.message : "Could not save to your server.",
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
      flashSaved("Updated on your server.");
    } catch (err) {
      setEditError(
        err instanceof ApiError ? err.message : "Could not update on your server.",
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
