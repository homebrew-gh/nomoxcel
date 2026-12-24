/** What the new screens say: names of coins, prices, and the import report in words. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { buildProvenanceGraph } from "../src/lib/provenanceGraph";
import { loadRecords, type Loaded } from "../src/lib/server/records";
import type { ImportReport } from "../src/lib/server/session";
import { importRows, looks, missingParts, partName, REASONS, TITLES } from "../src/server/importReport";
import { GOLDEN, ROOT, startServer, type TestServer } from "./server";

afterEach(() => vi.unstubAllGlobals());

describe("prices", () => {
  const answer = (body: unknown) => {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(String(url));
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    return asked;
  };

  it("today's price is a number for the screens", async () => {
    const asked = answer({ usd: "61234.56", as_of_utc: "2026-01-02T03:04:05Z", source: "mempool" });
    expect(await api.btcPrice()).toEqual({ usd: 61234.56 });
    expect(asked).toEqual(["/api/v1/btc/price"]);
  });

  it("the history starts on the day asked for, in UTC", async () => {
    const asked = answer({ days: [{ date: "2024-02-29", usd: "61000.5" }, { date: "2024-03-01", usd: "62000" }] });
    expect(await api.btcHistory(Date.parse("2024-02-29T23:59:00Z"))).toEqual({
      points: [
        { timestamp_millis: Date.parse("2024-02-29T00:00:00Z"), price_usd_per_btc: 61000.5 },
        { timestamp_millis: Date.parse("2024-03-01T00:00:00Z"), price_usd_per_btc: 62000 },
      ],
    });
    expect(asked).toEqual(["/api/v1/btc/history?from=2024-02-29"]);
  });

});

describe("on made-up records", () => {
  let server: TestServer;
  let now: Loaded;
  let report: ImportReport;
  beforeAll(async () => {
    server = await startServer({ golden: false });
    const owner = await server.signIn();
    const zip = new Blob([new Uint8Array(readFileSync(GOLDEN))]);
    report = await owner("/households/home/import/export-zip?dry_run=true", { raw: zip });
    await owner("/households/home/import/export-zip?dry_run=false", { raw: zip });
    now = await loadRecords(owner, "home");
  });
  afterAll(() => server.stop());

  it("the provenance picture names coins by transaction, never by the server's own ids", () => {
    const { data } = now;
    const focus = data.transfers.map((t) => t.destination.utxo_id);
    expect(focus.length).toBeGreaterThan(0);
    const named = new Set<string>();
    for (const focusUtxoId of focus) {
      const graph = buildProvenanceGraph({ focusUtxoId, purchases: data.purchases, groups: data.purchaseGroups, utxos: data.utxos, transfers: data.transfers, spends: data.spends, wallets: data.wallets });
      for (const node of graph.nodes.filter((n) => n.kind === "utxo")) {
        expect(`${node.label} ${node.subtitle}`).not.toContain(node.utxoId!.slice(0, 12));
        expect(node.subtitle).toMatch(/^([0-9a-f]{64}#\d+|No transaction id)$/);
        named.add(node.subtitle.slice(0, 3));
      }
    }
    // Both kinds are in the made-up records, so both were looked at.
    expect(named.size).toBeGreaterThan(1);
  });

  it("the report's totals read as a table, all alike", () => {
    const rows = importRows(report.totals!);
    expect(rows.filter((r) => r.heading).map((r) => r.label).slice(0, 1)).toEqual(["Everything"]);
    expect(rows.filter((r) => r.heading).length).toBe(1 + now.data.wallets.length + now.data.funds.length + 2 + rows.filter((r) => /^No (wallet|fund)$/.test(r.label)).length);
    expect(rows.every((r) => r.same)).toBe(true);
    const held = rows.find((r) => r.key === "overall.held_sats")!;
    expect(held.zip).toBe(now.data.utxos.reduce((sum, u) => sum + u.amount_sats, 0));
    expect(held.rows).toBe(held.zip);
  });

  it("has nothing to look at when nothing is wrong", () => {
    expect(looks(report)).toEqual([]);
  });
});

describe("a report with something wrong", () => {
  const report = (needs_look: Record<string, unknown>, totals: ImportReport["totals"] = null) => ({ status: "refused", dry_run: true, types: {}, needs_look, totals }) as unknown as ImportReport;

  it("offers to go on only when missing parts are the only problem", () => {
    const gap = { part: "io.nomoxcel.utxo.purchases.s.2", reason: "missing_part" };
    expect(missingParts(report({ problems: [gap] }))).toEqual([gap.part]);
    expect(missingParts(report({ problems: [gap, { entry: "utxos #1", reason: "repeated_id" }] }))).toEqual([]);
    expect(missingParts(report({}))).toEqual([]);
    expect(partName(gap.part)).toBe("purchases, part 2");
    expect(partName("io.nomoxcel.utxo.purchase_groups.3")).toBe("purchase groups, part 3");
    expect(partName("io.nomoxcel.utxo.funds")).toBe("funds");
  });

  it("puts problems first and says what each is", () => {
    const r = looks(report({ kept_times: [{ entry: "spends #3", field: "spend_date" }], problems: [{ entry: "utxos #4", reason: "looks_like_a_private_key" }], not_shown: [] }));
    expect(r.map((x) => [x.kind, x.blocks])).toEqual([["problems", true], ["kept_times", false]]);
    expect(r[0]!.lines[0]).toMatch(/^coin 4 in the zip has text in it that looks like a private key/);
    expect(r[1]!.lines).toEqual(["sale 3 in the zip (spend date)"]);
  });

  it("has words for everything the importer can report", () => {
    const rust = ["mod", "map", "shown"].map((f) => readFileSync(join(ROOT, `src/import/${f}.rs`), "utf8")).join("\n");
    const lists = [.../pub const LOOKS[^;]*;/s.exec(rust)![0].matchAll(/"(\w+)"/g)].map((m) => m[1]!);
    const reasons = new Set([...rust.matchAll(/"reason": "(\w+)"|(?:\*h = |, )Some\("(\w+)"\)|^ +Some\("(\w+)"\)$/gm)].map((m) => (m[1] ?? m[2] ?? m[3])!));
    expect(lists.length).toBe(10);
    expect(reasons.size).toBeGreaterThan(12);
    for (const list of lists) expect(TITLES[list], list).toBeTruthy();
    for (const reason of reasons) expect(REASONS[reason], reason).toBeTruthy();
  });

  it("says how an unreadable field is written, without what it says", () => {
    const r = looks(report({ problems: [{ entry: "purchases #2", field: "purchase_date", written_as: "99.99.9999" }, { entry: "tax_profile", reason: "already_exists" }] }));
    expect(r[0]!.lines).toEqual([
      "purchase 2 in the zip has a purchase date that can't be read. It is written like 99.99.9999",
      "tax profile is already here, made by hand",
    ]);
  });

  it("marks the figure that differs, and no other", () => {
    const f = (zip: unknown, rows: unknown) => ({ zip, rows });
    const totals = { status: "differ", differ: ["by_wallet #1.held_sats"], overall: { held_sats: f(5, 5) }, by_wallet: [{ name: "A", held_sats: f(5, 4) }, { name: null, utxo_count: f(0, 0) }] } as unknown as ImportReport["totals"];
    expect(importRows(totals!).filter((r) => !r.same).map((r) => [r.key, r.zip, r.rows])).toEqual([["by_wallet #1.held_sats", 5, 4]]);
    expect(importRows(totals!).some((r) => r.label === "No wallet")).toBe(false);
  });
});
