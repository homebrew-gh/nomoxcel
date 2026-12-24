/** Who is signed in, their household and its people. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError } from "../lib/apiError";
import { setSignedOutHandler } from "../lib/server/http";
import * as session from "../lib/server/session";
import type { Household, Member, Profile } from "../lib/server/session";

type State =
  | { status: "loading" | "signed-out" }
  | { status: "unreachable"; message: string }
  | { status: "signed-in"; profile: Profile; households: Household[]; household: Household | null; members: Member[] };

type Value = { state: State; refresh: () => Promise<void>; signOut: () => Promise<void>; choose: (slug: string) => void };

const Ctx = createContext<Value | null>(null);
const LAST = "nomoxcel.household";

async function read(): Promise<State> {
  try {
    const profile = await session.profile();
    const households = await session.households();
    const last = localStorage.getItem(LAST);
    const household = households.find((h) => h.slug === last) ?? households[0] ?? null;
    session.openHousehold(household?.slug ?? null);
    return { status: "signed-in", profile, households, household, members: household ? await session.members() : [] };
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      session.openHousehold(null);
      return { status: "signed-out" };
    }
    return { status: "unreachable", message: e instanceof Error ? e.message : String(e) };
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: "loading" });
  const refresh = useCallback(async () => setState(await read()), []);

  useEffect(() => {
    void refresh();
    setSignedOutHandler(() => setState((s) => (s.status === "signed-in" ? { status: "signed-out" } : s)));
    return () => setSignedOutHandler(null);
  }, [refresh]);

  const signOut = useCallback(async () => {
    await session.signOut();
    // Nothing of this person's stays in the tab for the next one.
    sessionStorage.clear();
    session.openHousehold(null);
    setState({ status: "signed-out" });
  }, []);

  const choose = useCallback((slug: string) => {
    localStorage.setItem(LAST, slug);
    location.reload();
  }, []);

  const value = useMemo(() => ({ state, refresh, signOut, choose }), [state, refresh, signOut, choose]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Value {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession must be used inside <SessionProvider>");
  return v;
}

/** For screens that only show once someone is signed in to a household. */
export function useHousehold() {
  const { state } = useSession();
  if (state.status !== "signed-in" || !state.household) throw new Error("no household is open");
  return { me: state.profile, household: state.household, members: state.members };
}
