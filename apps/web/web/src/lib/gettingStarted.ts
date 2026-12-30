/** The Getting started card on Home: when it shows, and what ticks. Kept in the person's own preferences. */
export type GettingStarted = {
  /** Ticked by the person. The first purchase ticks itself. */
  phone: boolean;
  backup: boolean;
  closed: boolean;
};

export const FRESH: GettingStarted = { phone: false, backup: false, closed: false };

/** What the preferences hold, or null when the card was never started. */
export function readGettingStarted(kept: unknown): GettingStarted | null {
  if (!kept || typeof kept !== "object") return null;
  const k = kept as Record<string, unknown>;
  return { phone: k.phone === true, backup: k.backup === true, closed: k.closed === true };
}

type Records = { purchases: unknown[]; utxos: unknown[]; spends: unknown[]; transfers: unknown[] };

/** Nothing was ever bought, held, sold or moved here. */
export const nothingRecorded = (r: Records) => [r.purchases, r.utxos, r.spends, r.transfers].every((l) => l.length === 0);

/** Existing records only matter before the card is started: adding the first purchase must not take it away. */
export const startsNow = (kept: GettingStarted | null, records: Records) => kept === null && nothingRecorded(records);

export const allDone = (s: GettingStarted, records: Records) => records.purchases.length > 0 && s.phone && s.backup;

export const isShown = (s: GettingStarted | null, records: Records): s is GettingStarted => s !== null && !s.closed && !allDone(s, records);
