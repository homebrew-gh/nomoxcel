import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { formatBtcAmount, type BtcUnit } from "./format";

const STORAGE_KEY = "nomoxcel.btcUnit";

function readStoredUnit(): BtcUnit {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "btc" || raw === "sats") return raw;
  } catch {
    // localStorage unavailable (private browsing, etc.)
  }
  return "sats";
}

type BtcUnitContextValue = {
  unit: BtcUnit;
  setUnit: (unit: BtcUnit) => void;
  formatAmount: (sats: number | null | undefined) => string;
};

const BtcUnitContext = createContext<BtcUnitContextValue | null>(null);

export function BtcUnitProvider({ children }: { children: ReactNode }) {
  const [unit, setUnitState] = useState<BtcUnit>(() => readStoredUnit());

  const setUnit = useCallback((next: BtcUnit) => {
    setUnitState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const formatAmount = useCallback(
    (sats: number | null | undefined) => formatBtcAmount(sats, unit),
    [unit],
  );

  const value = useMemo(
    () => ({ unit, setUnit, formatAmount }),
    [unit, setUnit, formatAmount],
  );

  return (
    <BtcUnitContext.Provider value={value}>{children}</BtcUnitContext.Provider>
  );
}

export function useBtcUnit(): BtcUnitContextValue {
  const ctx = useContext(BtcUnitContext);
  if (!ctx) {
    throw new Error("useBtcUnit must be used inside <BtcUnitProvider>");
  }
  return ctx;
}
