/**
 * Reconciliation report for a Nomoxcel relay backup file.
 *
 * Reads a backup produced by Settings -> Relay backup -> Export and prints:
 *   1. which relay events (d-tags) are in the file, and whether any shard is missing
 *   2. record counts per type
 *   3. the Summary tab numbers, computed with the app's own code
 *   4. sats per wallet and per fund
 *   5. spend (sale) totals as shown on the Spends tab
 *   6. fingerprints of every record ID, so two systems can be compared exactly
 *
 * Usage (from apps/web/web):
 *   npx vite-node scripts/reconcile-backup.ts <backup.json> [--btc-price 100000] [--ids ids.json]
 *
 * Reads the file locally and prints to stdout. Nothing is sent anywhere.
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { AppDataRecord } from "../src/lib/api";
import {
  fundDisplayName,
  parseRelayData,
  walletDisplayName,
  type Spend,
  type Utxo,
} from "../src/lib/appData";
import { parseRelayBackupFile } from "../src/lib/relayBackup";
import { SHARD_COUNT } from "../src/lib/sharding";
import {
  computeSummaryMetrics,
  DEFAULT_SUMMARY_FILTERS,
  spendableSatsFromUtxos,
} from "../src/lib/summaryFilters";
import { isPendingUtxo } from "../src/lib/transferMath";

const PREFIX = "io.nomoxcel.utxo.";
const SHARDED_TYPES = ["utxos", "purchases", "spends"] as const;

type Args = { file: string; btcPrice: number | null; idsOut: string | null };

function parseArgs(argv: string[]): Args {
  let file: string | null = null;
  let btcPrice: number | null = null;
  let idsOut: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--btc-price") {
      btcPrice = Number(argv[(i += 1)]);
      if (!Number.isFinite(btcPrice) || btcPrice <= 0) fail("--btc-price needs a positive number");
    } else if (arg === "--ids") {
      idsOut = argv[(i += 1)] ?? fail("--ids needs a file path");
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: npx vite-node scripts/reconcile-backup.ts <backup.json> [--btc-price N] [--ids ids.json]",
      );
      process.exit(0);
    } else if (!file) {
      file = arg;
    } else {
      fail(`Unexpected argument: ${arg}`);
    }
  }
  if (!file) fail("Pass the path to a backup .json file.");
  return { file, btcPrice, idsOut };
}

function fail(message: string): never {
  console.error(`Error: ${message}`);
  process.exit(1);
}

const sats = (n: number) => `${n.toLocaleString("en-US")} sats (${(n / 1e8).toFixed(8)} BTC)`;
const usd = (n: number | null) =>
  n == null
    ? "n/a"
    : n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });

function section(title: string) {
  console.log(`\n== ${title} ${"=".repeat(Math.max(0, 60 - title.length))}`);
}

function row(label: string, value: string | number) {
  console.log(`  ${label.padEnd(34)} ${value}`);
}

/** Stable JSON: object keys sorted, so the same record always hashes the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .filter((key) => obj[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(obj[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function fingerprint<T extends { id: string }>(items: T[]) {
  const sorted = [...items].sort((a, b) => a.id.localeCompare(b.id));
  const ids = sorted.map((item) => item.id);
  return {
    ids,
    idHash: sha(ids.join("\n")),
    contentHash: sha(sorted.map(canonical).join("\n")),
    duplicateIds: ids.filter((id, i) => i > 0 && ids[i - 1] === id),
  };
}

// Same formulas as the Spends tab (routes/tabs/SpendsTab.tsx).
function spendProceedsUsd(spend: Spend): number {
  const gross = spend.total_sats * (spend.sell_price_usd / 100_000_000);
  return spend.sale_fees_usd != null ? gross - spend.sale_fees_usd : gross;
}

function spendBasisUsd(spend: Spend): number | null {
  const disposals = spend.utxo_disposals;
  if (!disposals?.length) return null;
  const total = disposals.reduce((sum, d) => sum + (d.cost_basis_usd ?? 0), 0);
  return total > 0 ? total : null;
}

function countList(plaintext: string): string {
  try {
    const payload = JSON.parse(plaintext) as Record<string, unknown>;
    const lists = Object.entries(payload).filter(([, v]) => Array.isArray(v));
    if (lists.length === 0) {
      return "chunk_count" in payload ? `manifest, ${String(payload.chunk_count)} chunk(s)` : "object";
    }
    return lists.map(([k, v]) => `${(v as unknown[]).length} ${k}`).join(", ");
  } catch {
    return "INVALID JSON";
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const text = readFileSync(args.file, "utf8");
  const parsedFile = parseRelayBackupFile(text);
  if (!parsedFile.ok) fail(parsedFile.error);
  const { backup } = parsedFile.parsed;

  const records: AppDataRecord[] = backup.events.map((event) => ({
    event_id: event.d_tag,
    d_tag: event.d_tag,
    ciphertext: "",
    plaintext: event.plaintext,
  }));
  const data = parseRelayData(records);
  const warnings: string[] = [];

  console.log("Nomoxcel backup reconciliation report");
  row("File", args.file);
  row("Exported at", backup.exported_at);
  row("Relay events in file", backup.events.length);

  // 1. Inventory -----------------------------------------------------------
  section("1. Relay events in the file");
  for (const event of backup.events) {
    row(event.d_tag.slice(PREFIX.length), countList(event.plaintext));
  }
  const tags = new Set(backup.events.map((event) => event.d_tag));
  for (const type of SHARDED_TYPES) {
    const present = Array.from({ length: SHARD_COUNT }, (_, i) => tags.has(`${PREFIX}${type}.s.${i}`));
    if (present.some(Boolean) && !present.every(Boolean)) {
      const missing = present.flatMap((ok, i) => (ok ? [] : [`${type}.s.${i}`]));
      warnings.push(
        `Missing shard(s) ${missing.join(", ")}: about 1/${SHARD_COUNT} of your ${type} could be absent from this export.`,
      );
    }
  }
  for (const event of backup.events) {
    try {
      const payload = JSON.parse(event.plaintext) as { chunk_count?: unknown };
      if (typeof payload.chunk_count === "number") {
        for (let i = 0; i < payload.chunk_count; i += 1) {
          if (!tags.has(`${event.d_tag}.${i}`)) warnings.push(`Missing chunk ${event.d_tag}.${i}.`);
        }
      }
    } catch {
      /* reported by the parser below */
    }
  }
  for (const required of ["wallets"]) {
    if (!tags.has(`${PREFIX}${required}`)) warnings.push(`No ${required} event in the file.`);
  }
  if (data.utxos.length === 0) warnings.push("No UTXOs found in the file.");
  // Collapse per-item parser errors ("utxos[12]: ...") into one line with a count.
  const parserErrors = new Map<string, number>();
  for (const error of data.errors) {
    const key = error.replace(/\[\d+\]/, "[n]");
    parserErrors.set(key, (parserErrors.get(key) ?? 0) + 1);
  }
  for (const [error, count] of parserErrors) {
    warnings.push(`App would report: ${error}${count > 1 ? ` (x${count})` : ""}`);
  }

  // 2. Counts ----------------------------------------------------------------
  // "In file" counts every item in the raw events. "Shown in app" is what the
  // app keeps after its own checks (it hides e.g. UTXOs whose purchase group is
  // missing). A gap between the two is worth investigating before migrating.
  // Raw items per type across every event of that type (old single list,
  // old chunks and the newer .s.N shards), compared by ID with what the app shows.
  const rawItems = (type: string, key: string) => {
    const items: { id: string; tag: string; json: string }[] = [];
    for (const event of backup.events) {
      const tag = event.d_tag.slice(PREFIX.length);
      if (tag !== type && !tag.startsWith(`${type}.`)) continue;
      try {
        const list = (JSON.parse(event.plaintext) as Record<string, unknown>)[key];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          const id = (item as { id?: unknown })?.id;
          items.push({ id: typeof id === "string" ? id : "(no id)", tag, json: canonical(item) });
        }
      } catch {
        /* reported by the parser */
      }
    }
    return items;
  };
  const compare = (label: string, type: string, key: string, shown: { id: string }[]) => {
    const raw = rawItems(type, key);
    const shownIds = new Set(shown.map((item) => item.id));
    const uniqueIds = new Set(raw.map((item) => item.id));
    const hidden = [...uniqueIds].filter((id) => !shownIds.has(id));
    const duplicates = raw.length - uniqueIds.size;
    // Duplicated IDs whose copies are not identical (the app keeps the newer split-list copy).
    const byId = new Map<string, Set<string>>();
    for (const item of raw) byId.set(item.id, (byId.get(item.id) ?? new Set()).add(item.json));
    const conflicting = [...byId.entries()].filter(([, copies]) => copies.size > 1).map(([id]) => id);

    let text = `${shown.length}`;
    if (duplicates > 0) text += ` (file has ${raw.length} entries: ${duplicates} are duplicate copies of the same ID)`;
    row(label, text);
    if (hidden.length > 0) {
      warnings.push(`${hidden.length} ${label.toLowerCase()} in the file are hidden by the app's own checks: ${hidden.slice(0, 20).join(", ")}${hidden.length > 20 ? ", ..." : ""}`);
    }
    if (conflicting.length > 0) {
      warnings.push(`${conflicting.length} ${label.toLowerCase()} have duplicate copies that differ; the app uses the newer split-list copy: ${conflicting.slice(0, 20).join(", ")}${conflicting.length > 20 ? ", ..." : ""}`);
    }
  };
  section("2. Record counts");
  const pending = data.utxos.filter(isPendingUtxo);
  compare("UTXOs", "utxos", "utxos", data.utxos);
  if (pending.length) row("  of which not linked to a txid yet", pending.length);
  compare("Purchases", "purchases", "purchases", data.purchases);
  compare("Purchase groups", "purchase_groups", "groups", data.purchaseGroups);
  row("Wallets", `${data.wallets.length} (${data.wallets.filter((w) => w.archived_at).length} archived)`);
  row("Funds", data.funds.length);
  row("Spends", data.spends.length);
  row("Transfers", data.transfers.length);
  row("Savings goals", data.savingsGoals.length);
  row("Tax profile", data.taxProfile ? "present" : "none");
  const intentSpends = data.spends.filter((s) => s.status === "intent").length;
  const openTransfers = data.transfers.filter((t) => t.status !== "committed").length;
  if (intentSpends || openTransfers) {
    warnings.push(
      `${intentSpends} unfinished spend(s) and ${openTransfers} unfinished transfer(s). The app finishes these when it loads, so its numbers can differ slightly until then.`,
    );
  }

  // 3. Summary tab -----------------------------------------------------------
  section("3. Summary tab (all time, no filters)");
  const m = computeSummaryMetrics(
    data.purchases,
    data.utxos,
    DEFAULT_SUMMARY_FILTERS,
    args.btcPrice,
    data.purchaseGroups,
  );
  row("Total holdings (spendable)", sats(m.totalSats));
  row("Gross UTXO amount", sats(data.utxos.reduce((s, u) => s + u.amount_sats, 0)));
  row("Network fees", sats(m.networkFeesSats));
  row("Invested (cost basis)", usd(m.investedUsd));
  row("Average cost per BTC", usd(m.costBasisAvgPerBtc));
  row("Purchase lots in holdings", m.purchaseCount);
  row("All purchases, total sats", sats(data.purchases.reduce((s, p) => s + p.btc_amount_sats, 0)));
  row(
    "All purchases, total USD",
    usd(data.purchases.reduce((s, p) => s + (p.btc_amount_sats / 1e8) * p.btc_price_usd, 0)),
  );
  if (args.btcPrice != null) {
    row("BTC price used", usd(args.btcPrice));
    row("Current value", usd(m.currentValueUsd));
    row("Unrealized P/L", usd(m.unrealizedPlUsd));
  } else {
    row("Current value / P/L", "pass --btc-price to include");
  }

  // 4. Per wallet / fund -----------------------------------------------------
  const groupBy = (key: (u: Utxo) => string) => {
    const map = new Map<string, Utxo[]>();
    for (const utxo of data.utxos) map.set(key(utxo), [...(map.get(key(utxo)) ?? []), utxo]);
    return [...map.entries()].sort((a, b) => spendableSatsFromUtxos(b[1]) - spendableSatsFromUtxos(a[1]));
  };
  section("4a. Holdings by wallet");
  for (const [id, list] of groupBy((u) => u.wallet_id ?? "")) {
    row(walletDisplayName(id || null, data.wallets), `${sats(spendableSatsFromUtxos(list))}, ${list.length} UTXO(s)`);
  }
  section("4b. Holdings by fund");
  for (const [id, list] of groupBy((u) => u.fund_id ?? "")) {
    row(id ? fundDisplayName(id, data.funds) : "(no fund)", `${sats(spendableSatsFromUtxos(list))}, ${list.length} UTXO(s)`);
  }

  // 5. Spends ----------------------------------------------------------------
  section("5. Spends tab totals");
  let proceeds = 0;
  let basis = 0;
  let gain = 0;
  let withBasis = 0;
  for (const spend of data.spends) {
    const p = spendProceedsUsd(spend);
    const b = spendBasisUsd(spend);
    proceeds += p;
    if (b != null) {
      basis += b;
      gain += p - b;
      withBasis += 1;
    }
  }
  row("Sats sold", sats(data.spends.reduce((s, x) => s + x.total_sats, 0)));
  row("Total proceeds", usd(proceeds));
  row("Cost basis of sales", usd(basis));
  row("Total gain / loss", withBasis > 0 ? usd(gain) : "n/a");
  row("Transfer network fees", sats(data.transfers.reduce((s, t) => s + t.network_fees_sats, 0)));

  // 6. Fingerprints ----------------------------------------------------------
  section("6. Fingerprints (ID hash / content hash)");
  const lists = {
    utxos: data.utxos,
    purchases: data.purchases,
    purchase_groups: data.purchaseGroups,
    wallets: data.wallets,
    funds: data.funds,
    spends: data.spends,
    transfers: data.transfers,
    savings_goals: data.savingsGoals,
  };
  const idDump: Record<string, string[]> = {};
  for (const [name, items] of Object.entries(lists)) {
    const fp = fingerprint(items);
    idDump[name] = fp.ids;
    row(name, `${fp.idHash} / ${fp.contentHash}`);
    if (fp.duplicateIds.length) warnings.push(`${name}: duplicate IDs ${fp.duplicateIds.join(", ")}`);
  }
  console.log("  ID hash: same set of IDs. Content hash: every field identical.");
  if (args.idsOut) {
    writeFileSync(args.idsOut, JSON.stringify(idDump, null, 2));
    console.log(`  Wrote sorted ID lists to ${args.idsOut}`);
  }

  // Warnings -----------------------------------------------------------------
  section("Checks");
  if (warnings.length === 0) {
    console.log("  OK: all shards present, no parse errors.");
  } else {
    for (const warning of warnings) console.log(`  WARNING: ${warning}`);
  }
  console.log("");
  process.exitCode = warnings.some((w) => w.startsWith("Missing")) ? 2 : 0;
}

main();
