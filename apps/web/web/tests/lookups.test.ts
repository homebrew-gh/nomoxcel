/** The transaction id finder, from the app's calls to a pretend Mempool on this computer. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeChanges, type Changes } from "../src/lib/server/changes";
import { makeLookups, type Lookups } from "../src/lib/server/lookups";
import { loadRecords, type Loaded } from "../src/lib/server/records";
import { isPendingUtxo } from "../src/lib/transferMath";
import { startServer, type TestServer } from "./server";

const ADDRESS = "bc1qmadeup0address";
const TXID = "5a".repeat(32);
let mempool: Server;
let server: TestServer;
let now: Loaded;
let changes: Changes;
let lookups: Lookups;
let asked: string[] = [];

beforeAll(async () => {
  const tx = { txid: TXID, vout: [{ scriptpubkey_address: "bc1qother", value: 1 }, { scriptpubkey_address: ADDRESS, value: 4000 }], status: { confirmed: true, block_time: 1_580_731_200 } };
  mempool = createServer((req, res) => {
    asked.push(req.url!);
    const body = req.url === `/api/v1/address/${ADDRESS}/txs` ? [tx] : req.url === `/api/v1/tx/${TXID}` ? tx : null;
    res.writeHead(body ? 200 : 404, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => mempool.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(mempool.address() as AddressInfo).port}`;
  server = await startServer({ golden: false, env: { NOMOXCEL_BTC_PRICE: "off", NOMOXCEL_MEMPOOL_URL: url, NOMOXCEL_OUTBOUND_ALLOW: "127.0.0.1", NOMOXCEL_MEMPOOL_WEB_URLS: "https://box.local:4443" } });
  const send = await server.signIn();
  changes = makeChanges(send, "home", () => now);
  lookups = makeLookups(send, "home");
  const did = async (work: Promise<unknown>) => { await work; now = await loadRecords(send, "home"); };
  await did(Promise.resolve());
  await did(changes.addNamed("wallets", "Cold"));
  await did(changes.addPurchase({ exchange: "Exchange 1", purchaseDate: "2020-02-01", btcAmountSats: 4000, btcPriceUsd: 9000 }));
  await did(changes.assignPurchasesToUtxo({ allocations: [{ purchaseId: now.data.purchases[0]!.id, sats: 4000 }], amountReceivedSats: 4000, feesSats: 0, walletId: now.data.wallets[0]!.id }));
});
afterAll(() => {
  server?.stop();
  mempool?.close();
});
const again = async () => { now = await loadRecords(await server.signIn(), "home"); return now.data.utxos[0]!; };

describe("the finder", () => {
  it("adds an address, finds the payment, saves it when told to, and checks it", async () => {
    expect(await lookups.mempool()).toEqual({ lookups: true, web_urls: ["https://box.local:4443"] });
    const coin = now.data.utxos[0]!;
    expect((await lookups.findTxid(coin.id)).status).toBe("no_address");
    expect(asked).toEqual([]);
    await changes.setAddress(coin.id, ` ${ADDRESS} `);
    expect((await again()).address).toBe(ADDRESS);
    const found = await lookups.findTxid(coin.id);
    expect(found).toEqual({ status: "ok", complete: true, matches: [{ txid: TXID, vout: 1, amount_sats: 4000, date: "2020-02-03", exact: true, in_use: false }] });
    expect(isPendingUtxo(await again())).toBe(true);
    await changes.linkUtxo(coin.id, found.matches[0]!.txid, found.matches[0]!.vout);
    expect(await again()).toMatchObject({ txid: TXID, vout: 1 });
    expect(await lookups.checkTxid(coin.id)).toMatchObject({ status: "ok", same_amount: true, same_address: true });
  });
  it("a coin that was sold can still get its address and be looked up", async () => {
    const coin = await again();
    await changes.linkUtxo(coin.id, null, null);
    await again();
    await changes.setAddress(coin.id, null);
    await again();
    await changes.recordSpend({ disposals: [{ utxoId: coin.id, satsDisposed: 4000 }], sellPriceUsd: 60000, exchangeVendor: "Exchange 1" });
    await again();
    await changes.setAddress(coin.id, ADDRESS);
    expect((await lookups.findTxid(coin.id)).matches[0]).toMatchObject({ txid: TXID, exact: true });
  });
});
