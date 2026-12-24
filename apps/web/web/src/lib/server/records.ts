/**
 * The household's records, read from NoMoXcel's own server and put in the shapes the screens
 * already draw (`appData.ts`). Nothing here decides what is stored: the server does.
 */
import type {
  Fund,
  HouseholdRecords,
  Purchase,
  PurchaseAllocation,
  PurchaseGroup,
  SavingsGoal,
  Spend,
  SpendSourceSnapshot,
  TaxProfile,
  Transfer,
  TransferDestination,
  Utxo,
  Wallet,
} from "../appData";
import { syncAllPurchaseGroupIds } from "../purchaseAllocations";
import type { Send } from "./http";

export type Row = { id: string; version: number; updated_utc: string; created_utc: string; external_id: string | null } & Record<string, unknown>;
export type Sender = <T>(path: string, opts?: Send) => Promise<T>;

/** A coin that was sold or moved on, kept so that its transaction id can still be added. */
export type GoneCoin = Utxo & { status: "spent" | "moved" };

export type Loaded = {
  data: HouseholdRecords;
  /** Every row as the server sent it, by id: an edit needs its version. */
  rows: Map<string, Row>;
  gone: GoneCoin[];
};

/** The lists the screens need, as they are named in the address. */
const LISTS = [
  "wallets", "funds", "purchases", "purchase-groups", "allocations", "utxos", "spends", "spend-inputs", "spend-lots",
  "transfers", "transfer-inputs", "transfer-outputs", "savings-goals", "tax-profiles",
] as const;
type List = (typeof LISTS)[number];

async function whole(send: Sender, slug: string, list: List): Promise<Row[]> {
  const rows: Row[] = [];
  for (let cursor: string | null = null; ; ) {
    const q = new URLSearchParams({ limit: "200", include_archived: "true" });
    if (cursor) q.set("cursor", cursor);
    const page: Record<string, unknown> = await send(`/households/${encodeURIComponent(slug)}/${list}?${q}`);
    rows.push(...(page[list.replace("-", "_")] as Row[]));
    cursor = (page.next_cursor as string | null) ?? null;
    if (!cursor) return rows;
  }
}

export async function loadRecords(send: Sender, slug: string): Promise<Loaded> {
  const lists = await Promise.all(LISTS.map((l) => whole(send, slug, l)));
  return toScreens(Object.fromEntries(LISTS.map((l, i) => [l, lists[i]!])) as Record<List, Row[]>);
}

type Snapshot = {
  utxo: Record<string, unknown>;
  wallet_name: string | null;
  group?: { name: string } | null;
  lots: { purchase_id: string | null; acquired_date: string | null; sats: number; fees_sats: number; basis_usd: string }[];
};

const text = (v: unknown) => (typeof v === "string" ? v : null);
const count = (v: unknown) => (typeof v === "number" ? v : null);
/** Dollars come as text, so that nothing is rounded on the way. The screens' previews count in numbers. */
const dollars = (v: unknown) => (typeof v === "string" ? Number(v) : null);
const midnight = (v: unknown) => (typeof v === "string" ? `${v}T00:00:00.000Z` : null);

function toUtxo(row: Record<string, unknown>): Utxo {
  return {
    id: String(row.id),
    txid: text(row.txid) ?? "pending",
    vout: row.txid ? (count(row.vout) ?? 0) : 0,
    amount_sats: count(row.amount_sats) ?? 0,
    label: text(row.label),
    block_height: count(row.block_height),
    derivation_hint: text(row.derivation_hint),
    wallet_id: text(row.wallet_id),
    address: text(row.address),
    cost_basis_usd: dollars(row.cost_basis_usd_per_btc),
    fees_sats: count(row.fees_sats),
    group_id: text(row.purchase_group_id),
    received_at: midnight(row.received_date),
    fund_id: text(row.fund_id),
  };
}

function groupBy(rows: Row[], key: string): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const row of rows) {
    const k = String(row[key]);
    out.set(k, [...(out.get(k) ?? []), row]);
  }
  for (const list of out.values()) list.sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
  return out;
}

const latest = (rows: Row[]) => rows.reduce<string | null>((l, r) => (l && l > r.updated_utc ? l : r.updated_utc), null);

export function toScreens(lists: Record<List, Row[]>): Loaded {
  const rows = new Map<string, Row>();
  for (const list of Object.values(lists)) for (const row of list) rows.set(row.id, row);

  const wallets: Wallet[] = lists.wallets.map((w) => ({ id: w.id, name: String(w.name), created_at: w.created_utc, archived_at: w.is_archived ? (text(w.archived_utc) ?? w.updated_utc) : null }));
  const funds: Fund[] = lists.funds.map((f) => ({ id: f.id, name: String(f.name), created_at: f.created_utc }));

  const allocations = groupBy(lists.allocations, "purchase_group_id");
  const purchaseGroups: PurchaseGroup[] = lists["purchase-groups"].map((g) => {
    const its = (allocations.get(g.id) ?? []).map(
      (a): PurchaseAllocation => ({
        purchase_id: text(a.purchase_id),
        sats: count(a.sats) ?? 0,
        fees_sats: count(a.fees_sats) ?? 0,
        acquired_at: midnight(a.acquired_date),
        basis_usd_total: dollars(a.basis_usd_total),
        is_fallback: a.is_fallback === true,
      }),
    );
    return { id: g.id, name: String(g.name), purchase_ids: [...new Set(its.map((a) => a.purchase_id).filter((id): id is string => !!id))], allocations: its, created_at: g.created_utc };
  });

  const purchases: Purchase[] = syncAllPurchaseGroupIds(
    lists.purchases.map((p) => ({
      id: p.id,
      exchange: String(p.exchange),
      purchase_date: midnight(p.purchase_date) ?? "",
      btc_amount_sats: count(p.amount_sats) ?? 0,
      btc_price_usd: dollars(p.price_usd_per_btc) ?? 0,
      reference_number: text(p.reference_number),
      group_id: null,
      used_elsewhere_sats: count(p.used_elsewhere_sats) ?? 0,
    })),
    purchaseGroups,
  );

  const utxos = lists.utxos.filter((u) => u.status === "held").map(toUtxo);
  const gone = lists.utxos.filter((u) => u.status !== "held").map((u) => ({ ...toUtxo(u), status: u.status as GoneCoin["status"] }));

  /** A coin as a sale or a move found it, with the transaction id it has by now. */
  const asItWas = (line: Row): { utxo: Utxo; snapshot: Snapshot | null } => {
    const snapshot = (line.snapshot as Snapshot | undefined) ?? null;
    const id = text(line.utxo_id) ?? "";
    const live = rows.get(id);
    const was = toUtxo({ ...(snapshot?.utxo ?? { amount_sats: line.amount_sats ?? line.sats_disposed }), id });
    return { utxo: live ? { ...was, txid: text(live.txid) ?? "pending", vout: live.txid ? (count(live.vout) ?? 0) : 0 } : was, snapshot };
  };
  const lotsOf = (snapshot: Snapshot | null) =>
    (snapshot?.lots ?? []).map((l) => ({
      purchase_id: l.purchase_id,
      sats: l.sats,
      fees_sats: l.fees_sats,
      acquired_at: midnight(l.acquired_date),
      basis_usd_total: l.purchase_id ? null : dollars(l.basis_usd),
      is_fallback: !l.purchase_id,
    }));

  const inputs = groupBy(lists["spend-inputs"], "spend_id");
  const lots = groupBy(lists["spend-lots"], "spend_input_id");
  const spends: Spend[] = lists.spends.map((s) => {
    const its = inputs.get(s.id) ?? [];
    const known = its.length > 0 && its.every((i) => count(i.sats_disposed) != null);
    return {
      id: s.id,
      status: "committed",
      revision: 1,
      utxo_ids: its.map((i) => text(i.utxo_id)).filter((id): id is string => !!id),
      total_sats: count(s.total_sats) ?? 0,
      sell_price_usd: dollars(s.sell_price_usd_per_btc) ?? 0,
      exchange_vendor: String(s.exchange_vendor ?? ""),
      reference_number: text(s.reference_number),
      spend_date: midnight(s.spend_date),
      sale_fees_usd: dollars(s.sale_fees_usd),
      memo: text(s.memo),
      // An old sale that only named its coins says so little that the screens treat it as such.
      utxo_disposals: known
        ? its.map((i) => {
            const mine = (lots.get(i.id) ?? []).map((l) => ({
              purchase_id: text(l.purchase_id),
              acquired_at: midnight(l.acquired_date),
              sats_disposed: count(l.sats) ?? 0,
              basis_usd: dollars(l.basis_usd) ?? 0,
              is_fallback: l.is_fallback === true,
            }));
            return { utxo_id: text(i.utxo_id) ?? "", sats_disposed: count(i.sats_disposed) ?? 0, cost_basis_usd: dollars(i.basis_usd), lots: mine.length ? mine : null };
          })
        : null,
      source_snapshots: its.map((i): SpendSourceSnapshot => {
        const { utxo, snapshot } = asItWas(i);
        const its = lotsOf(snapshot);
        return {
          utxo,
          group_snapshot: its.length
            ? { id: utxo.group_id ?? `none:${i.id}`, name: snapshot?.group?.name ?? "Assigned", purchase_ids: its.map((l) => l.purchase_id).filter((id): id is string => !!id), allocations: its }
            : null,
        };
      }),
    };
  });

  const sources = groupBy(lists["transfer-inputs"], "transfer_id");
  const outputs = groupBy(lists["transfer-outputs"], "transfer_id");
  const transfers: Transfer[] = lists.transfers.map((t) => {
    const output = (role: string): TransferDestination | null => {
      const line = (outputs.get(t.id) ?? []).find((o) => o.role === role);
      if (!line) return null;
      const { utxo, snapshot } = asItWas(line);
      return {
        utxo_id: utxo.id, txid: utxo.txid, vout: utxo.vout, address: utxo.address, wallet_id: utxo.wallet_id, wallet_name: text(line.wallet_name),
        fund_id: utxo.fund_id, amount_sats: count(line.amount_sats) ?? 0, group_id: utxo.group_id ?? `none:${line.id}`, label: utxo.label, allocations: lotsOf(snapshot),
      };
    };
    return {
      id: t.id,
      operation_id: t.id,
      status: "committed",
      revision: 1,
      transfer_date: midnight(t.transfer_date) ?? "",
      label: text(t.label),
      network_fees_sats: count(t.network_fees_sats) ?? 0,
      sources: (sources.get(t.id) ?? []).map((line) => {
        const { utxo, snapshot } = asItWas(line);
        return {
          utxo_id: utxo.id, txid: utxo.txid, vout: utxo.vout, address: utxo.address, wallet_id: utxo.wallet_id, wallet_name: text(line.wallet_name),
          amount_sats: count(line.amount_sats) ?? 0, group_id: utxo.group_id, cost_basis_usd: utxo.cost_basis_usd, received_at: utxo.received_at,
          fund_id: utxo.fund_id, label: utxo.label, allocations: lotsOf(snapshot),
        };
      }),
      destination: output("destination") ?? { utxo_id: "", txid: "pending", vout: 0, amount_sats: 0, group_id: `none:${t.id}`, allocations: [] },
      change: output("change"),
    };
  });

  const savingsGoals: SavingsGoal[] = lists["savings-goals"].map((g) => ({
    id: g.id,
    name: String(g.name),
    scope: g.scope as SavingsGoal["scope"],
    fund_id: text(g.fund_id),
    wallet_id: text(g.wallet_id),
    target_unit: g.target_unit as SavingsGoal["target_unit"],
    target_value: dollars(g.target_value) ?? 0,
    created_at: g.created_utc,
  }));
  const tax = lists["tax-profiles"][0];
  const taxProfile: TaxProfile | null = tax
    ? {
        filing_status: tax.filing_status as TaxProfile["filing_status"],
        taxable_ordinary_income_usd: dollars(tax.taxable_ordinary_income_usd) ?? 0,
        state: String(tax.state ?? ""),
        tax_rules_year: count(tax.tax_rules_year) ?? 0,
        state_cap_gains_rate_pct: count(tax.state_cap_gains_rate_pct),
        state_rate_label: text(tax.state_rate_label),
        local_cap_gains_rate_pct: count(tax.local_cap_gains_rate_pct),
        local_rate_label: text(tax.local_rate_label),
        rate_notes: text(tax.rate_notes),
        apply_md_cap_gains_surtax: tax.apply_md_cap_gains_surtax !== false,
      }
    : null;

  return {
    rows,
    gone,
    data: {
      purchases, purchasesUpdatedAt: latest(lists.purchases),
      utxos, utxosUpdatedAt: latest(lists.utxos),
      wallets, funds, purchaseGroups,
      spends, spendsUpdatedAt: latest(lists.spends),
      transfers, transfersUpdatedAt: latest(lists.transfers),
      taxProfile, taxProfileUpdatedAt: tax?.updated_utc ?? null,
      savingsGoals, savingsGoalsUpdatedAt: latest(lists["savings-goals"]),
      
    },
  };
}
