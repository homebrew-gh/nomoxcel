/** Watching the addresses of a person's coins on their own Mempool: the calls, and what the findings mean (SCHEMA §6.2). */
import type { FoundMove } from "./catchup";
import { missWords } from "./lookups";
import type { Sender } from "./records";

export type Mark = { utxo_id: string; state: "ok" | "moved" | "differs" | "not_found" | "ambiguous"; confirmed: boolean; seen_txid: string | null; seen_sats: number | null; checked_utc: string };
export type Payment = { txid: string; vout: number; address: string; amount_sats: number; confirmed: boolean; date: string | null };
export type Watch = {
  on: boolean;
  /** The first check was gone through, so changes are news from then on. */
  reviewed: boolean;
  checking: boolean;
  tried_utc: string | null;
  checked_utc: string | null;
  trouble: string | null;
  coins: Mark[];
  payments: Payment[];
  /** Coins without an address, and those Mempool gave no answer for. */
  unwatched: string[];
  unchecked: string[];
};
export type Channel = { id: string; kind: string; label: string; enabled: boolean; verified: boolean; last_error: string | null };

/** The key the server sends private Nostr messages with, the relay beside it, and where a phone finds that relay. */
export type NostrSender = { npub: string; relay: string | null; relay_addresses: string[] };
/** Offered first for private messages: a public relay that takes them from anyone, as sealed ones need. */
export const DEFAULT_RELAY = "wss://nos.lol";
const EVENTS = ["coin_moved", "coin_received"];

export const makeWatch = (send: Sender, slug: string) => {
  const at = `/households/${encodeURIComponent(slug)}/watch`;
  const channels = "/me/notifications/channels";
  return {
    get: () => send<Watch>(at),
    turn: (on: boolean) => send<void>(at, { method: "PUT", json: { on } }),
    checkNow: () => send<void>(`${at}/check`, { json: {} }),
    reviewed: () => send<void>(`${at}/reviewed`, { json: {} }),
    takeOff: (p: Payment) => send<void>(`${at}/payments/${p.txid}/${p.vout}`, { method: "DELETE" }),
    /** The transaction that spent a coin, matched to the records. Saves nothing. */
    move: (txid: string) => send<{ status: string; move: FoundMove | null }>(`${at}/moves/${txid}`),
    channels: async () => (await send<{ channels: Channel[] }>(channels)).channels,
    addChannel: (label: string, url: string) => send<Channel & { test_sent: boolean }>(channels, { json: { ...channelFor(url), label, events: EVENTS } }),
    nostrSender: () => send<NostrSender>("/notifications/nostr-sender"),
    addNostr: (typed: string, typedRelays: string) => {
      const [npub, relays] = [typed.trim(), relayList(typedRelays)];
      return send<Channel & { test_sent: boolean }>(channels, { json: { kind: "nostr_dm", label: nostrLabel(npub, relays), config: { npub, relays }, events: EVENTS } });
    },
    confirmChannel: (id: string, code: string) => send<void>(`${channels}/${id}/verify`, { json: { code: code.trim() } }),
    testChannel: (id: string) => send<void>(`${channels}/${id}/test`, { json: {} }),
    removeChannel: (id: string) => send<void>(`${channels}/${id}`, { method: "DELETE" }),
  };
};
export type Watching = ReturnType<typeof makeWatch>;

/** The server never gives a channel's settings back, so its name says where the messages go (100 letters at most). */
export function nostrLabel(npub: string, relays: string[]): string {
  const more = relays.length > 1 ? ` and ${relays.length - 1} more` : "";
  const start = `Nostr message to ${npub.slice(0, 12)}…${npub.slice(-6)} through `;
  const room = 100 - start.length - more.length;
  const first = relays[0] ?? "";
  return start + (first.length > room ? `${first.slice(0, room - 1)}…` : first) + more;
}

/** Relays as typed, one per line or apart by commas or spaces; a bare name is taken as an encrypted address. */
export function relayList(typed: string): string[] {
  const list = [...new Set(typed.split(/[\s,]+/).filter(Boolean).map((r) => (/^[a-z]+:\/\//i.test(r) ? r : `wss://${r}`)))];
  if (!list.length) throw new Error("Enter a relay.");
  if (list.length > 5) throw new Error("Five relays at most.");
  for (const r of list) if (!/^wss?:\/\//.test(r) || !URL.canParse(r)) throw new Error(`${r} isn't a relay's address. It looks like wss://relay.example.com`);
  return list;
}

/** An ntfy topic gets the server's message as words instead of as data; any other address as it is. */
export function channelFor(typed: string): { kind: string; config: { url: string } } {
  const text = typed.trim();
  if (/^(telegram|discord|pushover|slack):\/\//.test(text)) return { kind: "shoutrrr", config: { url: text } };
  const url = /^https?:\/\//.test(text) ? text : `https://${text}`;
  const u = URL.canParse(url) ? new URL(url) : null;
  const isTopic = u !== null && u.search === "" && /^\/[-_A-Za-z0-9]{1,64}$/.test(u.pathname) && /(^|\.)ntfy\./.test(u.hostname);
  return { kind: "webhook", config: { url: isTopic ? `${url}?tpl=yes&t=${encodeURIComponent("{{.title}}")}&m=${encodeURIComponent("{{.message}}")}` : url } };
}

/** A topic is as good as its password: nobody guesses 16 random letters. */
export function newTopic(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  return `https://ntfy.sh/nomoxcel-${[...random(16)].map((b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("")}`;
}

const TROUBLE: Record<string, string> = {
  no_mempool: "Watching needs your own Mempool, and none is set up. NoMoXcel never asks a public one, because that would show which coins are yours.",
  unreachable: "Your Mempool didn't answer for everything. It is asked again within ten minutes.",
  behind: "Your Mempool is still catching up with the blockchain, so its answers aren't used yet.",
  too_slow: "Your Mempool was too slow to answer for every coin. The rest come first next time.",
};
export const troubleWords = (why: string) => TROUBLE[why] ?? missWords(why);

/** A coin's mark in the list; nothing when all is well. */
export function markWords(m: Mark | undefined, format: (sats: number) => string): string | null {
  switch (m?.state) {
    case "moved":
      return m.confirmed ? "Moved on chain" : "Moved on chain, not in a block yet";
    case "differs":
      return `Doesn't match: ${format(m.seen_sats ?? 0)} on the blockchain`;
    case "not_found":
      return "Doesn't match: no such payment to its address";
    case "ambiguous":
      return "Several payments could be this coin";
    default:
      return null;
  }
}

/** Moved coins by the transaction that took them, those still waiting for a block first. */
export function movesOf(coins: Mark[]): { txid: string; confirmed: boolean; marks: Mark[] }[] {
  const by = new Map<string, Mark[]>();
  for (const m of coins) if (m.state === "moved" && m.seen_txid) by.set(m.seen_txid, [...(by.get(m.seen_txid) ?? []), m]);
  return [...by].map(([txid, marks]) => ({ txid, marks, confirmed: marks.every((m) => m.confirmed) })).sort((a, b) => Number(a.confirmed) - Number(b.confirmed));
}

/** What wants the person's attention, for the front page. Before the first check was gone through, that check itself does. */
export function news(w: Watch | null): string | null {
  if (!w?.on || (!w.reviewed && !w.checked_utc)) return null;
  if (!w.reviewed) return "The first check of your coins is ready to look through.";
  const [moved, paid] = [w.coins.filter((c) => c.state === "moved").length, w.payments.length];
  const said = [
    ...(moved ? [`${moved} coin${moved === 1 ? " has" : "s have"} moved and ${moved === 1 ? "isn't" : "aren't"} recorded yet`] : []),
    ...(paid ? [`${paid} new payment${paid === 1 ? "" : "s"} came in`] : []),
  ];
  return said.length ? `${said.join(", and ")}.` : null;
}
