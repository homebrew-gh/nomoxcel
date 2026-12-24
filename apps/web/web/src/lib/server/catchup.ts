/**
 * Catching up after moves (SCHEMA §6.3, §6.4): the setups of the person's wallets, the moves the
 * server found on their own Mempool, and what still has to be settled before one can be recorded.
 */
import type { Utxo } from "../appData";
import { missWords } from "./lookups";
import type { Sender } from "./records";

export type WalletSetup = { wallet_id: string; kind: string | null; created_utc: string; readable: boolean };
export type SetupPreview = { status: string; kind?: string; receive?: string[]; change?: string[] };
export type MoveInput = { txid: string; vout: number; address: string | null; amount_sats: number; match: "outpoint" | "address" | "amount" | "choose" | "step" | "gone" | "none"; utxo_id: string | null; choices: string[] };
export type MoveOutput = { vout: number; address: string | null; amount_sats: number; wallet_id: string | null; kind: "wallet" | "step" | "unknown"; role: "destination" | "change" | null };
export type FoundMove = { txid: string; date: string | null; network_fees_sats: number; inputs: MoveInput[]; outputs: MoveOutput[]; unsure: string[] };
export type Unexplained = { txid: string; vout: number; address: string; amount_sats: number; date: string | null; wallet_id: string };
export type Look = { status: string; complete: boolean; wallets: { wallet_id: string; sats: number; coins: number }[]; moves: FoundMove[]; unexplained: Unexplained[] };

/** These save nothing. */
export const makeCatchUp = (send: Sender, slug: string) => {
  const base = `/households/${encodeURIComponent(slug)}`;
  return {
    setups: async () => (await send<{ wallet_setups: WalletSetup[] }>(`${base}/wallet-setups`)).wallet_setups,
    previewSetup: (walletId: string, text: string, addressType: string | null) =>
      send<SetupPreview>(`${base}/wallets/${walletId}/setup/preview`, { json: { text, ...(addressType ? { address_type: addressType } : {}) } }),
    /** `again` asks Mempool anew; without it the look goes on from what it already learned. */
    look: (again: boolean) => send<Look>(`${base}/catch-up`, { json: { again } }),
  };
};
export type CatchUp = ReturnType<typeof makeCatchUp>;

const SETUP: Record<string, string> = {
  not_recognized: "This isn't a wallet configuration file, a descriptor or an extended public key that NoMoXcel can read. Check that all of it was copied.",
  private_key: "Stop: this holds a private key or seed words. NoMoXcel must never have those. It was not kept. Use the wallet's public key (xpub) or its configuration file.",
  wrong_network: "This is for bitcoin's test network, not the real one.",
  needs_all_keys: "One key isn't enough for a wallet with several signers. Use the wallet's configuration file, which has them all.",
};
export const setupWords = (status: string) => SETUP[status] ?? "This couldn't be read. Try again.";

const LOOK: Record<string, string> = {
  no_setup: "Add the wallet your bitcoin is in now, then look for moves.",
  unreadable_setup: "One of the wallets above can't be opened any more. Remove it and add it again.",
};
export const lookWords = (status: string) => LOOK[status] ?? missWords(status);

/** What the person has said about one move. Outputs go by their number, inputs by their place. */
export type Choices = { coins: Record<number, string>; wallets: Record<number, string>; funds: Record<number, string> };
export const noChoices: Choices = { coins: {}, wallets: {}, funds: {} };

/** `""` is "no fund"; `undefined` is "not said yet". */
export type SettledOutput = MoveOutput & { walletId: string; fundId: string | undefined };
export type SettledInput = MoveInput & { coin: Utxo | null; /** Coins to pick from, the likeliest first; empty when it is certain. */ options: Utxo[] };
export type Settled = {
  inputs: SettledInput[];
  outputs: SettledOutput[];
  /** Reasons it can't be recorded yet, in the person's words. */
  todo: string[];
  /** Coins whose recorded amount isn't the real one. */
  wrongAmounts: { coin: Utxo; sats: number }[];
  /** Matched by amount alone: worth a look, but it can go on. */
  byAmount: number;
};

export function settle(move: FoundMove, said: Choices, coins: Utxo[], openWallets: ReadonlySet<string>): Settled {
  const byId = new Map(coins.map((c) => [c.id, c]));
  const inputs = move.inputs.map((i, n): SettledInput => {
    const sure = i.match === "outpoint" || i.match === "address" || i.match === "step" || i.match === "gone";
    // A coin that is known to be somewhere else on the chain can't be this one.
    const free = coins.filter((c) => c.txid === "pending");
    const named = i.choices.flatMap((id) => byId.get(id) ?? []);
    const options = sure ? [] : i.match === "choose" ? named : free.sort((a, b) => Math.abs(a.amount_sats - i.amount_sats) - Math.abs(b.amount_sats - i.amount_sats));
    return { ...i, coin: byId.get(sure ? (i.utxo_id ?? "") : (said.coins[n] ?? i.utxo_id ?? "")) ?? null, options };
  });
  const picked = inputs.flatMap((i) => i.coin ?? []);
  const funds = new Set(picked.map((c) => c.fund_id ?? ""));
  const outputs = move.outputs.map((o): SettledOutput => ({
    ...o,
    walletId: said.wallets[o.vout] ?? o.wallet_id ?? "",
    fundId: said.funds[o.vout] ?? (funds.size === 1 ? [...funds][0] : undefined),
  }));

  const todo: string[] = [];
  const has = (w: string) => move.unsure.includes(w);
  if (has("unconfirmed")) todo.push("It isn't in a block yet. Look again later.");
  if (has("waits")) todo.push("Record the move before it first. This one spends what that one made.");
  if (has("gone")) todo.push("A coin in it is already recorded as sold or moved some other way. Undo that first if it was wrong.");
  if (has("too_many_outputs")) todo.push("It paid more than two addresses, which NoMoXcel can't record as one move. It is shown so that you know about it.");
  if (inputs.some((i) => !i.coin && i.match !== "step" && i.match !== "gone")) todo.push("Pick the coin for each input that has none.");
  if (new Set(picked.map((c) => c.id)).size < picked.length) todo.push("The same coin is picked twice.");
  const wrongAmounts = inputs.flatMap((i) => (i.coin && i.coin.amount_sats !== i.amount_sats ? [{ coin: i.coin, sats: i.amount_sats }] : []));
  if (wrongAmounts.length > 0) todo.push("Correct the recorded amounts that differ from the real ones.");
  if (has("people_differ")) todo.push("These coins belong to different people, or one is private and another is shared. Make them the same first.");
  if (has("no_date")) todo.push("A coin in it has no received date. Add the date to the coin first, so that a later sale knows its age.");
  if (outputs.length <= 2) {
    if (outputs.some((o) => !o.walletId)) todo.push("Say which of your wallets each output went to. If one paid someone else, don't record it here: it was a sale or a payment.");
    else if (outputs.some((o) => !openWallets.has(o.walletId))) todo.push("One of its wallets is archived. Take it out of the archive in Settings first; you can archive it again after.");
    if (outputs.some((o) => o.fundId === undefined) && picked.length > 0) todo.push("The coins were in different funds. Choose the fund for each output.");
  }
  return { inputs, outputs, todo, wrongAmounts, byAmount: inputs.filter((i, n) => i.match === "amount" && !said.coins[n]).length };
}

export type Approval = { txid: string; coinIds: string[]; destination: { vout: number; wallet_id: string; fund_id: string | null }; change: { vout: number; wallet_id: string; fund_id: string | null } | null };

/** The request that records a move, once nothing is left to settle. */
export function approval(move: FoundMove, s: Settled): Approval | null {
  if (s.todo.length > 0) return null;
  const side = (role: string) => {
    const o = s.outputs.find((x) => x.role === role);
    return o ? { vout: o.vout, wallet_id: o.walletId, fund_id: o.fundId || null } : null;
  };
  const destination = side("destination");
  return destination && { txid: move.txid, coinIds: s.inputs.map((i) => i.coin!.id), destination, change: side("change") };
}

/** On the chain against in the records, for each wallet that was looked at. */
export function balances(look: Look, coins: Utxo[]) {
  return look.wallets.map((w) => {
    const recorded = coins.filter((c) => c.wallet_id === w.wallet_id).reduce((n, c) => n + c.amount_sats, 0);
    return { ...w, recorded, same: recorded === w.sats };
  });
}
