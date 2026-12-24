/** Said once in each browser: why the total here can be higher than the old app's. */
import { useState } from "react";
import { useBtcUnit } from "../lib/btcUnit";

const SEEN = "nmx.heldSatsNoteSeen";

export function HeldSatsNote({ feesSats }: { feesSats: number }) {
  const { formatAmount } = useBtcUnit();
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem(SEEN) !== null;
    } catch {
      return false;
    }
  });
  // Without fees both apps show the same total, so there is nothing to explain.
  if (seen || feesSats <= 0) return null;
  return (
    <div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-primary/30 bg-primary/5 px-4 py-3 text-sm text-onSurface">
      <p className="min-w-0 flex-1 basis-64">
        This total now counts every sat in your coins. The old app took away the network fees you paid to get them, {formatAmount(feesSats)} in all, though those sats had already left. Nothing was added: the fees have their own figure below.
      </p>
      <button
        type="button"
        className="btn-ghost text-sm"
        onClick={() => {
          setSeen(true);
          try {
            localStorage.setItem(SEEN, "1");
          } catch {
            // Then it is shown again next time.
          }
        }}
      >
        Got it
      </button>
    </div>
  );
}
