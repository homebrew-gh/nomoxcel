import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api } from "./api";

const POLL_MS = 30_000;

type BtcPriceContextValue = {
  usd: number | null;
  loading: boolean;
  refresh: () => Promise<void>;
};

const BtcPriceContext = createContext<BtcPriceContextValue | null>(null);

export function BtcPriceProvider({ children }: { children: ReactNode }) {
  const [usd, setUsd] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api.btcPrice();
      setUsd(next.usd);
    } catch {
      setUsd(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      void refresh();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [refresh]);

  const value = useMemo(
    () => ({ usd, loading, refresh }),
    [usd, loading, refresh],
  );

  return (
    <BtcPriceContext.Provider value={value}>{children}</BtcPriceContext.Provider>
  );
}

export function useBtcPrice(): BtcPriceContextValue {
  const ctx = useContext(BtcPriceContext);
  if (!ctx) {
    throw new Error("useBtcPrice must be used inside <BtcPriceProvider>");
  }
  return ctx;
}

/** Mark-to-market USD value for a satoshi balance at the current spot price. */
export function satsToUsd(sats: number, btcUsd: number | null | undefined): number | null {
  if (btcUsd == null || !Number.isFinite(btcUsd) || btcUsd <= 0) return null;
  return (sats / 100_000_000) * btcUsd;
}
