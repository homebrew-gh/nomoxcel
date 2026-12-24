import { expect, it } from "vitest";
import { channelFor, DEFAULT_RELAY, markWords, movesOf, newTopic, news, nostrLabel, relayList, type Mark, type Watch } from "./watch";

const mark = (utxo_id: string, state: Mark["state"], more: Partial<Mark> = {}): Mark => ({ utxo_id, state, confirmed: true, seen_txid: null, seen_sats: null, checked_utc: "", ...more });
const watch = (more: Partial<Watch>): Watch => ({ on: true, reviewed: true, checking: false, tried_utc: "t", checked_utc: "t", trouble: null, coins: [], payments: [], unwatched: [], unchecked: [], ...more });
const paid = { txid: "a", vout: 0, address: "x", amount_sats: 1, confirmed: true, date: null };

it("an ntfy topic gets words, and any other address is left as it is", () => {
  const u = new URL(channelFor(" ntfy.sh/my-topic ").config.url);
  expect([u.origin + u.pathname, u.searchParams.get("tpl"), u.searchParams.get("t"), u.searchParams.get("m")]).toEqual(["https://ntfy.sh/my-topic", "yes", "{{.title}}", "{{.message}}"]);
  for (const url of ["https://example.com/hook", "https://ntfy.sh/my-topic?up=1", "https://ntfy.sh/"]) expect(channelFor(url)).toEqual({ kind: "webhook", config: { url } });
  expect(channelFor("telegram://token@telegram?chats=1").kind).toBe("shoutrrr");
  expect(newTopic()).toMatch(/^https:\/\/ntfy\.sh\/nomoxcel-[a-z2-9]{16}$/);
  expect(newTopic()).not.toBe(newTopic());
});

it("only what is wrong is marked", () => {
  const f = (n: number) => `${n} sats`;
  expect(markWords(undefined, f)).toBeNull();
  expect(markWords(mark("a", "ok"), f)).toBeNull();
  expect(markWords(mark("a", "moved"), f)).toBe("Moved on chain");
  expect(markWords(mark("a", "moved", { confirmed: false }), f)).toContain("not in a block");
  expect(markWords(mark("a", "differs", { seen_sats: 7 }), f)).toContain("7 sats");
});

it("coins that went in one transaction are one move", () => {
  const moves = movesOf([mark("a", "moved", { seen_txid: "t" }), mark("b", "ok", { seen_txid: "t" }), mark("c", "moved", { seen_txid: "u", confirmed: false }), mark("d", "moved", { seen_txid: "t" })]);
  expect(moves.map((m) => [m.txid, m.confirmed, m.marks.map((x) => x.utxo_id)])).toEqual([["u", false, ["c"]], ["t", true, ["a", "d"]]]);
});

it("the front page speaks up only when there is something to do", () => {
  expect([null, watch({ on: false }), watch({}), watch({ reviewed: false, checked_utc: null }), watch({ coins: [mark("a", "ok"), mark("b", "differs")] })].map(news)).toEqual([null, null, null, null, null]);
  expect(news(watch({ reviewed: false }))).toContain("first check");
  expect(news(watch({ coins: [mark("a", "moved")] }))).toBe("1 coin has moved and isn't recorded yet.");
  expect(news(watch({ coins: [mark("a", "moved"), mark("b", "moved")], payments: [paid] }))).toBe("2 coins have moved and aren't recorded yet, and 1 new payment came in.");
});

it("relays can be typed in any usual way, and only relays are taken", () => {
  expect(relayList(" wss://a.example,b.example\nws://box.startos:8080 wss://a.example ")).toEqual(["wss://a.example", "wss://b.example", "ws://box.startos:8080"]);
  for (const bad of ["", "https://a.example", "a b c d e f"]) expect(() => relayList(bad)).toThrow();
});

it("a notice's name says which key it goes to and through which relays", () => {
  const npub = `npub1${"q".repeat(52)}wxyz`;
  expect(nostrLabel(npub, [DEFAULT_RELAY])).toBe("Nostr message to npub1qqqqqqq…qqwxyz through wss://nos.lol");
  const many = nostrLabel(npub, ["wss://a-rather-long-name.example.com", "wss://b.example", "wss://c.example"]);
  expect(many).toBe("Nostr message to npub1qqqqqqq…qqwxyz through wss://a-rather-long-name.example.com and 2 more");
  expect(nostrLabel(npub, [`wss://${"a".repeat(200)}.example`]).length).toBeLessThanOrEqual(100);
});
