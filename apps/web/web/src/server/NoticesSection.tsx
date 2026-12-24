/** Where notices about watched coins go. Set up once, so it lives in Settings. */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { nostrKeys } from "../lib/server/session";
import { DEFAULT_RELAY, newTopic, type Channel, type NostrSender } from "../lib/server/watch";
import { ActionForm, Field } from "./forms";
import { useServerData } from "./ServerData";
import { useWatch } from "./WatchContext";

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A private Nostr message to the person's own key, through a public relay unless they choose others. */
function NostrNotice({ onAdded }: { onAdded: () => Promise<void> }) {
  const { watching } = useServerData();
  const [sender, setSender] = useState<NostrSender | null>(null);
  const [npub, setNpub] = useState("");
  const [relays, setRelays] = useState(DEFAULT_RELAY);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    Promise.all([watching.nostrSender(), nostrKeys()]).then(
      ([s, keys]) => {
        if (gone) return;
        setSender(s);
        setNpub((typed) => typed || (keys.find((k) => k.npub)?.npub ?? ""));
      },
      (e) => gone || setError(said(e)),
    );
    return () => {
      gone = true;
    };
  }, [watching]);
  const own = sender?.relay && relays.includes(sender.relay);
  const other = own ? DEFAULT_RELAY : sender?.relay;
  return (
    <ActionForm
      label="Send a test message"
      busyLabel="Sending…"
      disabled={!npub.trim() || !relays.trim()}
      run={async () => {
        await watching.addNostr(npub, relays);
        await onAdded();
      }}
    >
      <Field id="notice-npub" label="Send to this npub">
        <input id="notice-npub" className="input font-mono text-xs" value={npub} onChange={(e) => setNpub(e.target.value)} placeholder="npub1…" autoCapitalize="none" autoComplete="off" spellCheck={false} />
      </Field>
      <Field
        id="notice-relays"
        label="Relays, one per line"
        hint="Your Nostr app has to read private messages (NIP-17) from one of these. A relay learns that this npub got a message and when, but can't read it. One outside your server also sees your internet address."
      >
        <textarea id="notice-relays" className="input font-mono text-xs" rows={2} value={relays} onChange={(e) => setRelays(e.target.value)} placeholder="wss://relay.example.com" autoCapitalize="none" autoComplete="off" spellCheck={false} />
      </Field>
      {other ? (
        <button type="button" className="btn-ghost text-sm" onClick={() => setRelays(other)}>
          {own ? "Use nos.lol instead" : "Use the relay on your own server instead"}
        </button>
      ) : null}
      {own ? (
        <div className="card-quiet space-y-2 p-3 text-sm">
          <p>
            This is the relay on your own server. {sender.relay_addresses.length ? "In your phone's Nostr app, add one of these as a relay for private messages:" : "StartOS lists the address your phone needs on the relay's page."}
          </p>
          {sender.relay_addresses.length ? (
            <ul className="space-y-1 break-all font-mono text-xs">
              {sender.relay_addresses.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          ) : null}
          <p className="text-onSurfaceVariant">Messages arrive only while your phone can reach your server. If that relay only lets certain keys write, it refuses them, and nos.lol is the better choice.</p>
        </div>
      ) : null}
      {sender ? <p className="break-all text-xs text-onSurfaceVariant">Messages come from your NoMoXcel&apos;s own key, {sender.npub}</p> : null}
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
    </ActionForm>
  );
}

/** Where notices go: a private Nostr message, an ntfy topic on the phone, or another service the server can reach. */
export function NoticesSection() {
  const { watching } = useServerData();
  const { watch } = useWatch();
  const { hash } = useLocation();
  const section = useRef<HTMLElement>(null);
  const [list, setList] = useState<Channel[] | null>(null);
  const [adding, setAdding] = useState<"nostr" | "ntfy" | null>(null);
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [testing, setTesting] = useState<{ id: string; sent: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => watching.channels().then(setList), [watching]);
  useEffect(() => {
    load().catch((e) => setError(said(e)));
  }, [load]);
  const act = (work: Promise<unknown>) => work.then(load).catch((e) => setError(said(e)));
  /** A message on request, to see that one that is on still arrives. */
  const test = async (id: string) => {
    setError(null);
    setTesting({ id, sent: false });
    try {
      await watching.testChannel(id);
      setTesting({ id, sent: true });
    } catch {
      setTesting(null);
      setError("The test message couldn't be delivered. Check the relay or address, and that it can be reached.");
    }
    await load().catch(() => {});
  };
  const shown = list !== null;
  useEffect(() => {
    if (shown && hash === "#notices") section.current?.scrollIntoView();
  }, [shown, hash]);
  if (!list) {
    return error ? (
      <p className="text-sm text-error" role="alert">
        {error}
      </p>
    ) : null;
  }
  const waiting = list.find((c) => !c.verified);
  return (
    <section className="card space-y-4 p-6" id="notices" ref={section}>
      <div>
        <h2 className="text-lg font-semibold text-onSurface">Notices on your phone</h2>
        <p className="mt-1 text-sm text-onSurfaceVariant">A message when a coin moves or an address of yours is paid. It never holds an amount, an address or which coin.</p>
      </div>
      {watch && !(watch.on && watch.reviewed) ? (
        <p className="text-sm text-warnDot">
          {watch.on ? "Notices start once you have gone through the first check, under " : "Notices come from watching your coins, which is off. Turn it on under "}
          <Link className="underline" to="/app/utxos/activity">
            UTXO, Activity
          </Link>
          .
        </p>
      ) : null}
      {list.length > 0 ? (
        <ul className="divide-y divide-outline rounded-card border border-outline text-sm">
          {list.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <span className="min-w-0 break-words text-onSurface">
                {c.label}
                <span className="block text-xs text-onSurfaceVariant">{c.last_error ? "The last message couldn't be delivered" : c.verified ? "On" : "Waiting for its code"}</span>
              </span>
              <span className="flex gap-2">
                {!c.verified ? (
                  <button type="button" className="btn-ghost py-1 text-xs" onClick={() => void act(watching.testChannel(c.id))}>
                    Send a new code
                  </button>
                ) : (
                  <button type="button" className="btn-ghost py-1 text-xs" disabled={testing?.id === c.id && !testing.sent} onClick={() => void test(c.id)}>
                    {testing?.id === c.id && !testing.sent ? "Sending…" : "Send a test"}
                  </button>
                )}
                <button type="button" className="btn-ghost py-1 text-xs" onClick={() => void act(watching.removeChannel(c.id))}>
                  Remove
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {testing?.sent ? (
        <p className="text-sm text-onSurfaceVariant" role="status">
          A test message was sent. It holds a code, which you don&apos;t need this time. If it doesn&apos;t arrive within a few minutes, check that the app on your phone uses the same relay or topic.
        </p>
      ) : null}
      {waiting?.last_error && waiting.kind === "nostr_dm" ? (
        <p className="card-quiet p-3 text-sm">
          The relay didn&apos;t answer or turned the message away. A relay that only lets certain keys write (on StartOS: Restrict Access, Authorized Pubkeys) refuses private messages, because each one is
          signed with a new one-time key to hide who sent it. Remove this and set it up again with a relay that has no such list, such as nos.lol, or with the ntfy app.
        </p>
      ) : null}
      {waiting && !waiting.last_error ? (
        <ActionForm
          label="Confirm"
          busyLabel="Confirming…"
          disabled={!code.trim()}
          run={async () => {
            await watching.confirmChannel(waiting.id, code);
            setCode("");
            await load();
          }}
        >
          <Field id="notice-code" label="Code from the test message" hint="It was just sent there. Notices start once you confirm it.">
            <input id="notice-code" className="input" inputMode="numeric" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
        </ActionForm>
      ) : adding ? (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="How notices reach you">
            {(["nostr", "ntfy"] as const).map((how) => (
              <button key={how} type="button" className={`${adding === how ? "btn-primary" : "btn-ghost"} text-sm`} aria-pressed={adding === how} onClick={() => setAdding(how)}>
                {how === "nostr" ? "Nostr message" : "ntfy app"}
              </button>
            ))}
          </div>
          {adding === "nostr" ? (
            <NostrNotice
              onAdded={async () => {
                setAdding(null);
                await load();
              }}
            />
          ) : (
          <ActionForm
            label="Send a test message"
            busyLabel="Sending…"
            disabled={!url.trim()}
            run={async () => {
              await watching.addChannel("Phone", url);
              setAdding(null);
              await load();
            }}
          >
            <Field
              id="notice-url"
              label="Topic address"
              hint="Install the free ntfy app, add this topic in it, then send the test. A notice only says that something happened. It passes through ntfy's server, which learns that much and where your NoMoXcel is, but never an amount, a bitcoin address or a coin."
            >
              <input id="notice-url" className="input font-mono text-xs" value={url} onChange={(e) => setUrl(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} />
            </Field>
          </ActionForm>
          )}
          <button type="button" className="btn-ghost w-full text-sm" onClick={() => setAdding(null)}>
            Cancel
          </button>
        </>
      ) : list.length === 0 ? (
        <>
          <p className="text-sm text-onSurfaceVariant">Without this you see what happened when you open NoMoXcel.</p>
          <button
            type="button"
            className="btn-ghost text-sm"
            onClick={() => {
              setUrl(newTopic());
              setAdding("nostr");
            }}
          >
            Set up notices
          </button>
        </>
      ) : null}
      {error ? (
        <p className="text-sm text-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
