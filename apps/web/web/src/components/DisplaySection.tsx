import clsx from "clsx";
import { useBtcUnit } from "../lib/btcUnit";

export function DisplaySection() {
  const { unit, setUnit } = useBtcUnit();
  return (
    <section className="card p-6">
      <h2 className="text-onSurface text-lg font-semibold">Display</h2>
      <p className="text-onSurfaceVariant text-sm mt-1">
        Choose how Bitcoin amounts appear across the app. Sats are easier to read for small
        holdings; BTC works better for larger balances.
      </p>
      <p className="text-onSurfaceVariant text-sm mt-3">Bitcoin unit</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={clsx("filter-chip", unit === "sats" && "filter-chip-selected")}
          onClick={() => setUnit("sats")}
        >
          Sats
        </button>
        <button
          type="button"
          className={clsx("filter-chip", unit === "btc" && "filter-chip-selected")}
          onClick={() => setUnit("btc")}
        >
          BTC
        </button>
      </div>
    </section>
  );
}
