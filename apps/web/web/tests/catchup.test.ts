/** Catching up after moves, from the app's calls to a pretend Mempool. The key is a published test key. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approval, makeCatchUp, noChoices, settle, type CatchUp } from "../src/lib/server/catchup";
import { makeChanges, type Changes } from "../src/lib/server/changes";
import { loadRecords, type Loaded, type Sender } from "../src/lib/server/records";
import { PASSWORD, startServer, type TestServer } from "./server";

const KEY = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
const [BUY, MOVE] = ["5a".repeat(32), "6b".repeat(32)];
const FROM = "bc1qmadeup0address";
type Tx = { vin: { prevout: { scriptpubkey_address: string } }[]; vout: { scriptpubkey_address: string }[]; txid: string };
let txs: Tx[] = [];
let mempool: Server;
let server: TestServer;
let send: Sender;
let now: Loaded;
let changes: Changes;
let catchUp: CatchUp;
const did = async (work: Promise<unknown>) => { await work; now = await loadRecords(send, "home"); };

beforeAll(async () => {
  mempool = createServer((req, res) => {
    const at = /\/address\/([^/]+)\/txs/.exec(req.url!)?.[1];
    const id = /\/tx\/([0-9a-f]+)$/.exec(req.url!)?.[1];
    const body = at ? (req.url!.includes("after_txid") ? [] : txs.filter((t) => [...t.vout, ...t.vin.map((i) => i.prevout)].some((o) => o.scriptpubkey_address === at))) : txs.find((t) => t.txid === id);
    res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" }).end(JSON.stringify(body ?? null));
  });
  await new Promise<void>((r) => mempool.listen(0, "127.0.0.1", r));
  server = await startServer({ golden: false, env: { NOMOXCEL_BTC_PRICE: "off", NOMOXCEL_MEMPOOL_URL: `http://127.0.0.1:${(mempool.address() as AddressInfo).port}`, NOMOXCEL_OUTBOUND_ALLOW: "127.0.0.1" } });
  send = await server.signIn();
  changes = makeChanges(send, "home", () => now);
  catchUp = makeCatchUp(send, "home");
  await did(Promise.resolve());
  await did(changes.addNamed("wallets", "Old"));
  await did(changes.addNamed("wallets", "New"));
  await did(changes.addPurchase({ exchange: "Exchange 1", purchaseDate: "2020-02-01", btcAmountSats: 5000, btcPriceUsd: 9000 }));
  await did(changes.assignPurchasesToUtxo({ allocations: [{ purchaseId: now.data.purchases[0]!.id, sats: 5000 }], amountReceivedSats: 4900, feesSats: 100, walletId: now.data.wallets.find((w) => w.name === "Old")!.id, address: FROM }));
});
afterAll(() => {
  server?.stop();
  mempool?.close();
});

it("a wallet is added, a move found, its amount corrected, and the move recorded and undone", async () => {
  const vault = now.data.wallets.find((w) => w.name === "New")!.id;
  expect((await catchUp.look(true)).status).toBe("no_setup");
  expect((await catchUp.previewSetup(vault, "words that are no key", null)).status).toBe("not_recognized");
  const seen = await catchUp.previewSetup(vault, KEY, null);
  expect([seen.status, seen.kind, seen.receive?.length]).toEqual(["ok", "single key", 3]);
  await expect(changes.saveSetup(vault, KEY, null, "wrong")).rejects.toThrow("That password is not right.");
  await did(changes.saveSetup(vault, KEY, null, PASSWORD));
  const setups = await catchUp.setups();
  expect(setups).toMatchObject([{ wallet_id: vault, kind: "single key", readable: true }]);
  expect(JSON.stringify([setups, [...now.rows.values()]])).not.toContain("zpub");

  const to = (address: string, value: number) => ({ scriptpubkey_address: address, value });
  const status = { confirmed: true, block_height: 800_000, block_time: 1_767_225_600 };
  txs = [{ txid: MOVE, vin: [{ txid: BUY, vout: 1, prevout: to(FROM, 4800) }], vout: [to(seen.receive![0]!, 4700)], status } as unknown as Tx];
  const open = new Set(now.data.wallets.map((w) => w.id));
  let look = await catchUp.look(true);
  let s = settle(look.moves[0]!, noChoices, now.data.utxos, open);
  expect([look.status, look.moves.length, approval(look.moves[0]!, s), s.wrongAmounts.map((w) => w.sats)]).toEqual(["ok", 1, null, [4800]]);
  await expect(changes.correctAmount(now.data.utxos[0]!.id, 5001)).rejects.toThrow(/more than was taken/);
  await did(changes.correctAmount(now.data.utxos[0]!.id, 4800));
  expect(now.data.utxos[0]).toMatchObject({ amount_sats: 4800, fees_sats: 200 });

  look = await catchUp.look(false);
  s = settle(look.moves[0]!, noChoices, now.data.utxos, open);
  await did(changes.approveMove(approval(look.moves[0]!, s)!));
  expect(now.data.utxos).toMatchObject([{ txid: MOVE, vout: 0, amount_sats: 4700, wallet_id: vault, address: seen.receive![0] }]);
  expect(now.gone).toMatchObject([{ txid: BUY, vout: 1, status: "moved" }]);
  expect((await catchUp.look(false)).moves).toEqual([]);

  await did(changes.reverseTransferById(now.data.transfers[0]!.id));
  expect(now.data.utxos).toMatchObject([{ txid: BUY, amount_sats: 4800 }]);
  expect((await catchUp.look(false)).moves).toHaveLength(1);
  // The coin turns out to be two.
  const [one] = now.data.utxos;
  await expect(changes.splitCoin(one!.id, [{ amountSats: 4000, address: null }, { amountSats: 800, address: null }])).rejects.toThrow(/transaction id/);
  await did(changes.linkUtxo(one!.id, null, null));
  await did(changes.splitCoin(one!.id, [{ amountSats: 4000, address: FROM }, { amountSats: 700, address: null }]));
  expect(now.data.utxos.map((u) => [u.amount_sats, u.address]).sort()).toEqual([[4000, FROM], [700, null]]);
  await did(changes.removeSetup(vault));
  expect(await catchUp.setups()).toEqual([]);
});
