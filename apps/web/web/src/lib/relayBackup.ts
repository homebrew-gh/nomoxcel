import { api, ApiError, type AppDataRecord } from "./api";
import { downloadTextFile } from "./taxFilingExport";

export const RELAY_BACKUP_FORMAT = "nomoxcel-utxo-relay-backup" as const;
export const RELAY_BACKUP_VERSION = 1 as const;

const APP_DATA_D_TAG_PREFIX = "io.nomoxcel.utxo.";

export type RelayBackupEvent = {
  d_tag: string;
  plaintext: string;
};

export type RelayBackup = {
  format: typeof RELAY_BACKUP_FORMAT;
  version: typeof RELAY_BACKUP_VERSION;
  exported_at: string;
  npub: string | null;
  events: RelayBackupEvent[];
};

export type RelayBackupExportResult = {
  backup: RelayBackup;
  skippedUndecryptable: number;
  skippedMissingTag: number;
};

export type ParsedRelayBackup = {
  backup: RelayBackup;
  npubMismatch: boolean;
};

export type RelayBackupImportProgress = {
  done: number;
  total: number;
  currentDTag: string;
};

export type RelayBackupImportResult = {
  published: number;
  failed: { d_tag: string; error: string }[];
};

export function buildRelayBackup(
  records: AppDataRecord[],
  npub: string | null | undefined,
): RelayBackupExportResult {
  let skippedUndecryptable = 0;
  let skippedMissingTag = 0;
  const events: RelayBackupEvent[] = [];

  for (const record of records) {
    const dTag = record.d_tag?.trim();
    if (!dTag) {
      skippedMissingTag += 1;
      continue;
    }
    if (!record.plaintext) {
      skippedUndecryptable += 1;
      continue;
    }
    if (!dTag.startsWith(APP_DATA_D_TAG_PREFIX)) {
      continue;
    }
    events.push({
      d_tag: dTag,
      plaintext: record.plaintext,
    });
  }

  events.sort((a, b) => a.d_tag.localeCompare(b.d_tag));

  return {
    backup: {
      format: RELAY_BACKUP_FORMAT,
      version: RELAY_BACKUP_VERSION,
      exported_at: new Date().toISOString(),
      npub: npub ?? null,
      events,
    },
    skippedUndecryptable,
    skippedMissingTag,
  };
}

export function downloadRelayBackup(backup: RelayBackup): void {
  const date = backup.exported_at.slice(0, 10);
  downloadTextFile(
    `nomoxcel-utxo-relay-backup-${date}.json`,
    JSON.stringify(backup, null, 2),
    "application/json;charset=utf-8",
  );
}

export async function exportRelayBackupToFile(
  npub: string | null | undefined,
): Promise<RelayBackupExportResult> {
  const records = await api.listAppData();
  const result = buildRelayBackup(records, npub);
  if (result.backup.events.length === 0) {
    throw new Error("No decryptable relay events found to export.");
  }
  downloadRelayBackup(result.backup);
  return result;
}

export function parseRelayBackupFile(
  text: string,
  currentNpub?: string | null,
): { ok: true; parsed: ParsedRelayBackup } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "File is not valid JSON." };
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Backup file has an unexpected shape." };
  }

  const obj = raw as Record<string, unknown>;
  if (obj.format !== RELAY_BACKUP_FORMAT) {
    return { ok: false, error: "This file is not a Nomoxcel UTXO relay backup." };
  }
  if (obj.version !== RELAY_BACKUP_VERSION) {
    return {
      ok: false,
      error: `Unsupported backup version (${String(obj.version)}).`,
    };
  }
  if (!Array.isArray(obj.events) || obj.events.length === 0) {
    return { ok: false, error: "Backup contains no events to import." };
  }

  const events: RelayBackupEvent[] = [];
  for (const item of obj.events) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "Backup contains an invalid event entry." };
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.d_tag !== "string" || !entry.d_tag.trim()) {
      return { ok: false, error: "Backup contains an event with a missing d-tag." };
    }
    if (typeof entry.plaintext !== "string") {
      return {
        ok: false,
        error: `Backup event "${entry.d_tag}" is missing plaintext.`,
      };
    }
    const dTag = entry.d_tag.trim();
    if (!dTag.startsWith(APP_DATA_D_TAG_PREFIX)) {
      return {
        ok: false,
        error: `Backup event "${dTag}" is not Nomoxcel app data.`,
      };
    }
    events.push({ d_tag: dTag, plaintext: entry.plaintext });
  }

  const backup: RelayBackup = {
    format: RELAY_BACKUP_FORMAT,
    version: RELAY_BACKUP_VERSION,
    exported_at:
      typeof obj.exported_at === "string" ? obj.exported_at : new Date(0).toISOString(),
    npub: typeof obj.npub === "string" ? obj.npub : null,
    events: dedupeEventsByDTag(events),
  };

  const npubMismatch =
    !!backup.npub && !!currentNpub && backup.npub !== currentNpub;

  return { ok: true, parsed: { backup, npubMismatch } };
}

export async function importRelayBackup(
  backup: RelayBackup,
  onProgress?: (progress: RelayBackupImportProgress) => void,
): Promise<RelayBackupImportResult> {
  const events = dedupeEventsByDTag(backup.events);
  const failed: { d_tag: string; error: string }[] = [];
  let published = 0;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    onProgress?.({
      done: index,
      total: events.length,
      currentDTag: event.d_tag,
    });
    try {
      await api.publishAppData({
        d_tag: event.d_tag,
        plaintext: event.plaintext,
      });
      published += 1;
    } catch (err) {
      failed.push({
        d_tag: event.d_tag,
        error:
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : "Publish failed.",
      });
    }
  }

  onProgress?.({
    done: events.length,
    total: events.length,
    currentDTag: "",
  });

  return { published, failed };
}

function dedupeEventsByDTag(events: RelayBackupEvent[]): RelayBackupEvent[] {
  const byTag = new Map<string, RelayBackupEvent>();
  for (const event of events) {
    byTag.set(event.d_tag, event);
  }
  return [...byTag.values()].sort((a, b) => a.d_tag.localeCompare(b.d_tag));
}
