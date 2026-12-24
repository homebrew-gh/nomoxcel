/**
 * Everything the screens can change, each as one call to the server, which works out what to store.
 * An edit sends only what differs from the record as it was read, and the version it was read at.
 */
import { ApiError } from "../apiError";
import type { SavingsGoal, TaxProfile } from "../appData";
import { normalizePurchaseDateInput, type AssignPurchasesInput } from "../purchaseMath";
import type { RecordSpendInput } from "../spendMath";
import type { ApplyTransferInput } from "../transferMath";
import type { Approval } from "./catchup";
import { missWords } from "./lookups";
import type { Loaded, Row, Sender } from "./records";

export type PurchaseInput = { exchange: string; purchaseDate: string; btcAmountSats: number; btcPriceUsd: number; referenceNumber?: string | null };
export type NamedList = "wallets" | "funds";

/** A dollar figure as text, digit for digit what the number says, never as `1e-7`. */
export function decimal(n: number): string {
  if (!Number.isFinite(n)) throw new Error("Enter a valid amount.");
  const s = String(n);
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, first, rest = "", exp] = m;
  const digits = first + rest;
  const point = 1 + Number(exp);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  return point >= digits.length ? sign + digits.padEnd(point, "0") : `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

const words = (v: string | null | undefined) => v?.trim() || null;

function day(v: string | null | undefined): string | null {
  if (!v?.trim()) return null;
  const iso = normalizePurchaseDateInput(v.trim().slice(0, 10));
  if (!iso) throw new Error("Use YYYY-MM-DD for the date.");
  return iso.slice(0, 10);
}

/** What the server's word for a wrong field means to the person who filled in the form. */
const WRONG: Record<string, string> = {
  received_date: "One of these coins has no received date, and part of it has no purchase behind it. Add the date it was received first, so that a later sale knows its age.",
  purchases: "That is more than is left of one of these purchases.",
  fees_sats: "The network fee is too large for the sats taken.",
  network_fees_sats: "The network fee must be less than the coins moved.",
  amount_sats: "That amount doesn't fit.",
  address: "The change address must be different from the destination address.",
  wallet_id: "Pick a wallet that isn't archived.",
  utxo_ids: "These coins belong to different people, or one is private and another is shared. Do them separately.",
  txid: "A transaction id is 64 characters, 0 to 9 and a to f.",
  fund_id: "The coins were in different funds. Choose the fund for each output.",
  change: "Say where every output of this move went.",
  inputs: "The coins don't fit this move any more. Look for moves again.",
  text: "This wallet setup couldn't be read.",
  vout: "The output number must be a whole number, 0 or more.",
  "unknown record reference": "Something this names isn't there any more. Refresh, then try again.",
};
const PREFIX = "validation error: ";

async function explained<T>(work: Promise<T>, conflict?: string): Promise<T> {
  try {
    return await work;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409 && conflict) throw new ApiError(409, conflict);
    if (e instanceof ApiError && e.message.startsWith(PREFIX)) {
      const field = e.message.slice(PREFIX.length);
      throw new ApiError(e.status, WRONG[field] ?? `The server didn't accept this field: ${field.replace(/_/g, " ")}.`);
    }
    throw e;
  }
}

export type Changes = ReturnType<typeof makeChanges>;

export function makeChanges(send: Sender, slug: string, now: () => Loaded) {
  const base = `/households/${encodeURIComponent(slug)}`;
  const row = (id: string): Row => {
    const r = now().rows.get(id);
    if (!r) throw new Error("This isn't there any more. Refresh to see the latest.");
    return r;
  };

  /**
   * Marks something new, so that trying the same again after a lost answer finds what the first try
   * made. Forgotten once it worked: the same thing entered again on purpose is a new one.
   */
  const tries = new Map<string, string>();
  const mark = (key: string) => {
    if (!tries.has(key)) tries.set(key, `client:${crypto.randomUUID()}`);
    return tries.get(key)!;
  };
  const make = async (path: string, body: Record<string, unknown>, conflict?: string) => {
    // Without the coins' versions: after a lost answer the screen reads them anew, and a sale that
    // did go through would otherwise look like a different one and be made twice.
    const key = path + JSON.stringify(body, (k, v: unknown) => (k === "expected_version" ? undefined : v));
    await explained(send(`${base}/${path}`, { json: { ...body, external_id: mark(key) } }), conflict);
    tries.delete(key);
  };

  const edit = async (list: string, id: string, want: Record<string, unknown>, conflict?: string) => {
    const was = row(id);
    const json = Object.fromEntries(Object.entries(want).filter(([k, v]) => (was[k] ?? null) !== v));
    if (Object.keys(json).length === 0) return;
    await explained(send(`${base}/${list}/${id}`, { method: "PATCH", json: { ...json, expected_version: was.version } }), conflict);
  };
  const remove = (list: string, id: string, conflict: string) => explained(send<void>(`${base}/${list}/${id}`, { method: "DELETE" }), conflict);
  const undo = (list: string, id: string) =>
    explained(
      send<void>(`${base}/${list}/${id}/undo`, { json: { expected_version: row(id).version } }),
      "This can't be undone: a coin in it was sold, moved or changed since. Undo the later one first.",
    );

  const purchaseBody = (p: PurchaseInput) => ({
    exchange: p.exchange.trim(),
    purchase_date: day(p.purchaseDate),
    amount_sats: p.btcAmountSats,
    price_usd_per_btc: decimal(p.btcPriceUsd),
    reference_number: words(p.referenceNumber),
  });
  const goalBody = (g: SavingsGoal) => ({
    name: g.name.trim(), scope: g.scope, fund_id: g.fund_id, wallet_id: g.wallet_id, target_unit: g.target_unit, target_value: decimal(g.target_value),
  });

  const linkUtxo = async (id: string, txid: string | null, vout: number | null) => {
    const t = txid?.trim().toLowerCase() || null;
    const taken = t && [...now().rows.values()].some((r) => r.type === "utxo" && r.id !== id && r.txid === t && r.vout === vout);
    await explained(
      send(`${base}/utxos/${id}/link`, { json: { txid: t, vout: t ? vout : null, expected_version: row(id).version } }),
      taken ? "This transaction id and output are already on another coin." : undefined,
    );
  };

  return {
    addPurchase: (p: PurchaseInput) => make("purchases", { ...purchaseBody(p), visibility: "household" }),

    addPurchasesBulk: async (list: PurchaseInput[]) => {
      if (list.length === 0) return;
      const purchases = list.map((p) => ({ ...purchaseBody(p), visibility: "household" }));
      const key = `batch${JSON.stringify(purchases)}`;
      // Two lines of a file can be the same purchase twice, so each line has a mark of its own.
      const json = { purchases: purchases.map((p, i) => ({ ...p, external_id: `${mark(key)}/${i}` })) };
      await explained(send(`${base}/purchases/batch`, { json }));
      tries.delete(key);
    },

    updatePurchase: (p: PurchaseInput & { id: string }) =>
      edit("purchases", p.id, purchaseBody(p)),

    deletePurchase: (id: string) =>
      remove("purchases", id, "This purchase can't be deleted: a coin or a sale came from it. Delete that coin, or undo that sale, first."),

    assignPurchasesToUtxo: (a: AssignPurchasesInput) =>
      make("utxos/assign", {
        purchases: a.allocations.map((x) => ({ purchase_id: x.purchaseId, gross_sats: x.sats })),
        fees_sats: a.feesSats,
        wallet_id: a.walletId,
        fund_id: a.fundId || null,
        label: words(a.label),
        address: words(a.address),
        received_date: day(a.receivedAt),
      }),

    updateUtxo: async (u: { id: string; address?: string | null; label?: string | null; amountSats: number; receivedAt?: string | null; walletId?: string | null; fundId?: string | null }) => {
      if (row(u.id).amount_sats !== u.amountSats) throw new Error("A coin's amount comes from its purchases, so it can't be typed over. Delete the coin and assign the purchases again.");
      await edit("utxos", u.id, { address: words(u.address), label: words(u.label), received_date: day(u.receivedAt), wallet_id: u.walletId || null, fund_id: u.fundId || null });
    },

    deleteUtxo: (id: string) =>
      remove("utxos", id, "This coin can't be deleted: it is part of a sale or a move. Undo that first."),

    linkUtxo,
    /** The address a coin was received at, and nothing else about it. */
    setAddress: (id: string, address: string | null) => edit("utxos", id, { address: words(address) }),

    /** Keeps how a wallet's addresses are made, sealed. It is never sent back. */
    saveSetup: async (walletId: string, text: string, addressType: string | null, password: string) => {
      const json = { text, current_password: password, ...(addressType ? { address_type: addressType } : {}) };
      try {
        await explained(send(`${base}/wallets/${walletId}/setup`, { method: "PUT", json }), "Another wallet already has this setup.");
      } catch (e) {
        if (e instanceof ApiError && e.status === 403) throw new ApiError(403, "That password is not right.");
        if (e instanceof ApiError && e.status === 429) throw new ApiError(429, "Too many tries. Wait a minute, then try again.");
        throw e;
      }
    },
    removeSetup: (walletId: string) => explained(send<void>(`${base}/wallets/${walletId}/setup`, { method: "DELETE" })),

    /** Records a move found on the chain. The amounts, fee and date are the transaction's own. */
    approveMove: async (a: Approval) => {
      const inputs = a.coinIds.map((id) => ({ utxo_id: id, expected_version: row(id).version }));
      const r = await explained(
        send<{ status: string }>(`${base}/catch-up/${a.txid}`, { json: { inputs, destination: a.destination, change: a.change } }),
        "One of these coins changed since. Look for moves again.",
      );
      if (r.status !== "ok") throw new Error(missWords(r.status));
    },
    /** Puts a coin's amount right; the network fee its purchases paid takes the difference. */
    correctAmount: async (id: string, sats: number) => {
      const had = row(id);
      if (sats > Number(had.amount_sats) + Number(had.fees_sats ?? 0)) throw new Error("The real amount is more than was taken from its purchases. Delete the coin and assign the purchases again, with the right amounts.");
      await explained(send(`${base}/utxos/${id}/correct-amount`, { json: { amount_sats: sats, expected_version: had.version } }), "This coin's amount can't be corrected: it was already in a sale or a move, or it has no purchases.");
    },

    /** Replaces a coin that is really several with those; the server shares its purchases out. */
    splitCoin: (id: string, parts: { amountSats: number; address: string | null }[]) =>
      explained(
        send(`${base}/utxos/${id}/split`, { json: { parts: parts.map((p) => ({ amount_sats: p.amountSats, address: p.address })), expected_version: row(id).version } }),
        "This coin can't be split: it has a transaction id, was already in a sale or a move, or has no purchases.",
      ),

    recordSpend: (s: RecordSpendInput) =>
      make("spends", {
        inputs: s.disposals.map((d) => ({ utxo_id: d.utxoId, sats: d.satsDisposed, expected_version: row(d.utxoId).version })),
        sell_price_usd_per_btc: decimal(s.sellPriceUsd),
        exchange_vendor: s.exchangeVendor.trim(),
        reference_number: words(s.referenceNumber),
        spend_date: day(s.spendDate),
        sale_fees_usd: s.saleFeesUsd == null ? null : decimal(s.saleFeesUsd),
        memo: words(s.memo),
      }),

    updateSpend: (s: { id: string; sellPriceUsd: number; saleFeesUsd?: number | null; exchangeVendor: string; referenceNumber?: string | null; spendDate?: string | null; memo?: string | null }) =>
      edit("spends", s.id, {
        sell_price_usd_per_btc: decimal(s.sellPriceUsd),
        sale_fees_usd: s.saleFeesUsd == null ? null : decimal(s.saleFeesUsd),
        exchange_vendor: s.exchangeVendor.trim(),
        reference_number: words(s.referenceNumber),
        spend_date: day(s.spendDate),
        memo: words(s.memo),
      }),

    deleteSpend: (id: string) => undo("spends", id),

    applyTransfer: (t: ApplyTransferInput) =>
      make("transfers", {
        inputs: t.sourceUtxoIds.map((id) => ({ utxo_id: id, expected_version: row(id).version })),
        destination: { wallet_id: t.walletId, fund_id: t.fundId || null, address: words(t.address), ...(t.sendAmountSats == null ? {} : { amount_sats: t.sendAmountSats }) },
        ...(words(t.changeAddress) ? { change: { address: words(t.changeAddress) } } : {}),
        network_fees_sats: t.networkFeesSats,
        transfer_date: day(t.transferDate),
        label: words(t.label),
      }),

    reverseTransferById: (id: string) => undo("transfers", id),

    saveTaxProfile: async (p: TaxProfile) => {
      const body = { ...p, taxable_ordinary_income_usd: decimal(p.taxable_ordinary_income_usd) };
      const mine = [...now().rows.values()].find((r) => r.type === "tax_profile");
      // Always private, whatever the rest of the household shares.
      await (mine ? edit("tax-profiles", mine.id, body) : make("tax-profiles", { ...body, visibility: "private" }));
    },

    /** The screen hands over the whole list; only what differs is sent. */
    saveSavingsGoals: async (goals: SavingsGoal[]) => {
      const kept = new Set(goals.map((g) => g.id));
      for (const g of now().data.savingsGoals) if (!kept.has(g.id)) await remove("savings-goals", g.id, "This goal can't be removed.");
      for (const g of goals) {
        if (now().rows.has(g.id)) await edit("savings-goals", g.id, goalBody(g));
        else await make("savings-goals", { ...goalBody(g), visibility: "household" });
      }
    },

    addNamed: (list: NamedList, name: string) => make(list, { name: name.trim(), visibility: "household" }),
    renameNamed: (list: NamedList, id: string, name: string) => edit(list, id, { name: name.trim() }),
    deleteNamed: (list: NamedList, id: string) => remove(list, id, "This can't be deleted: something still uses it, or used it once."),
    archiveWallet: (id: string, archived: boolean) => edit("wallets", id, { is_archived: archived }),
  };
}
