import { describe, expect, it } from "vitest";
import { afterLink, checkWords, matchWords, mempoolLink, missWords, summary, type Suggestions, type TxMatch } from "./lookups";

const m = (over: Partial<TxMatch> = {}): TxMatch => ({ txid: "ab".repeat(32), vout: 0, amount_sats: 5000, date: "2020-02-03", exact: false, in_use: false, ...over });
const ok = (...matches: TxMatch[]): Suggestions => ({ status: "ok", complete: true, matches });
const fmt = (n: number) => `${n} sats`;

describe("what a match is called", () => {
  it("the only payment of the coin's amount", () => {
    expect(matchWords(m({ exact: true }), 5000, ok(m({ exact: true })), fmt)).toMatch(/only payment/);
  });
  it("one of several, one of another amount, one that is taken", () => {
    const two = ok(m(), m({ vout: 1 }));
    expect(matchWords(m(), 5000, two, fmt)).toMatch(/2 payments/);
    expect(matchWords(m({ amount_sats: 5200 }), 5000, two, fmt)).toBe("200 sats more than this coin");
    expect(matchWords(m({ amount_sats: 4900 }), 5000, two, fmt)).toBe("100 sats less than this coin");
    expect(matchWords(m({ in_use: true }), 5000, two, fmt)).toMatch(/another coin/i);
  });
  it("the right amount, when not everything was read", () => {
    const part = { ...ok(m()), complete: false };
    expect(matchWords(m(), 5000, part, fmt)).toMatch(/not every payment/i);
  });
});

describe("a coin's answer in one line", () => {
  it("each way it can fail reads differently", () => {
    const all = ["no_mempool", "not_local", "unreachable", "unsupported", "no_address", "not_an_address", "too_many", "not_found", "no_output"].map(missWords);
    expect(new Set(all).size).toBe(all.length);
    expect(missWords("something new")).toMatch(/didn't work/);
  });
  it("found, unsure, or nothing", () => {
    expect(summary(ok(m({ exact: true })), 5000)).toMatch(/found/i);
    expect(summary(ok(m(), m({ vout: 1 })), 5000)).toMatch(/2 payments/);
    expect(summary(ok(m({ amount_sats: 1 })), 5000)).toMatch(/never this coin's amount/);
    expect(summary(ok(m({ in_use: true })), 5000)).toMatch(/already on another coin/);
    expect(summary(ok(), 5000)).toMatch(/no payment/i);
    expect(summary({ ...ok(m({ amount_sats: 1 })), complete: false }, 5000)).toMatch(/not every payment/i);
  });
});

describe("after one is saved", () => {
  it("the coins that were offered it are to be asked about again", () => {
    const [a, b] = [m(), m({ txid: "cd".repeat(32) })];
    const left = afterLink({ saved: ok(a), same: ok(a, b), other: ok(b) }, "saved", a);
    expect(Object.keys(left.results)).toEqual(["other"]);
    expect(left.again).toEqual(["same"]);
  });
});

describe("a saved id that was checked", () => {
  const good = { status: "ok", date: "2020-02-03", confirmed: true, amount_sats: 5000, same_amount: true, same_address: true };
  it("says what fits and what doesn't", () => {
    expect(checkWords(good, fmt)).toMatchObject({ good: true });
    expect(checkWords({ ...good, same_address: null }, fmt)).toMatchObject({ good: true });
    expect(checkWords({ ...good, amount_sats: 4000, same_amount: false }, fmt)).toMatchObject({ good: false, text: expect.stringMatching(/4000 sats/) });
    expect(checkWords({ ...good, same_address: false }, fmt)).toMatchObject({ good: false, text: expect.stringMatching(/address/) });
    expect(checkWords({ ...good, confirmed: false, date: null }, fmt).text).toMatch(/not in a block/i);
    expect(checkWords({ status: "not_found" }, fmt)).toEqual({ good: false, text: missWords("not_found") });
  });
});

describe("where a transaction opens", () => {
  const id = "ab".repeat(32);
  const urls = ["https://mempool.example.com", "http://box.local:4080", "https://box.local:4443", "https://192.168.1.5:4443"];
  it("at the address that fits how this page was reached", () => {
    expect(mempoolLink(urls, "https://box.local:49443", id)).toBe(`https://box.local:4443/tx/${id}`);
    expect(mempoolLink(urls, "https://192.168.1.5:49443", id)).toBe(`https://192.168.1.5:4443/tx/${id}`);
    expect(mempoolLink(urls, "https://elsewhere.example", id)).toBe(`https://mempool.example.com/tx/${id}`);
  });
  it("nowhere, when the Mempool has no address a browser can open", () => {
    expect(mempoolLink([], "https://box.local", id)).toBeNull();
    expect(mempoolLink(urls, "https://box.local", "pending")).toBeNull();
  });
});
