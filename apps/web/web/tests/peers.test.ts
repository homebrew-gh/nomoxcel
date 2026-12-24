/** The key made in Settings for FiatLife, against a real server. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Sender } from "../src/lib/server/records";
import { makePeers } from "../src/lib/server/peers";
import { startServer, type TestServer } from "./server";

let server: TestServer;
let send: Sender;
beforeAll(async () => {
  server = await startServer({ env: { NOMOXCEL_BTC_PRICE: "off" } });
  send = await server.signIn();
});
afterAll(() => server?.stop());

it("a key reads the wallet totals and nothing else, until it is removed", async () => {
  const peers = makePeers(send);
  expect(await peers.list()).toEqual([]);
  const key = await peers.make();
  const ask = (path: string) => fetch(`${server.url}/api/v1${path}`, { headers: { Authorization: `Bearer ${key}` } });

  const { wallets } = (await (await ask("/wallet-totals")).json()) as { wallets: { ref: string; held_sats: number }[] };
  const { by_wallet } = await send<{ by_wallet: { wallet_id: string | null; held_sats: number }[] }>("/households/home/portfolio");
  const own = by_wallet.filter((w) => w.wallet_id);
  expect(own.length).toBeGreaterThan(0);
  for (const w of own) expect(wallets.find((x) => x.ref === `nomoxcel:wallet:${w.wallet_id}`)?.held_sats).toBe(w.held_sats);
  expect((await ask("/households/home/portfolio")).status).toBe(403);

  const [made] = await peers.list();
  expect([made!.label, typeof made!.lastUsed]).toEqual(["FiatLife", "string"]);
  await peers.remove(made!.id);
  expect(await peers.list()).toEqual([]);
  expect((await ask("/wallet-totals")).status).toBe(401);
});
