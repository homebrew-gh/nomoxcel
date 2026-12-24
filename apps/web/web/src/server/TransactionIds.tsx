/**
 * Every coin without a transaction id, in one place: found on the household's own Mempool from the
 * address it was received at, or typed in. Nothing is saved until the person picks one (SCHEMA §6.1).
 */
import { useEffect, useRef, useState } from "react";
import type { Utxo } from "../lib/appData";
import { useBtcUnit } from "../lib/btcUnit";
import { formatCalendarDate } from "../lib/format";
import { afterLink, checkWords, matchWords, mempoolLink, missWords, stopsAll, summary, type MempoolInfo, type Suggestions, type TxMatch } from "../lib/server/lookups";
import { isPendingUtxo } from "../lib/transferMath";
import { useHouseholdData } from "../lib/householdData";
import { useServerData } from "./ServerData";

type Row = { coin: Utxo; status: "held" | "spent" | "moved" };
const STATUS = { held: "", spent: "Sold", moved: "Moved on" };
const FEW = 5;
const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const nameOf = (coin: Utxo) => coin.label?.trim() || coin.address || "Coin";

export function TransactionIds() {
  const { utxos, loading } = useHouseholdData();
  const { gone, lookups, linkUtxo } = useServerData();
  const [mempool, setMempool] = useState<MempoolInfo | null>(null);
  const [results, setResults] = useState<Record<string, Suggestions>>({});
  const [finding, setFinding] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef(false);
  useEffect(() => {
    let here = true;
    lookups.mempool().then((m) => here && setMempool(m), () => {});
    return () => {
      here = false;
      stop.current = true;
    };
  }, [lookups]);

  const every: Row[] = [
    ...utxos.map((coin) => ({ coin, status: "held" as const })),
    ...gone.map((coin) => ({ coin, status: coin.status })),
  ];
  const rows = every.filter((r) => isPendingUtxo(r.coin));
  const done = every.filter((r) => !isPendingUtxo(r.coin));
  if (every.length === 0) return null;
  const withAddress = rows.filter((r) => r.coin.address?.trim());

  /** Asks about each coin in turn, and stops when the trouble would be the same for the next. */
  const find = async (ids: string[]) => {
    stop.current = false;
    setError(null);
    try {
      for (const [i, id] of ids.entries()) {
        if (stop.current) break;
        setFinding(id);
        setProgress(ids.length > 1 ? `Looking up coin ${i + 1} of ${ids.length}…` : null);
        const found = await lookups.findTxid(id);
        if (ids.length > 1 && stopsAll(found.status)) {
          setError(missWords(found.status));
          break;
        }
        setResults((r) => ({ ...r, [id]: found }));
      }
    } catch (e) {
      setError(said(e));
    } finally {
      setFinding(null);
      setProgress(null);
    }
  };
  const save = async (id: string, txid: string, vout: number) => {
    await linkUtxo(id, txid, vout);
    const left = afterLink(results, id, { txid, vout });
    setResults(left.results);
    if (left.again.length > 0) await find(left.again);
  };

  return (
    <section className="card space-y-4 p-5" id="transaction-ids">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">Transaction ids</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">
          The transaction id and output number point to a coin on the blockchain, which is the proof an audit asks for. Your own Mempool can find them from the address each coin was
          received at, even after the coin moved on. Nothing is saved until you pick one.
        </p>
      </div>
      {mempool && !mempool.lookups ? <p className="text-sm text-onSurfaceVariant">{missWords("no_mempool")} You can still type the ids in.</p> : null}
      {rows.length === 0 ? (
        <p className="text-sm text-onSurfaceVariant">{loading ? "Loading…" : "Every coin has its transaction id."}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-warnDot">
              {rows.length} of {every.length} coin{every.length === 1 ? "" : "s"} {rows.length === 1 ? "has" : "have"} none yet.
            </p>
            {mempool?.lookups && withAddress.length > 0 ? (
              progress ? (
                <button type="button" className="btn-ghost text-sm" onClick={() => (stop.current = true)}>
                  Stop
                </button>
              ) : (
                <button type="button" className="btn-primary text-sm" disabled={finding !== null} onClick={() => void find(withAddress.map((r) => r.coin.id))}>
                  Find all
                </button>
              )
            ) : null}
            {progress ? (
              <p className="text-sm text-onSurfaceVariant" role="status">
                {progress}
              </p>
            ) : null}
          </div>
          {error ? (
            <p className="text-sm text-error" role="alert">
              {error}
            </p>
          ) : null}
          <ul className="space-y-3">
            {rows.map((r) => (
              <TransactionIdRow
                key={r.coin.id}
                {...r}
                mempool={mempool}
                found={results[r.coin.id]}
                finding={finding === r.coin.id}
                busy={finding !== null}
                onFind={() => find([r.coin.id])}
                onSave={(txid, vout) => save(r.coin.id, txid, vout)}
              />
            ))}
          </ul>
        </>
      )}
      {done.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm text-onSurfaceVariant">
            {done.length} coin{done.length === 1 ? "" : "s"} with a transaction id
          </summary>
          <ul className="mt-3 space-y-3">
            {done.map((r) => (
              <SavedRow key={r.coin.id} {...r} mempool={mempool} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function CoinLine({ coin, status }: Row) {
  const { formatAmount } = useBtcUnit();
  return (
    <p className="break-words text-sm text-onSurface">
      {nameOf(coin)}
      <span className="text-onSurfaceVariant">
        {" "}
        · {formatAmount(coin.amount_sats)}
        {coin.received_at ? ` · ${formatCalendarDate(coin.received_at)}` : ""}
        {STATUS[status] ? ` · ${STATUS[status]}` : ""}
      </span>
    </p>
  );
}

function OpenLink({ mempool, txid }: { mempool: MempoolInfo | null; txid: string }) {
  const url = mempool ? mempoolLink(mempool.web_urls, window.location.href, txid) : null;
  return url ? (
    <a className="text-sm text-primary underline" href={url} target="_blank" rel="noopener noreferrer">
      Open on your Mempool
    </a>
  ) : null;
}

type PendingProps = Row & {
  mempool: MempoolInfo | null;
  found?: Suggestions;
  finding: boolean;
  busy: boolean;
  onFind: () => Promise<void>;
  onSave: (txid: string, vout: number) => Promise<void>;
};

function TransactionIdRow({ coin, status, mempool, found, finding, busy, onFind, onSave }: PendingProps) {
  const { syncing } = useHouseholdData();
  const { setAddress } = useServerData();
  const { formatAmount } = useBtcUnit();
  const [address, setTyped] = useState("");
  const [txid, setTxid] = useState("");
  const [vout, setVout] = useState("");
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = nameOf(coin);
  const saved = coin.address?.trim();
  const tryIt = async (work: () => Promise<void>) => {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(said(e));
    }
  };
  const askAddress = !saved || found?.status === "not_an_address";
  const shown = found ? (all ? found.matches : found.matches.slice(0, FEW)) : [];

  return (
    <li className="space-y-3 rounded-card border border-outline bg-bg p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <CoinLine coin={coin} status={status} />
          {saved && saved !== name ? <p className="break-all font-mono text-xs text-onSurfaceVariant">{saved}</p> : null}
        </div>
        {saved && mempool?.lookups ? (
          <button type="button" className="btn-ghost text-sm" aria-label={`Find the transaction id of ${name}`} disabled={busy || syncing} onClick={() => void tryIt(onFind)}>
            {finding ? "Looking…" : found ? "Look again" : "Find"}
          </button>
        ) : null}
      </div>

      {askAddress ? (
        <form
          className="space-y-1"
          onSubmit={(e) => {
            e.preventDefault();
            void tryIt(async () => {
              await setAddress(coin.id, address);
              setTyped("");
              if (mempool?.lookups) await onFind();
            });
          }}
        >
          <div className="flex flex-wrap gap-2">
            <input className="input min-w-0 flex-1 basis-64 font-mono text-xs" aria-label={`Address ${name} was received at`} placeholder="Address it was received at" value={address} onChange={(e) => setTyped(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} />
            <button type="submit" className="btn-ghost text-sm" disabled={busy || syncing || !address.trim()}>
              {mempool?.lookups ? "Save and find" : "Save address"}
            </button>
          </div>
          <p className="text-xs text-onSurfaceVariant">The address this coin first arrived at, not one it moved to later.</p>
        </form>
      ) : null}

      {found ? (
        <div className="space-y-2" role="status">
          <p className="text-sm text-onSurface">{summary(found, coin.amount_sats)}</p>
          {shown.length > 0 ? (
            <ul className="space-y-2">
              {shown.map((m) => (
                <MatchRow key={`${m.txid}:${m.vout}`} m={m} words={matchWords(m, coin.amount_sats, found, formatAmount)} mempool={mempool} disabled={busy || syncing} onUse={() => void tryIt(() => onSave(m.txid, m.vout))} />
              ))}
            </ul>
          ) : null}
          {found.matches.length > shown.length ? (
            <button type="button" className="text-sm text-primary underline" onClick={() => setAll(true)}>
              Show all {found.matches.length}
            </button>
          ) : null}
        </div>
      ) : null}

      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const id = txid.trim().toLowerCase();
          if (!/^[0-9a-f]{64}$/.test(id)) return setError("A transaction id is 64 characters, using only 0-9 and a-f.");
          if (!/^\d{1,9}$/.test(vout.trim())) return setError("Fill in the output number. The first output is 0.");
          void tryIt(() => onSave(id, Number(vout.trim())));
        }}
      >
        <input className="input min-w-0 flex-1 basis-64 font-mono text-xs" aria-label={`Transaction id of ${name}`} placeholder="Or type the transaction id" value={txid} onChange={(e) => setTxid(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} />
        <input className="input w-24" aria-label={`Output number of ${name}`} placeholder="Output" inputMode="numeric" value={vout} onChange={(e) => setVout(e.target.value)} autoComplete="off" />
        <button type="submit" className="btn-ghost text-sm" disabled={busy || syncing || !txid.trim()}>
          Save
        </button>
      </form>
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function MatchRow({ m, words, mempool, disabled, onUse }: { m: TxMatch; words: string; mempool: MempoolInfo | null; disabled: boolean; onUse: () => void }) {
  const { formatAmount } = useBtcUnit();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-outline p-2">
      <div className="min-w-0 space-y-1">
        <p className="text-sm text-onSurface">
          {formatAmount(m.amount_sats)} · {m.date ? formatCalendarDate(m.date) : "not in a block yet"}
        </p>
        <p className={`text-sm ${m.exact ? "text-primary" : "text-onSurfaceVariant"}`}>{words}</p>
        <p className="break-all font-mono text-xs text-onSurfaceVariant">
          {m.txid} · output {m.vout}
        </p>
        <OpenLink mempool={mempool} txid={m.txid} />
      </div>
      {m.in_use ? null : (
        <button type="button" className={`${m.exact ? "btn-primary" : "btn-ghost"} text-sm`} disabled={disabled} onClick={onUse}>
          Use this one
        </button>
      )}
    </li>
  );
}

function SavedRow({ coin, status, mempool }: Row & { mempool: MempoolInfo | null }) {
  const { lookups, linkUtxo } = useServerData();
  const { syncing } = useHouseholdData();
  const { formatAmount } = useBtcUnit();
  const [checking, setChecking] = useState(false);
  const [answer, setAnswer] = useState<{ good: boolean; text: string } | null>(null);
  return (
    <li className="space-y-1 rounded-card border border-outline bg-bg p-3">
      <CoinLine coin={coin} status={status} />
      <p className="break-all font-mono text-xs text-onSurfaceVariant">
        {coin.txid} · output {coin.vout}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {mempool?.lookups ? (
          <button
            type="button"
            className="btn-ghost text-sm"
            aria-label={`Check the transaction id of ${nameOf(coin)}`}
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              try {
                setAnswer(checkWords(await lookups.checkTxid(coin.id), formatAmount));
              } catch (e) {
                setAnswer({ good: false, text: said(e) });
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? "Checking…" : "Check"}
          </button>
        ) : null}
        <OpenLink mempool={mempool} txid={coin.txid} />
        <button
          type="button"
          className="text-sm text-onSurfaceVariant underline"
          aria-label={`Remove the transaction id of ${nameOf(coin)}`}
          disabled={syncing}
          onClick={() => {
            if (!window.confirm("Take this transaction id off the coin? The coin itself stays, and you can find or type the right one after.")) return;
            linkUtxo(coin.id, null, null).catch((e: unknown) => setAnswer({ good: false, text: said(e) }));
          }}
        >
          Remove
        </button>
      </div>
      {answer ? (
        <p className={`text-sm ${answer.good ? "text-onSurface" : "text-warnDot"}`} role="status">
          {answer.text}
        </p>
      ) : null}
    </li>
  );
}
