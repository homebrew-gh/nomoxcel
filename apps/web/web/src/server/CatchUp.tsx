/**
 * Catching up after moves: the person adds the wallets their bitcoin is in, the server follows the
 * chain back on their own Mempool to the coins recorded here, and they approve each move it found
 * (SCHEMA §6.3, §6.4). Nothing is recorded before that.
 */
import { useCallback, useEffect, useState } from "react";
import { SecretInput } from "../components/SecretInput";
import { useBtcUnit } from "../lib/btcUnit";
import { formatCalendarDate } from "../lib/format";
import { useHouseholdData } from "../lib/householdData";
import { approval, balances, lookWords, noChoices, settle, setupWords, type Choices, type FoundMove, type Look, type SettledInput, type SetupPreview, type WalletSetup } from "../lib/server/catchup";
import { mempoolLink, type MempoolInfo } from "../lib/server/lookups";
import { ActionForm, Field } from "./forms";
import { useServerData } from "./ServerData";
import { useHousehold } from "./SessionContext";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));
const coins = (n: number) => `${n} coin${n === 1 ? "" : "s"}`;

export function CatchUp() {
  const { utxos, wallets } = useHouseholdData();
  const { catchUp, lookups, removeSetup } = useServerData();
  const [setups, setSetups] = useState<WalletSetup[]>([]);
  const [mempool, setMempool] = useState<MempoolInfo | null>(null);
  const [adding, setAdding] = useState(false);
  const [look, setLook] = useState<Look | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => catchUp.setups().then(setSetups), [catchUp]);
  useEffect(() => {
    load().catch((e) => setError(said(e)));
    lookups.mempool().then(setMempool, () => {});
  }, [load, lookups]);

  const nameOf = (id: string) => wallets.find((w) => w.id === id)?.name ?? "A wallet";
  const find = async (again: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setLook(await catchUp.look(again));
    } catch (e) {
      setError(said(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card space-y-4 p-5" id="catch-up">
      <div>
        <h2 className="text-lg font-semibold text-onSurface">Catch up after moves</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">
          If your bitcoin moved to other wallets and that isn't recorded yet, add the wallet it is in now. Your own Mempool then follows it back to the coins recorded here, and you approve each
          move. A coin keeps its purchases, and each move is added to its history.
        </p>
      </div>

      {setups.length > 0 ? (
        <ul className="divide-y divide-outline rounded-card border border-outline text-sm">
          {setups.map((s) => (
            <li key={s.wallet_id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <span className="min-w-0">
                <span className="block break-words text-onSurface">{nameOf(s.wallet_id)}</span>
                <span className="block text-xs text-onSurfaceVariant">{s.readable ? s.kind : "Can't be opened any more. Remove it and add it again."}</span>
              </span>
              <button
                type="button"
                className="btn-ghost shrink-0 py-1 text-xs"
                aria-label={`Remove the setup of ${nameOf(s.wallet_id)}`}
                onClick={() => {
                  if (!window.confirm("Forget how this wallet's addresses are made? The wallet and its coins stay.")) return;
                  setLook(null);
                  removeSetup(s.wallet_id).then(load).catch((e) => setError(said(e)));
                }}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {adding ? (
        <AddSetup
          onClose={() => setAdding(false)}
          onSaved={async () => {
            setAdding(false);
            setLook(null);
            await load();
          }}
        />
      ) : (
        <div className="flex flex-wrap gap-3">
          <button type="button" className={`${setups.length ? "btn-ghost" : "btn-primary"} text-sm`} onClick={() => setAdding(true)}>
            {setups.length ? "Add another wallet" : "Add a wallet"}
          </button>
          {setups.length > 0 ? (
            <button type="button" className="btn-primary text-sm" disabled={busy} onClick={() => void find(true)}>
              {busy ? "Looking…" : look ? "Look again" : "Look for moves"}
            </button>
          ) : null}
        </div>
      )}
      {busy ? (
        <p className="text-sm text-onSurfaceVariant" role="status">
          Asking your Mempool. This can take up to a minute.
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}

      {look && look.status !== "ok" ? <p className="text-sm text-warnDot">{lookWords(look.status)}</p> : null}
      {look && look.status === "ok" ? (
        <>
          {!look.complete ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-warnDot">There was more to read than fits in one look, so this may not be everything yet.</p>
              <button type="button" className="btn-ghost text-sm" disabled={busy} onClick={() => void find(false)}>
                Go on looking
              </button>
            </div>
          ) : null}
          <Balances look={look} nameOf={nameOf} />
          <h3 className="font-medium text-onSurface">{look.moves.length === 0 ? "No moves left to record" : `${look.moves.length} move${look.moves.length === 1 ? "" : "s"} to record, oldest first`}</h3>
          <ol className="space-y-3">
            {look.moves.map((m) => (
              <Move key={m.txid} move={m} mempool={mempool} busy={busy} onRecorded={() => find(false)} />
            ))}
          </ol>
          {look.unexplained.length > 0 ? (
            <details>
              <summary className="cursor-pointer text-sm text-onSurfaceVariant">{coins(look.unexplained.length)} in these wallets that nothing recorded here explains</summary>
              <ul className="mt-3 space-y-2">
                {look.unexplained.map((u) => (
                  <li key={`${u.txid}:${u.vout}`} className="rounded-card border border-outline bg-bg p-3">
                    <Sats n={u.amount_sats} /> <span className="text-sm text-onSurfaceVariant">in {nameOf(u.wallet_id)}{u.date ? `, ${formatCalendarDate(u.date)}` : ""}</span>
                    <TxLine txid={u.txid} mempool={mempool} />
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      ) : null}
      {utxos.length === 0 && setups.length > 0 ? <p className="text-sm text-onSurfaceVariant">No coins are recorded yet, so there is nothing to follow a move back to.</p> : null}
    </section>
  );
}

function Sats({ n }: { n: number }) {
  const { formatAmount } = useBtcUnit();
  return <span className="text-sm text-onSurface">{formatAmount(n)}</span>;
}

export function TxLine({ txid, mempool }: { txid: string; mempool: MempoolInfo | null }) {
  const url = mempool ? mempoolLink(mempool.web_urls, window.location.href, txid) : null;
  return (
    <p className="break-all font-mono text-xs text-onSurfaceVariant">
      {txid}{" "}
      {url ? (
        <a className="font-sans text-primary underline" href={url} target="_blank" rel="noopener noreferrer">
          Open on your Mempool
        </a>
      ) : null}
    </p>
  );
}

function Balances({ look, nameOf }: { look: Look; nameOf: (id: string) => string }) {
  const { utxos } = useHouseholdData();
  const { formatAmount } = useBtcUnit();
  return (
    <ul className="space-y-1 text-sm">
      {balances(look, utxos).map((b) => (
        <li key={b.wallet_id} className="text-onSurface">
          {nameOf(b.wallet_id)}: {formatAmount(b.sats)} on the blockchain, {b.same ? "the same as recorded here" : `${formatAmount(b.recorded)} recorded here`}
        </li>
      ))}
    </ul>
  );
}

const TYPES = [
  ["segwit", "Starts with bc1q (native segwit)"],
  ["taproot", "Starts with bc1p (taproot)"],
  ["nested", "Starts with 3 (nested segwit)"],
  ["legacy", "Starts with 1 (legacy)"],
] as const;

function AddSetup({ onClose, onSaved }: { onClose: () => void; onSaved: () => Promise<void> }) {
  const { wallets } = useHouseholdData();
  const { me } = useHousehold();
  const { catchUp, saveSetup } = useServerData();
  const [walletId, setWalletId] = useState("");
  const [text, setText] = useState("");
  const [type, setType] = useState("");
  const [seen, setSeen] = useState<SetupPreview | null>(null);
  const [password, setPassword] = useState("");
  if (!me.has_password) return <p className="text-sm text-onSurfaceVariant">To add a wallet, first set a password: run “Reset an Account” for NoMoXcel on your server and open the link it gives.</p>;

  const fresh = (change: () => void) => {
    change();
    setSeen(null);
  };
  const cancel = (
    <button type="button" className="btn-ghost w-full text-sm" onClick={onClose}>
      Cancel
    </button>
  );
  if (seen?.status === "ok") {
    return (
      <div className="space-y-3 rounded-card border border-outline bg-bg p-4">
        <p className="text-sm text-onSurface">
          Read as a {seen.kind} wallet. Compare these with the first receive addresses that the wallet itself shows. Save it only if they are the same.
        </p>
        <ol className="space-y-1">
          {seen.receive?.map((a, n) => (
            <li key={a} className="break-all font-mono text-xs text-onSurface">
              {n + 1}. {a}
            </li>
          ))}
        </ol>
        <ActionForm
          label="They are the same, save"
          busyLabel="Saving…"
          disabled={!password}
          run={async () => {
            await saveSetup(walletId, text, type || null, password);
            await onSaved();
          }}
        >
          <Field id="setup-password" label="Your NoMoXcel password" hint="It is kept encrypted on your server and never shown again. It can't spend, but it does show this whole wallet to whoever has it.">
            <SecretInput id="setup-password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
        </ActionForm>
        <button type="button" className="btn-ghost w-full text-sm" onClick={() => setSeen(null)}>
          They are different, go back
        </button>
      </div>
    );
  }
  const asksType = seen?.status === "choose_type" || type !== "";
  return (
    <div className="space-y-3 rounded-card border border-outline bg-bg p-4">
      <ActionForm
        label="Show its first addresses"
        busyLabel="Reading…"
        disabled={!walletId || !text.trim() || (asksType && !type)}
        run={async () => setSeen(await catchUp.previewSetup(walletId, text, type || null))}
      >
        <Field id="setup-wallet" label="Wallet" hint="Add a wallet that isn't listed under Settings first.">
          <select id="setup-wallet" className="input" value={walletId} onChange={(e) => setWalletId(e.target.value)}>
            <option value="">Choose one</option>
            {wallets.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.archived_at ? " (archived)" : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field id="setup-file" label="Wallet configuration file" hint="For a wallet with several keys, such as an Unchained vault. It is downloaded from the wallet or vault itself.">
          <input
            id="setup-file"
            type="file"
            className="block w-full text-sm text-onSurfaceVariant"
            accept=".json,.txt,application/json,text/plain"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void file.text().then((t) => fresh(() => setText(t)));
            }}
          />
        </Field>
        <Field id="setup-text" label="Or paste an xpub, a descriptor or the file's text" hint="Only public keys. Never paste seed words or a private key anywhere.">
          <textarea id="setup-text" className="input min-h-24 font-mono text-xs" value={text} onChange={(e) => fresh(() => setText(e.target.value))} autoCapitalize="none" autoComplete="off" spellCheck={false} />
        </Field>
        {asksType ? (
          <Field id="setup-type" label="How do this wallet's addresses start?">
            <select id="setup-type" className="input" value={type} onChange={(e) => fresh(() => setType(e.target.value))}>
              <option value="">Choose one</option>
              {TYPES.map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {seen && seen.status !== "choose_type" ? (
          <p className="text-sm text-error" role="alert">
            {setupWords(seen.status)}
          </p>
        ) : null}
        {seen?.status === "choose_type" ? <p className="text-sm text-onSurface">This key doesn't say which kind of addresses it makes. Choose above, then go on.</p> : null}
      </ActionForm>
      {cancel}
    </div>
  );
}

const HOW: Record<string, string> = { outpoint: "same transaction", address: "same address", amount: "same amount only", step: "from the move before", gone: "already sold or moved", none: "no match", choose: "choose one" };

export function Move({ move, mempool, busy, onRecorded }: { move: FoundMove; mempool: MempoolInfo | null; busy: boolean; onRecorded: () => Promise<void> }) {
  const { utxos, wallets, funds, syncing } = useHouseholdData();
  const { approveMove, correctAmount } = useServerData();
  const { formatAmount } = useBtcUnit();
  const [choices, setChoices] = useState<Choices>(noChoices);
  const [error, setError] = useState<string | null>(null);
  const open = new Set(wallets.filter((w) => !w.archived_at).map((w) => w.id));
  const s = settle(move, choices, utxos, open);
  const ready = approval(move, s);
  const walletOf = (id: string | null | undefined) => wallets.find((w) => w.id === id)?.name ?? "no wallet";
  const pick = (kind: keyof Choices, n: number, id: string) => setChoices((c) => ({ ...c, [kind]: { ...c[kind], [n]: id } }));
  const act = async (work: () => Promise<void>) => {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(said(e));
    }
  };
  const rows = s.inputs.map((i, n) => ({ i, n }));
  // The settled ones fold away: a move can have dozens.
  const settled = rows.filter(({ i }) => i.options.length === 0 && i.coin?.amount_sats === i.amount_sats);
  const open_ = rows.filter((r) => !settled.includes(r));
  const total = move.inputs.reduce((n, i) => n + i.amount_sats, 0);
  const line = ({ i, n }: { i: SettledInput; n: number }) => (
    <li key={n} className="space-y-1 text-sm">
      <p className="break-words text-onSurface">
        {formatAmount(i.amount_sats)}
        <span className="text-onSurfaceVariant">
          {" "}
          · {i.coin ? `${i.coin.label?.trim() || "Coin"} in ${walletOf(i.coin.wallet_id)} · ` : ""}
          {HOW[i.match]}
        </span>
      </p>
      {i.options.length > 0 ? (
        <select className="input text-sm" aria-label={`Coin for input ${n + 1}`} value={i.coin?.id ?? ""} onChange={(e) => pick("coins", n, e.target.value)}>
          <option value="">Choose the coin</option>
          {i.options.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label?.trim() || "Coin"} · {formatAmount(c.amount_sats)} · {walletOf(c.wallet_id)}
              {c.received_at ? ` · ${formatCalendarDate(c.received_at)}` : ""}
            </option>
          ))}
        </select>
      ) : null}
      {i.coin && i.coin.amount_sats !== i.amount_sats ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-warnDot">Recorded as {formatAmount(i.coin.amount_sats)}.</span>
          <button type="button" className="btn-ghost py-1 text-xs" disabled={busy || syncing} onClick={() => void act(() => correctAmount(i.coin!.id, i.amount_sats).then(onRecorded))}>
            Correct it to {formatAmount(i.amount_sats)}
          </button>
        </div>
      ) : null}
    </li>
  );

  return (
    <li className="space-y-3 rounded-card border border-outline bg-bg p-4">
      <div>
        <p className="font-medium text-onSurface">
          {move.date ? formatCalendarDate(move.date) : "Not in a block yet"}: {coins(move.inputs.length)}, {formatAmount(total)}
        </p>
        <p className="text-sm text-onSurfaceVariant">Network fee {formatAmount(move.network_fees_sats)}</p>
        <TxLine txid={move.txid} mempool={mempool} />
      </div>
      <div className="space-y-2">
        <h4 className="text-sm font-medium text-onSurface">Went in</h4>
        {open_.length > 0 ? <ul className="space-y-2">{open_.map(line)}</ul> : null}
        {settled.length > 0 ? (
          <details open={settled.length <= 3}>
            <summary className="cursor-pointer text-sm text-onSurfaceVariant">{coins(settled.length)} matched</summary>
            <ul className="mt-2 space-y-2">{settled.map(line)}</ul>
          </details>
        ) : null}
      </div>
      <div className="space-y-2">
        <h4 className="text-sm font-medium text-onSurface">Came out</h4>
        {s.outputs.map((o) => (
          <div key={o.vout} className="space-y-1 text-sm">
            <p className="text-onSurface">
              {formatAmount(o.amount_sats)}
              {o.role === "change" ? <span className="text-onSurfaceVariant"> · change</span> : null}
            </p>
            {o.address ? <p className="break-all font-mono text-xs text-onSurfaceVariant">{o.address}</p> : null}
            {o.role && !move.unsure.includes("waits") ? (
              <div className="flex flex-wrap items-center gap-2">
                {o.wallet_id ? (
                  <span className="text-onSurface">To {walletOf(o.wallet_id)}</span>
                ) : (
                  <select className="input min-w-0 flex-1 basis-48 text-sm" aria-label={`Wallet for output ${o.vout}`} value={o.walletId} onChange={(e) => pick("wallets", o.vout, e.target.value)}>
                    <option value="">Which wallet is this?</option>
                    {wallets.filter((w) => !w.archived_at).map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                )}
                {funds.length > 0 ? (
                  <select className="input min-w-0 flex-1 basis-48 text-sm" aria-label={`Fund for output ${o.vout}`} value={o.fundId ?? "?"} onChange={(e) => pick("funds", o.vout, e.target.value)}>
                    {o.fundId === undefined ? <option value="?">Which fund?</option> : null}
                    <option value="">No fund</option>
                    {funds.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
      {s.byAmount > 0 ? <p className="text-sm text-warnDot">{coins(s.byAmount)} matched by amount alone. Check that {s.byAmount === 1 ? "it is the right one" : "they are the right ones"}.</p> : null}
      {s.todo.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-warnDot">
          {s.todo.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" className="btn-primary w-full text-sm" disabled={!ready || busy || syncing} onClick={() => ready && void act(() => approveMove(ready).then(onRecorded))}>
        {syncing ? "Saving…" : "Approve and record this move"}
      </button>
    </li>
  );
}
