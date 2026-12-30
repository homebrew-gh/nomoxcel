/** The Getting started card's state, read from and kept on the server. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { FRESH, readGettingStarted, startsNow, type GettingStarted } from "../lib/gettingStarted";
import { useHouseholdData } from "../lib/householdData";
import { send } from "../lib/server/http";
import { makePreferences } from "../lib/server/preferences";
import { useHousehold } from "./SessionContext";

const KEY = "getting_started";

export function useGettingStarted() {
  const { household } = useHousehold();
  const records = useHouseholdData();
  const prefs = useMemo(() => makePreferences(send, household.slug), [household.slug]);
  /** Undefined until the server has answered. */
  const [kept, setKept] = useState<GettingStarted | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let here = true;
    // Without an answer the card stays away: it is a help, not something to warn about.
    prefs.get(KEY).then((v) => here && setKept(readGettingStarted(v)), () => {});
    return () => void (here = false);
  }, [prefs]);

  const save = useCallback(
    async (next: GettingStarted) => {
      setKept(next);
      setError(null);
      try {
        await prefs.set(KEY, next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [prefs],
  );

  const start = household.role !== "reader" && records.loadedAt !== null && kept !== undefined && startsNow(kept, records);
  useEffect(() => {
    if (start) void save(FRESH);
  }, [start, save]);

  return { state: start ? FRESH : (kept ?? null), ready: kept !== undefined, save, error };
}
