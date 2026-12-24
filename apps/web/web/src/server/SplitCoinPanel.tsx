/** One coin that is really several becomes those, each with its share of every purchase. */
import { useState } from "react";
import type { Utxo } from "../lib/appData";
import { useBtcUnit } from "../lib/btcUnit";
import { leavesALot, previewSplit, type PartInput } from "../lib/splitCoin";
import { ActionForm } from "./forms";
import { useServerData } from "./ServerData";

const EMPTY: PartInput = { sats: "", address: "" };

export function SplitCoinPanel({ coin, onClose }: { coin: Utxo; onClose: () => void }) {
  const { splitCoin } = useServerData();
  const { formatAmount } = useBtcUnit();
  const [parts, setParts] = useState<PartInput[]>([EMPTY, EMPTY, EMPTY]);
  const seen = previewSplit(coin, parts);
  const set = (n: number, change: Partial<PartInput>) => setParts((all) => all.map((p, i) => (i === n ? { ...p, ...change } : p)));
  return (
    <div className="space-y-4">
      <p className="text-sm text-onSurfaceVariant">
        Use this when one coin here is really several on the blockchain. Fill in the real ones. Each gets a share of every purchase behind this coin, with their own dates and prices, and they take
        this coin's place.
      </p>
      <p className="text-sm text-onSurface">
        This coin: {formatAmount(coin.amount_sats)}
        {coin.fees_sats ? `, and ${formatAmount(coin.fees_sats)} in network fees` : ""}
      </p>
      <ActionForm
        label="Split this coin"
        busyLabel="Splitting…"
        disabled={seen.problem !== null}
        run={async () => {
          await splitCoin(coin.id, seen.parts);
          onClose();
        }}
      >
        <ol className="space-y-3">
          {parts.map((p, n) => (
            <li key={n} className="flex flex-wrap gap-2">
              <input className="input min-w-0 flex-1 basis-32" aria-label={`Sats of coin ${n + 1}`} placeholder={`Coin ${n + 1}, in sats`} inputMode="numeric" value={p.sats} onChange={(e) => set(n, { sats: e.target.value })} autoComplete="off" />
              <input className="input min-w-0 flex-[2] basis-56 font-mono text-xs" aria-label={`Address of coin ${n + 1}`} placeholder="Address that held it" value={p.address} onChange={(e) => set(n, { address: e.target.value })} autoCapitalize="none" autoComplete="off" spellCheck={false} />
            </li>
          ))}
        </ol>
        {parts.length < 50 ? (
          <button type="button" className="btn-ghost text-sm" onClick={() => setParts((all) => [...all, EMPTY])}>
            Add another
          </button>
        ) : null}
        {seen.problem ? (
          <p className="text-sm text-onSurfaceVariant">{seen.problem}</p>
        ) : (
          <p className={`text-sm ${leavesALot(coin, seen.leftSats) ? "text-warnDot" : "text-onSurface"}`} role="status">
            {seen.leftSats === 0 ? "Nothing is left over." : `${formatAmount(seen.leftSats)} left over, recorded as network fees.`}
            {leavesALot(coin, seen.leftSats) ? " That is a lot for fees. Check that no coin is missing." : ""}
          </p>
        )}
      </ActionForm>
    </div>
  );
}
