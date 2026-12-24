/** What watching found, for the coin list, the front page and its own section. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useHouseholdData } from "../lib/householdData";
import { news, type Mark, type Watch } from "../lib/server/watch";
import { useServerData } from "./ServerData";

type Value = { watch: Watch | null; marks: ReadonlyMap<string, Mark>; error: string | null; refresh: () => Promise<void> };
const Ctx = createContext<Value | null>(null);

export function WatchProvider({ children }: { children: ReactNode }) {
  const { watching } = useServerData();
  const { loadedAt } = useHouseholdData();
  const [watch, setWatch] = useState<Watch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setWatch(await watching.get());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [watching]);
  // Again after each change to the records: a coin that was recorded as moved has no mark any more.
  useEffect(() => {
    void refresh();
  }, [refresh, loadedAt]);
  const every = watch?.checking ? 3_000 : watch?.on ? 60_000 : null;
  useEffect(() => {
    if (every === null) return;
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), every);
    return () => clearInterval(t);
  }, [every, refresh]);
  const value = useMemo(() => ({ watch, error, refresh, marks: new Map((watch?.coins ?? []).map((m) => [m.utxo_id, m])) }), [watch, error, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWatch(): Value {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWatch must be used inside <WatchProvider>");
  return v;
}

/** Above the coin list, when watching found something to look at. */
export function WatchNews() {
  const said = news(useWatch().watch);
  if (!said) return null;
  return (
    <p className="rounded-card border border-warnDot/40 bg-warnDot/10 px-4 py-3 text-sm text-warnDot" role="status">
      {said}{" "}
      <Link className="underline" to="/app/utxos/activity">
        Have a look
      </Link>
    </p>
  );
}
