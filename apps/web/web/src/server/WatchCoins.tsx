/**
 * Watching the addresses coins sit in, on the person's own Mempool (SCHEMA §6.2). It says what it
 * found; recording a sale or a move stays theirs to do, filled in with what is known.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { OverlayPanel } from "../components/OverlayPanel";
import { RecordSpendPanel } from "../components/RecordSpendPanel";
import type { Utxo } from "../lib/appData";
import { useBtcUnit } from "../lib/btcUnit";
import { formatCalendarDate, formatUtxoPrimaryLabel } from "../lib/format";
import { useHouseholdData } from "../lib/householdData";
import type { FoundMove } from "../lib/server/catchup";
import { missWords, type MempoolInfo } from "../lib/server/lookups";
import { markWords, movesOf, troubleWords, type Mark, type Payment, type Watch } from "../lib/server/watch";
import { Move, TxLine } from "./CatchUp";
import { useServerData } from "./ServerData";
import { useWatch } from "./WatchContext";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const coins = (n: number) => `${n} coin${n === 1 ? "" : "s"}`;

export function WatchCoins() {
  const { utxos } = useHouseholdData();
  const { watching, lookups } = useServerData();
  const { watch, error: loadError, refresh } = useWatch();
  const [mempool, setMempool] = useState<MempoolInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    lookups.mempool().then(setMempool, () => {});
  }, [lookups]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await refresh();
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(false);
    }
  };
  const byId = new Map(utxos.map((u) => [u.id, u]));
  const trouble = error ?? loadError;

  return (
    <section className="card space-y-4 p-5">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">Watch your coins</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">
          Every ten minutes your own Mempool is asked about the addresses saved with your coins. You see here when one was spent or an address was paid. Nothing is recorded or changed until you do it.
        </p>
      </div>
      {watch && !watch.on ? (
        mempool && !mempool.lookups ? (
          <p className="text-sm text-onSurfaceVariant">{troubleWords("no_mempool")}</p>
        ) : (
          <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => void act(() => watching.turn(true))}>
            Turn on watching
          </button>
        )
      ) : null}
      {watch?.on ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-onSurface" role="status">
              {watch.checking ? "Checking now…" : watch.checked_utc ? `Last checked ${new Date(watch.checked_utc).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.` : "Not checked yet."}
            </p>
            <button type="button" className="btn-ghost py-1 text-sm" disabled={busy || watch.checking} onClick={() => void act(watching.checkNow)}>
              Check now
            </button>
            <button
              type="button"
              className="btn-ghost py-1 text-sm"
              disabled={busy}
              onClick={() => window.confirm("Stop watching? What was found here is forgotten. Your records stay as they are.") && void act(() => watching.turn(false))}
            >
              Turn off
            </button>
          </div>
          {watch.trouble ? <p className="text-sm text-warnDot">{troubleWords(watch.trouble)}</p> : null}
          <Findings watch={watch} byId={byId} mempool={mempool} busy={busy} takeOff={(p) => act(() => watching.takeOff(p))} />
          {!watch.reviewed && watch.checked_utc ? (
            <div className="space-y-3 rounded-card border border-outline bg-bg p-4">
              <p className="text-sm text-onSurface">This is the first check, so it shows everything up to now. Once you have gone through it, notices start for what happens after.</p>
              <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => void act(watching.reviewed)}>
                I have gone through it
              </button>
            </div>
          ) : null}
          <p className="text-sm text-onSurfaceVariant">
            Notices on your phone are set up in{" "}
            <Link className="underline" to="/app/settings#notices">
              Settings
            </Link>
            .
          </p>
        </>
      ) : null}
      {trouble ? (
        <p className="text-sm text-error" role="alert">
          {trouble}
        </p>
      ) : null}
    </section>
  );
}

function Findings({ watch, byId, mempool, busy, takeOff }: { watch: Watch; byId: Map<string, Utxo>; mempool: MempoolInfo | null; busy: boolean; takeOff: (p: Payment) => Promise<void> }) {
  const { formatAmount } = useBtcUnit();
  const mine = watch.coins.filter((m) => byId.has(m.utxo_id));
  const moves = movesOf(mine);
  const odd = mine.filter((m) => m.state !== "ok" && m.state !== "moved");
  const good = mine.filter((m) => m.state === "ok").length;
  const names = (ids: string[]) => (
    <ul className="mt-2 list-disc space-y-1 pl-5">
      {ids.flatMap((id) => byId.get(id) ?? []).map((c) => (
        <li key={c.id}>
          {formatUtxoPrimaryLabel(c)}, {formatAmount(c.amount_sats)}
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {good > 0 ? <p className="text-sm text-onSurface">{coins(good)} {good === 1 ? "is" : "are"} on the blockchain just as recorded here.</p> : null}
      {moves.length > 0 ? (
        <div className="space-y-3">
          <h3 className="font-medium text-onSurface">Moved on chain</h3>
          {moves.map((m) => (
            <MovedCoins key={m.txid} txid={m.txid} confirmed={m.confirmed} coins={m.marks.flatMap((x) => byId.get(x.utxo_id) ?? [])} mempool={mempool} />
          ))}
        </div>
      ) : null}
      {watch.payments.length > 0 ? (
        <div className="space-y-3">
          <h3 className="font-medium text-onSurface">New payments to your addresses</h3>
          <p className="text-sm text-onSurfaceVariant">No coin is recorded for these. Assign a purchase under Coins to record one, with this address and transaction id.</p>
          <ul className="space-y-3">
            {watch.payments.map((p) => (
              <li key={`${p.txid}:${p.vout}`} className="space-y-2 rounded-card border border-outline bg-bg p-4">
                <p className="text-sm text-onSurface">
                  {formatAmount(p.amount_sats)}, {p.date ? formatCalendarDate(p.date) : "not in a block yet"}
                </p>
                <p className="break-all font-mono text-xs text-onSurfaceVariant">{p.address}</p>
                <TxLine txid={p.txid} mempool={mempool} />
                <p className="text-xs text-onSurfaceVariant">Output number {p.vout}</p>
                <button type="button" className="btn-ghost py-1 text-xs" disabled={busy} onClick={() => void takeOff(p)}>
                  Take off this list
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {odd.length > 0 ? (
        <div className="space-y-3">
          <h3 className="font-medium text-onSurface">Doesn&apos;t match</h3>
          <ul className="space-y-3">
            {odd.map((m) => (
              <OddCoin key={m.utxo_id} mark={m} coin={byId.get(m.utxo_id)!} />
            ))}
          </ul>
        </div>
      ) : null}
      {watch.unwatched.length > 0 ? (
        <details className="text-sm text-onSurfaceVariant">
          <summary className="cursor-pointer">{coins(watch.unwatched.length)} can&apos;t be watched, because no bitcoin address is saved</summary>
          {names(watch.unwatched)}
          <p className="mt-2">Add the address with Edit under Coins.</p>
        </details>
      ) : null}
      {watch.checked_utc && watch.unchecked.length > 0 ? (
        <details className="text-sm text-onSurfaceVariant">
          <summary className="cursor-pointer">{coins(watch.unchecked.length)} not checked yet</summary>
          {names(watch.unchecked)}
          <p className="mt-2">If one stays here, your Mempool can&apos;t answer for its address. Check that the address is right.</p>
        </details>
      ) : null}
    </>
  );
}

const HINT: Partial<Record<Mark["state"], string>> = {
  differs: "If the amount here is a little off, correct it before the coin is sold or moved.",
  not_found: "Check the address and the transaction id saved with it.",
  ambiguous: "Its address was paid more than once. Add the coin's transaction id under Tools, so that it is clear which payment it is.",
};

function OddCoin({ mark, coin }: { mark: Mark; coin: Utxo }) {
  const { formatAmount } = useBtcUnit();
  const { syncing } = useHouseholdData();
  const { correctAmount } = useServerData();
  const [error, setError] = useState<string | null>(null);
  const real = mark.state === "differs" ? mark.seen_sats : null;
  return (
    <li className="space-y-1 rounded-card border border-outline bg-bg p-4 text-sm">
      <p className="break-words text-onSurface">
        {formatUtxoPrimaryLabel(coin)}, recorded as {formatAmount(coin.amount_sats)}
      </p>
      <p className="text-warnDot">{markWords(mark, formatAmount)}</p>
      <p className="text-onSurfaceVariant">{HINT[mark.state]}</p>
      {real ? (
        <button type="button" className="btn-ghost py-1 text-xs" disabled={syncing} onClick={() => void correctAmount(coin.id, real).catch((e) => setError(said(e)))}>
          Correct it to {formatAmount(real)}
        </button>
      ) : null}
      {error ? (
        <p className="text-error" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/** Coins that one transaction took, and the two ways to record it. */
function MovedCoins({ txid, confirmed, coins: list, mempool }: { txid: string; confirmed: boolean; coins: Utxo[]; mempool: MempoolInfo | null }) {
  const { utxos, purchases, purchaseGroups, recordSpend, syncing } = useHouseholdData();
  const { watching } = useServerData();
  const { formatAmount } = useBtcUnit();
  const [move, setMove] = useState<FoundMove | null>(null);
  const [open, setOpen] = useState<"sale" | "move" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async (what: "sale" | "move") => {
    setBusy(true);
    setError(null);
    try {
      const found = await watching.move(txid);
      if (found.status !== "ok" || !found.move) throw new Error(found.status === "ok" ? "This is already recorded, or nothing recorded here fits it." : missWords(found.status));
      setMove(found.move);
      setOpen(what);
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 rounded-card border border-outline bg-bg p-4">
      <ul className="space-y-1 text-sm text-onSurface">
        {list.map((c) => (
          <li key={c.id} className="break-words">
            {formatUtxoPrimaryLabel(c)}, {formatAmount(c.amount_sats)}
          </li>
        ))}
      </ul>
      <TxLine txid={txid} mempool={mempool} />
      {confirmed ? (
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => void start("move")}>
            I moved it
          </button>
          <button type="button" className="btn-ghost text-sm" disabled={busy} onClick={() => void start("sale")}>
            I sold or spent it
          </button>
        </div>
      ) : (
        <p className="text-sm text-onSurfaceVariant">It isn&apos;t in a block yet. You can record it once it is.</p>
      )}
      <p className="text-xs text-onSurfaceVariant">If you did neither, someone else may have your keys. Check the wallet itself first.</p>
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      {open === "move" && move ? (
        <ul>
          <Move move={move} mempool={mempool} busy={false} onRecorded={async () => {}} />
        </ul>
      ) : null}
      {open === "sale" && move ? (
        <OverlayPanel title="Record spend" onClose={() => !syncing && setOpen(null)}>
          <RecordSpendPanel
            utxos={utxos}
            purchases={purchases}
            purchaseGroups={purchaseGroups}
            busy={syncing}
            initial={{ utxoIds: list.map((c) => c.id), date: move.date }}
            onClose={() => setOpen(null)}
            onSubmit={recordSpend}
          />
        </OverlayPanel>
      ) : null}
    </div>
  );
}
