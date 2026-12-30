import { describe, expect, it } from "vitest";
import { allDone, FRESH, isShown, readGettingStarted, startsNow } from "./gettingStarted";

const none = { purchases: [], utxos: [], spends: [], transfers: [] };
const bought = { ...none, purchases: [{}] };

describe("the Getting started card", () => {
  it("starts in a household with no records, and not in one that has them", () => {
    expect(startsNow(null, none)).toBe(true);
    expect(startsNow(null, bought)).toBe(false);
    expect(startsNow(null, { ...none, utxos: [{}] })).toBe(false);
    expect(isShown(null, bought)).toBe(false);
  });

  it("stays after the first purchase, until the phone and the backup are ticked", () => {
    expect(isShown(FRESH, none)).toBe(true);
    expect(isShown(FRESH, bought)).toBe(true);
    expect(isShown({ ...FRESH, phone: true }, bought)).toBe(true);
    expect(isShown({ ...FRESH, phone: true, backup: true }, bought)).toBe(false);
    expect(allDone({ ...FRESH, phone: true, backup: true }, none)).toBe(false);
  });

  it("stays closed once closed, and never starts again by itself", () => {
    const closed = { ...FRESH, closed: true };
    expect(isShown(closed, none)).toBe(false);
    expect(startsNow(closed, none)).toBe(false);
  });

  it("reads what was kept, and nothing else", () => {
    expect(readGettingStarted(undefined)).toBeNull();
    expect(readGettingStarted("yes")).toBeNull();
    expect(readGettingStarted({ phone: true, backup: "yes" })).toEqual({ phone: true, backup: false, closed: false });
  });
});
