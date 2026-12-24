/** The import report in words (SCHEMA §8.6 and §8.7). */
import type { Figure, ImportReport, Totals } from "../lib/server/session";

type Entry = { entry?: string; part?: string; reason?: string; field?: string; written_as?: string };
const LISTS: Record<string, string> = {
  utxos: "coin", purchases: "purchase", purchase_groups: "purchase group", wallets: "wallet", funds: "fund", spends: "sale", transfers: "move", savings_goals: "savings goal",
};
export const TITLES: Record<string, string> = {
  problems: "Must be put right first",
  not_shown: "Left out, because the old app doesn't show them either",
  dangling_refs: "Name something that isn't in the zip",
  groups_without_allocations: "Older groups, where every purchase in them counts in full",
  purchases_used_elsewhere: "Purchases with sats used up in ways no lot shows",
  spent_but_still_listed: "Coins already sold, though the old app still lists them",
  accepted_missing: "Missing parts you chose to go on without",
  kept_times: "Dates and times kept exactly as they were",
  unknown_fields: "Extra details kept as they were",
  changed_since_import: "Changed in the old app since the last import, and left as they are here",
};
export const REASONS: Record<string, string> = {
  missing_part: "is missing from the zip",
  looks_like_a_private_key: "has text in it that looks like a private key. Take it out in the old app, then export again",
  unfinished_operation: "is a sale or move the old app never finished. Open the old app and refresh it, then export again",
  already_exists: "is already here, made by hand",
  repeated_id: "appears more than once",
  same_outpoint: "has the same transaction id and output as another coin",
  purchase_over_assigned: "has more sats assigned than were bought",
  changed_since_import: "changed in the old app since the last import",
  not_read: "couldn't be read",
  broken: "couldn't be read",
  deleted: "was deleted",
  unknown_version: "was written by a newer app",
  unknown_purchase: "names a purchase that isn't there",
  unknown_group: "names a purchase group that isn't there",
  shared_group: "shares its purchases with another coin",
};

const LISTED = "io.nomoxcel.utxo.";
/** A part of the export by its name on the relay: `io.nomoxcel.utxo.purchases.s.2` is "purchases, part 2". */
export const partName = (part: string) => part.replace(LISTED, "").replace(/_/g, " ").replace(/(?:\.s)?\.(\d+)$/, ", part $1");

const words = (code: string) => code.replace(/_/g, " ");
function line({ entry, part, reason, field, written_as }: Entry, problem: boolean): string {
  const at = /^(\w+) #(\d+)$/.exec(entry ?? "");
  const what = part ? partName(part) : at ? `${LISTS[at[1]!] ?? words(at[1]!)} ${at[2]} in the zip` : words(entry ?? "");
  const unread = `has a ${words(field ?? "")} that can't be read.${written_as ? ` It is written like ${written_as}` : ""}`;
  const why = reason ? (REASONS[reason] ?? words(reason)) : !field ? "" : problem ? unread : `(${words(field)})`;
  return `${what} ${why}`.trim();
}

export function looks(report: ImportReport): { kind: string; title: string; lines: string[]; blocks: boolean }[] {
  return Object.entries(report.needs_look)
    .filter((x): x is [string, Entry[]] => Array.isArray(x[1]) && x[1].length > 0)
    .map(([kind, list]) => ({ kind, title: TITLES[kind] ?? words(kind), lines: list.map((e) => line(e, kind === "problems")), blocks: kind === "problems" }))
    .sort((a, b) => Number(b.blocks) - Number(a.blocks));
}

/** The parts a refused import could go on without, when nothing else is wrong. */
export function missingParts(report: ImportReport): string[] {
  const problems = (report.needs_look.problems ?? []) as Entry[];
  return problems.every((p) => p.reason === "missing_part") ? problems.map((p) => p.part!) : [];
}

const FIGURES: [string, string, boolean][] = [
  ["utxo_count", "Coins", false],
  ["held_sats", "Sats held", false],
  ["total_sats", "Sats held, less their fees (the old app's Spendable)", false],
  ["network_fee_sats", "Network fees, in sats", false],
  ["purchase_count", "Purchases behind them", false],
  ["invested_usd", "Invested", true],
  ["basis_usd_per_btc", "Average price per BTC", true],
];
const PURCHASES: [string, string, boolean][] = [
  ["count", "Purchases", false],
  ["bought_sats", "Sats bought", false],
  ["unassigned_sats", "Sats not assigned yet", false],
  ["sats_in_lots", "Sats in coins and sales", false],
];
const SALES: [string, string, boolean][] = [
  ["count", "Sales", false],
  ["sold_sats", "Sats sold", false],
  ["basis_usd", "Cost basis of what was sold", true],
];

export type TotalRow = { key: string; label: string; heading: boolean; dollars: boolean; zip: unknown; rows: unknown; same: boolean };

export function importRows(totals: Totals): TotalRow[] {
  const out: TotalRow[] = [];
  const differs = new Set(totals.differ ?? []);
  const part = (at: string, title: string, figures: Record<string, unknown> | undefined, names: [string, string, boolean][]) => {
    if (!figures) return;
    out.push({ key: at, label: title, heading: true, dollars: false, zip: null, rows: null, same: true });
    for (const [k, label, dollars] of names) {
      if (!(k in figures)) continue;
      const f = figures[k] as Figure | null;
      out.push({ key: `${at}.${k}`, label, heading: false, dollars, zip: f?.zip ?? null, rows: f?.rows ?? null, same: !differs.has(`${at}.${k}`) });
    }
  };
  part("overall", "Everything", totals.overall, FIGURES);
  const each = (at: string, kind: string, list: Totals["by_wallet"]) =>
    (list ?? []).forEach((x, i) => {
      const none = x.name == null && i === list!.length - 1;
      // "No wallet" is only worth a row when something is in it.
      if (none && Number(x.utxo_count?.zip ?? 0) === 0 && Number(x.utxo_count?.rows ?? 0) === 0) return;
      part(none ? `${at} none` : `${at} #${i + 1}`, none ? `No ${kind}` : `${kind[0]!.toUpperCase()}${kind.slice(1)}: ${String(x.name)}`, x, FIGURES);
    });
  each("by_wallet", "wallet", totals.by_wallet);
  each("by_fund", "fund", totals.by_fund);
  part("purchases", "Purchases", totals.purchases, PURCHASES);
  part("sales", "Sales", totals.sales, SALES);
  return out;
}
