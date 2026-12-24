/** Finding and checking transaction ids on the household's own Mempool, and saying what came of it (SCHEMA §6.1). */
import type { Sender } from "./records";

export type TxMatch = { txid: string; vout: number; amount_sats: number; date: string | null; exact: boolean; in_use: boolean };
export type Suggestions = { status: string; complete: boolean; matches: TxMatch[] };
export type TxCheck = { status: string; date?: string | null; confirmed?: boolean; amount_sats?: number; same_amount?: boolean; same_address?: boolean | null };
export type MempoolInfo = { lookups: boolean; web_urls: string[] };
type Format = (sats: number) => string;

/** These only read: nothing is saved until the person picks one. */
export const makeLookups = (send: Sender, slug: string) => {
  const coin = (id: string) => `/households/${encodeURIComponent(slug)}/utxos/${id}`;
  return {
    mempool: () => send<MempoolInfo>("/btc/mempool"),
    findTxid: (id: string) => send<Suggestions>(`${coin(id)}/txid-suggestions`),
    checkTxid: (id: string) => send<TxCheck>(`${coin(id)}/txid-check`),
  };
};
export type Lookups = ReturnType<typeof makeLookups>;

const MISS: Record<string, string> = {
  no_mempool: "Looking up needs your own Mempool, and none is set up. NoMoXcel never asks a public one, because that would show which coins are yours.",
  not_local: "Your Mempool's address isn't on your own network, so nothing was sent to it.",
  unreachable: "Your Mempool didn't answer. Check that it is running and has caught up, then try again.",
  unsupported: "Your Mempool can't look up addresses. It needs an Electrum server, such as Fulcrum, chosen in its settings.",
  no_address: "This coin has no address saved, so there is nothing to look up.",
  not_an_address: "The address saved for this coin isn't a bitcoin address your Mempool knows. Correct it, then try again.",
  too_many: "This address has too many payments for your Mempool to list.",
  not_found: "Your Mempool doesn't know this transaction id.",
  no_output: "This transaction exists, but it has no output with this number.",
  no_txid: "This coin has no transaction id yet.",
};
export const missWords = (status: string) => MISS[status] ?? "The lookup didn't work. Try again.";
/** Trouble that would be the same for every coin, so asking about the next one is pointless. */
export const stopsAll = (status: string) => ["no_mempool", "not_local", "unreachable", "unsupported"].includes(status);

const PARTLY = "Not every payment to this address could be read.";
const fitting = (s: Suggestions, sats: number) => s.matches.filter((m) => m.amount_sats === sats && !m.in_use).length;

export function matchWords(m: TxMatch, sats: number, all: Suggestions, format: Format): string {
  if (m.in_use) return "Already on another coin";
  const by = m.amount_sats - sats;
  if (by !== 0) return `${format(Math.abs(by))} ${by > 0 ? "more" : "less"} than this coin`;
  if (m.exact) return "The only payment of this coin's amount";
  const n = fitting(all, sats);
  return n > 1 ? `One of ${n} payments of this coin's amount` : `This coin's amount. ${PARTLY}`;
}

export function summary(s: Suggestions, sats: number): string {
  if (s.status !== "ok") return missWords(s.status);
  if (s.matches.some((m) => m.exact)) return "Found. Check that it is the right one, then save it.";
  const n = fitting(s, sats);
  const partly = s.complete ? "" : ` ${PARTLY}`;
  if (n > 1) return `${n} payments to this address have this coin's amount. Pick the right one by its date.${partly}`;
  if (n === 1) return `One payment to this address has this coin's amount.${partly}`;
  if (s.matches.length === 0) return `No payment to this address was found.${partly}`;
  if (s.matches.some((m) => m.amount_sats === sats)) return `The payment of this coin's amount is already on another coin.${partly}`;
  return `This address was paid, but never this coin's amount.${partly}`;
}

/** Once a coin has a transaction, what was said about the other coins that were offered it is out of date. */
export function afterLink(results: Record<string, Suggestions>, id: string, at: { txid: string; vout: number }) {
  const offered = (s: Suggestions) => s.matches.some((m) => m.txid === at.txid && m.vout === at.vout);
  const others = Object.entries(results).filter(([k]) => k !== id);
  return { results: Object.fromEntries(others.filter(([, s]) => !offered(s))), again: others.filter(([, s]) => offered(s)).map(([k]) => k) };
}

export function checkWords(c: TxCheck, format: Format): { good: boolean; text: string } {
  if (c.status !== "ok") return { good: false, text: missWords(c.status) };
  const when = c.confirmed ? (c.date ? ` It was confirmed on ${c.date}.` : "") : " It is not in a block yet.";
  if (!c.same_amount) return { good: false, text: `This output is ${format(c.amount_sats ?? 0)}, which isn't this coin's amount.${when}` };
  if (c.same_address === false) return { good: false, text: `The amount fits, but this output paid a different address from the one saved.${when}` };
  return { good: true, text: `${c.same_address ? "The amount and the address fit." : "The amount fits. No address is saved to compare."}${when}` };
}

/** The transaction on the person's own Mempool: at the host this page came from if it can be, else as securely. */
export function mempoolLink(urls: string[], page: string, txid: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(txid)) return null;
  const here = new URL(page);
  const score = (u: string) => {
    const at = new URL(u);
    return (at.hostname === here.hostname ? 2 : 0) + (at.protocol === here.protocol ? 1 : 0);
  };
  const best = [...urls].sort((a, b) => score(b) - score(a))[0];
  return best ? `${best}/tx/${txid}` : null;
}
