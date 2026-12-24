/** Watching coins, from the app's calls to a pretend Mempool: a coin moves, and the move is recorded from what was found. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approval, noChoices, settle } from "../src/lib/server/catchup";
import { makeChanges, type Changes } from "../src/lib/server/changes";
import { loadRecords, type Loaded, type Sender } from "../src/lib/server/records";
import { makeWatch, movesOf, news, type Watching } from "../src/lib/server/watch";
import { startServer, type TestServer } from "./server";

const [BUY, MOVE] = ["5a".repeat(32), "6b".repeat(32)];
const [FROM, TO] = ["bc1qmadeup0address", "bc1qmadeup0another"];
const out = (address: string, value: number) => ({ scriptpubkey_address: address, value });
const status = () => ({ confirmed: true, block_height: 800_000, block_time: Math.floor(Date.now() / 1000) });
type Tx = { txid: string; vin: { txid: string; vout: number; prevout: ReturnType<typeof out> }[]; vout: ReturnType<typeof out>[]; status: ReturnType<typeof status> };
let txs: Tx[] = [{ txid: BUY, vin: [], vout: [out("bc1qexchange", 9), out(FROM, 5000)], status: status() }];
let mempool: Server;
let server: TestServer;
let send: Sender;
let now: Loaded;
let changes: Changes;
let watching: Watching;
const did = async (work: Promise<unknown>) => { await work; now = await loadRecords(send, "home"); };
const checked = async () => {
  for (let i = 0; i < 100; i++) {
    const w = await watching.get();
    if (!w.checking) return w;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("it is still checking");
};

beforeAll(async () => {
  mempool = createServer((req, res) => {
    const at = /\/address\/([^/?]+)/.exec(req.url!)?.[1];
    const id = /\/tx\/([0-9a-f]+)$/.exec(req.url!)?.[1];
    const list = txs.filter((t) => [...t.vout, ...t.vin.map((i) => i.prevout)].some((o) => o.scriptpubkey_address === at));
    const body = req.url!.endsWith("/blocks") ? [{ timestamp: Math.floor(Date.now() / 1000) }] : at ? (req.url!.includes("/txs") ? list : { chain_stats: { tx_count: list.length }, mempool_stats: { tx_count: 0 } }) : txs.find((t) => t.txid === id);
    res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" }).end(JSON.stringify(body ?? null));
  });
  await new Promise<void>((r) => mempool.listen(0, "127.0.0.1", r));
  server = await startServer({ golden: false, env: { NOMOXCEL_BTC_PRICE: "off", NOMOXCEL_MEMPOOL_URL: `http://127.0.0.1:${(mempool.address() as AddressInfo).port}`, NOMOXCEL_OUTBOUND_ALLOW: "127.0.0.1" } });
  send = await server.signIn();
  changes = makeChanges(send, "home", () => now);
  watching = makeWatch(send, "home");
  await did(Promise.resolve());
  await did(changes.addNamed("wallets", "Old"));
  await did(changes.addNamed("wallets", "New"));
  await did(changes.addPurchase({ exchange: "Exchange 1", purchaseDate: "2020-02-01", btcAmountSats: 5000, btcPriceUsd: 9000 }));
  await did(changes.assignPurchasesToUtxo({ allocations: [{ purchaseId: now.data.purchases[0]!.id, sats: 5000 }], amountReceivedSats: 5000, feesSats: 0, walletId: now.data.wallets.find((w) => w.name === "Old")!.id, address: FROM }));
});
afterAll(() => {
  server?.stop();
  mempool?.close();
});

it("a coin is watched, moves, and is recorded from what was found", async () => {
  expect((await watching.get()).on).toBe(false);
  await watching.turn(true);
  const coin = now.data.utxos[0]!.id;
  let w = await checked();
  expect([w.trouble, w.coins.map((m) => [m.utxo_id, m.state])]).toEqual([null, [[coin, "ok"]]]);
  expect(news(w)).toContain("first check");
  await watching.reviewed();

  txs = [{ txid: MOVE, vin: [{ txid: BUY, vout: 1, prevout: out(FROM, 5000) }], vout: [out(TO, 4900)], status: status() }, ...txs];
  await watching.checkNow();
  w = await checked();
  expect(news(w)).toBe("1 coin has moved and isn't recorded yet.");
  expect(movesOf(w.coins)).toMatchObject([{ txid: MOVE, confirmed: true }]);

  const { move } = await watching.move(MOVE);
  const wallets = new Set(now.data.wallets.map((x) => x.id));
  expect(settle(move!, noChoices, now.data.utxos, wallets).todo).toHaveLength(1);
  const to = now.data.wallets.find((x) => x.name === "New")!.id;
  const ready = approval(move!, settle(move!, { ...noChoices, wallets: { 0: to } }, now.data.utxos, wallets));
  await did(changes.approveMove(ready!));
  expect(now.data.utxos).toMatchObject([{ address: TO, amount_sats: 4900, wallet_id: to, txid: MOVE }]);
  w = await watching.get();
  expect([w.coins, news(w)]).toEqual([[], null]);

  await watching.turn(false);
  expect(await watching.get()).toMatchObject({ on: false, checked_utc: null });
  expect(await watching.channels()).toEqual([]);
});
