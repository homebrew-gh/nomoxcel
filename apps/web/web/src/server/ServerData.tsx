/** The household's records for the screens, read from and changed on NoMoXcel's own server. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../lib/apiError";
import { HouseholdDataContext, type HouseholdDataValue } from "../lib/householdData";
import { makeChanges, type Changes } from "../lib/server/changes";
import { send } from "../lib/server/http";
import { makeCatchUp, type CatchUp } from "../lib/server/catchup";
import { makeLookups, type Lookups } from "../lib/server/lookups";
import { makeWatch, type Watching } from "../lib/server/watch";
import { loadRecords, type GoneCoin, type Loaded } from "../lib/server/records";

type ServerData = {
  /** Coins sold or moved on, whose transaction ids can still be added. */
  gone: GoneCoin[];
  linkUtxo: Changes["linkUtxo"];
  setAddress: Changes["setAddress"];
  /** Questions to the household's own Mempool. They change nothing. */
  lookups: Lookups;
  /** Moves found on that Mempool, and the wallets they are looked for in. */
  catchUp: CatchUp;
  /** Watching the addresses of the person's coins. */
  watching: Watching;
  saveSetup: Changes["saveSetup"];
  removeSetup: Changes["removeSetup"];
  approveMove: Changes["approveMove"];
  correctAmount: Changes["correctAmount"];
  splitCoin: Changes["splitCoin"];
  addNamed: Changes["addNamed"];
  renameNamed: Changes["renameNamed"];
  deleteNamed: Changes["deleteNamed"];
  archiveWallet: Changes["archiveWallet"];
};
const Ctx = createContext<ServerData | null>(null);

const NOTHING: Loaded = {
  rows: new Map(),
  gone: [],
  data: {
    purchases: [], purchasesUpdatedAt: null, utxos: [], utxosUpdatedAt: null, wallets: [], funds: [], purchaseGroups: [], spends: [], spendsUpdatedAt: null,
    transfers: [], transfersUpdatedAt: null, taxProfile: null, taxProfileUpdatedAt: null, savingsGoals: [], savingsGoalsUpdatedAt: null,
  },
};
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ServerDataProvider({ slug, children }: { slug: string; children: ReactNode }) {
  const [loaded, setLoaded] = useState(NOTHING);
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const latest = useRef(loaded);
  const asked = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++asked.current;
    setLoading(true);
    try {
      const next = await loadRecords(send, slug);
      // An older answer never replaces a newer one.
      if (mine !== asked.current) return;
      latest.current = next;
      setLoaded(next);
      setLoadedAt(new Date().toISOString());
      setError(null);
    } catch (e) {
      if (mine === asked.current) setError(`Your records couldn't be loaded. ${said(e)}`);
    } finally {
      if (mine === asked.current) setLoading(false);
    }
  }, [slug]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const changes = useMemo(() => {
    const raw = makeChanges(send, slug, () => latest.current);
    /** One change, then everything read again: what the screens show is always what the server has. */
    const saving = <A extends unknown[]>(run: (...a: A) => Promise<unknown>) => async (...a: A) => {
      setSyncing(true);
      setSyncError(null);
      try {
        await run(...a);
        await reload();
      } catch (e) {
        setSyncError(said(e));
        // It may have gone through, or someone else changed the record: show how things stand.
        if (!(e instanceof ApiError) || e.status !== 401) await reload();
        throw e;
      } finally {
        setSyncing(false);
      }
    };
    return Object.fromEntries(Object.entries(raw).map(([k, f]) => [k, saving(f as (...a: unknown[]) => Promise<unknown>)])) as unknown as Changes;
  }, [slug, reload]);

  const value = useMemo(
    () => ({ ...loaded.data, loading, error, loadedAt, syncing, syncError, reload, ...changes, clearSyncError: () => setSyncError(null) }) as HouseholdDataValue,
    [loaded, loading, error, loadedAt, syncing, syncError, reload, changes],
  );
  const lookups = useMemo(() => makeLookups(send, slug), [slug]);
  const catchUp = useMemo(() => makeCatchUp(send, slug), [slug]);
  const watching = useMemo(() => makeWatch(send, slug), [slug]);
  const own = useMemo(() => ({ gone: loaded.gone, lookups, catchUp, watching, ...changes }), [loaded, changes, lookups, catchUp, watching]);
  return (
    <HouseholdDataContext.Provider value={value}>
      <Ctx.Provider value={own}>{children}</Ctx.Provider>
    </HouseholdDataContext.Provider>
  );
}

export function useServerData(): ServerData {
  const v = useContext(Ctx);
  if (!v) throw new Error("useServerData must be used inside <ServerDataProvider>");
  return v;
}
