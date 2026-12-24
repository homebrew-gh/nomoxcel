/** Notices as private Nostr messages: set up in the app's code, sent by a real server, through a relay beside it. */
import type { AddressInfo } from "node:net";
import { generateSecretKey, getPublicKey, nip19, nip59, verifyEvent, type NostrEvent } from "nostr-tools";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { Sender } from "../src/lib/server/records";
import { makeWatch } from "../src/lib/server/watch";
import { startServer, type TestServer } from "./server";

const me = generateSecretKey();
const got: NostrEvent[] = [];
let relay: WebSocketServer;
let server: TestServer;
let send: Sender;

beforeAll(async () => {
  relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  relay.on("connection", (c) =>
    c.on("message", (m) => {
      const [, event] = JSON.parse(String(m)) as [string, NostrEvent];
      got.push(event);
      c.send(JSON.stringify(["OK", event.id, true, ""]));
    }),
  );
  await new Promise((r) => relay.once("listening", r));
  const at = `ws://127.0.0.1:${(relay.address() as AddressInfo).port}`;
  server = await startServer({ golden: false, key: getPublicKey(me), env: { NOMOXCEL_BTC_PRICE: "off", NOMOXCEL_NOSTR_RELAY: at, NOMOXCEL_NOSTR_RELAY_ADDRESSES: "wss://box.local:4443,ws://made-up.onion" } });
  send = await server.signIn();
});
afterAll(() => {
  server?.stop();
  relay?.close();
});

it("nothing is sent until it is set up, and then only the person can read it", async () => {
  const watching = makeWatch(send, "home");
  const sender = await watching.nostrSender();
  expect(sender.relay_addresses).toEqual(["wss://box.local:4443", "ws://made-up.onion"]);
  expect([await watching.channels(), got]).toEqual([[], []]);

  const made = await watching.addNostr(nip19.npubEncode(getPublicKey(me)), sender.relay!);
  expect([made.test_sent, made.verified, got.length]).toEqual([true, false, 1]);
  expect([got[0]!.kind, verifyEvent(got[0]!)]).toEqual([1059, true]);
  expect(JSON.stringify(got[0])).not.toMatch(/nomoxcel|code/i);
  const message = nip59.unwrapEvent(got[0]!, me);
  expect([message.kind, nip19.npubEncode(message.pubkey)]).toEqual([14, sender.npub]);

  await expect(watching.confirmChannel(made.id, "0")).rejects.toThrow();
  await watching.confirmChannel(made.id, /\d{6}/.exec(message.content)![0]);
  // The server keeps the relay to itself, so the name it was saved under tells the person which one it is.
  expect((await watching.channels()).map((c) => [c.kind, c.verified, c.label.endsWith(` through ${sender.relay}`)])).toEqual([["nostr_dm", true, true]]);

  // A test at any time later: from the same sender, and it stays on.
  await watching.testChannel(made.id);
  expect([got.length, nip59.unwrapEvent(got[1]!, me).pubkey]).toEqual([2, message.pubkey]);
  expect(got[1]!.pubkey).not.toBe(got[0]!.pubkey);
  expect((await watching.channels())[0]!.verified).toBe(true);
});
