import { useState } from "react";
import { ApiError } from "../lib/api";
import {
  exportRelayBackupToFile,
  importRelayBackup,
  parseRelayBackupFile,
  type ParsedRelayBackup,
  type RelayBackupImportProgress,
} from "../lib/relayBackup";

export function RelayBackupSection({
  npub,
  onImported,
  onUnauthorized,
}: {
  npub: string | null | undefined;
  onImported: () => Promise<void>;
  onUnauthorized: () => Promise<void>;
}) {
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedBackup, setParsedBackup] = useState<ParsedRelayBackup | null>(null);
  const [importConfirm, setImportConfirm] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importProgress, setImportProgress] = useState<RelayBackupImportProgress | null>(
    null,
  );
  const [importMessage, setImportMessage] = useState<string | null>(null);

  const resetImportState = () => {
    setFileName(null);
    setParseError(null);
    setParsedBackup(null);
    setImportConfirm("");
    setImportError(null);
    setImportProgress(null);
    setImportMessage(null);
  };

  const onExport = async () => {
    setExportError(null);
    setExportMessage(null);
    setExportBusy(true);
    try {
      const result = await exportRelayBackupToFile(npub);
      const skippedParts: string[] = [];
      if (result.skippedUndecryptable > 0) {
        skippedParts.push(
          `${result.skippedUndecryptable} undecryptable event(s) omitted`,
        );
      }
      if (result.skippedMissingTag > 0) {
        skippedParts.push(`${result.skippedMissingTag} event(s) without d-tags omitted`);
      }
      const skippedNote =
        skippedParts.length > 0 ? ` (${skippedParts.join("; ")}).` : ".";
      setExportMessage(
        `Downloaded backup with ${result.backup.events.length} event(s)${skippedNote}`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await onUnauthorized();
        return;
      }
      setExportError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Could not export relay backup.",
      );
    } finally {
      setExportBusy(false);
    }
  };

  const onFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    resetImportState();
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }

    setFileName(file.name);
    try {
      const text = await file.text();
      const result = parseRelayBackupFile(text, npub);
      if (!result.ok) {
        setParseError(result.error);
        return;
      }
      setParsedBackup(result.parsed);
    } catch {
      setParseError("Could not read the selected file.");
    } finally {
      event.target.value = "";
    }
  };

  const onImport = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!parsedBackup) return;

    setImportError(null);
    setImportMessage(null);
    if (importConfirm.trim() !== "IMPORT") {
      setImportError('Type IMPORT in the confirmation field.');
      return;
    }

    setImportBusy(true);
    setImportProgress({ done: 0, total: parsedBackup.backup.events.length, currentDTag: "" });
    try {
      const result = await importRelayBackup(parsedBackup.backup, setImportProgress);
      await onImported();
      if (result.failed.length === 0) {
        setImportMessage(`Imported ${result.published} event(s) to your configured relay(s).`);
        setParsedBackup(null);
        setImportConfirm("");
        setFileName(null);
      } else {
        setImportError(
          `Published ${result.published} of ${parsedBackup.backup.events.length} event(s). ` +
            `${result.failed.length} failed; first error: ${result.failed[0]?.error ?? "unknown"}.`,
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await onUnauthorized();
        return;
      }
      setImportError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Could not import relay backup.",
      );
    } finally {
      setImportBusy(false);
      setImportProgress(null);
    }
  };

  return (
    <section className="card p-6">
      <h2 className="text-onSurface text-lg font-semibold">Relay backup</h2>
      <p className="text-onSurfaceVariant text-sm mt-1">
        Download a local JSON copy of your encrypted relay events, or restore from a backup when
        moving to a new relay. The file contains decrypted app data for your Nostr key — store it
        securely.
      </p>

      <div className="mt-4 space-y-3">
        <div>
          <button
            type="button"
            className="btn-primary"
            disabled={exportBusy}
            onClick={() => void onExport()}
          >
            {exportBusy ? "Exporting…" : "Download relay backup"}
          </button>
          {exportMessage ? (
            <p className="text-sm text-successDot mt-2">{exportMessage}</p>
          ) : null}
          {exportError ? (
            <p className="text-sm text-error mt-2" role="alert">
              {exportError}
            </p>
          ) : null}
        </div>

        <div className="border-t border-outline pt-4">
          <p className="text-onSurfaceVariant text-sm">
            To restore, connect your new relay in the Relays section above, then choose a backup
            file. Import publishes all events to your currently configured relay(s).
          </p>

          <div className="mt-3">
            <label className="label" htmlFor="relay-backup-file">
              Backup file
            </label>
            <input
              id="relay-backup-file"
              className="input mt-1"
              type="file"
              accept="application/json,.json"
              disabled={importBusy}
              onChange={onFileChange}
            />
            {fileName ? (
              <p className="text-sm text-onSurfaceVariant mt-1">Selected: {fileName}</p>
            ) : null}
          </div>

          {parseError ? (
            <p className="text-sm text-error mt-2" role="alert">
              {parseError}
            </p>
          ) : null}

          {parsedBackup ? (
            <form className="mt-4 space-y-3" onSubmit={onImport}>
              <div className="rounded-card border border-outline bg-bg px-3 py-2 text-sm text-onSurfaceVariant space-y-1">
                <p>
                  <span className="text-onSurface">Events:</span>{" "}
                  {parsedBackup.backup.events.length}
                </p>
                <p>
                  <span className="text-onSurface">Exported:</span>{" "}
                  {parsedBackup.backup.exported_at.slice(0, 19).replace("T", " ")} UTC
                </p>
                {parsedBackup.backup.npub ? (
                  <p className="break-all">
                    <span className="text-onSurface">Backup npub:</span>{" "}
                    {parsedBackup.backup.npub}
                  </p>
                ) : null}
              </div>

              {parsedBackup.npubMismatch ? (
                <p className="text-sm text-error" role="alert">
                  This backup was exported from a different Nostr key than the one on this server.
                  Import only if you intend to overwrite relay data for the current key.
                </p>
              ) : null}

              <label className="block text-sm text-onSurfaceVariant">
                Type IMPORT to confirm
                <input
                  className="input mt-1 font-mono"
                  value={importConfirm}
                  disabled={importBusy}
                  placeholder="IMPORT"
                  onChange={(e) => {
                    setImportConfirm(e.target.value);
                    setImportError(null);
                  }}
                />
              </label>

              {importProgress ? (
                <p className="text-sm text-onSurfaceVariant">
                  Publishing {importProgress.done + 1} of {importProgress.total}
                  {importProgress.currentDTag ? ` (${importProgress.currentDTag})` : ""}…
                </p>
              ) : null}

              {importError ? (
                <p className="text-sm text-error" role="alert">
                  {importError}
                </p>
              ) : null}

              {importMessage ? (
                <p className="text-sm text-successDot">{importMessage}</p>
              ) : null}

              <button type="submit" className="btn-primary" disabled={importBusy}>
                {importBusy ? "Importing…" : "Import to relay"}
              </button>
            </form>
          ) : null}
        </div>
      </div>
    </section>
  );
}
