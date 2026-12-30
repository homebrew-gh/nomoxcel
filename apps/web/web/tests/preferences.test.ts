/** The person's own settings and password, against a real server. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { send } from "../src/lib/server/http";
import { makePeers } from "../src/lib/server/peers";
import { makePreferences } from "../src/lib/server/preferences";
import * as session from "../src/lib/server/session";
import { OWNER, PASSWORD, startServer, type TestServer } from "./server";

let server: TestServer;
beforeEach(async () => {
  server = await startServer({ golden: false });
  vi.stubGlobal("fetch", server.browser());
  await session.signInWithPassword(OWNER, PASSWORD);
});
afterEach(() => {
  vi.unstubAllGlobals();
  server.stop();
});

describe("preferences", () => {
  it("are kept between browsers, and a save leaves the other ones alone", async () => {
    const mine = makePreferences(send, "home");
    expect(await mine.get("getting_started")).toBeUndefined();
    await mine.set("other", { a: 1 });
    await mine.set("getting_started", { phone: true });
    const elsewhere = makePreferences(await server.signIn(), "home");
    expect(await elsewhere.get("other")).toEqual({ a: 1 });
    expect(await elsewhere.get("getting_started")).toEqual({ phone: true });
  });

  it("two browsers saving at once both keep theirs", async () => {
    const other = makePreferences(await server.signIn(), "home");
    await Promise.all([makePreferences(send, "home").set("one", 1), other.set("two", 2)]);
    expect([await other.get("one"), await other.get("two")]).toEqual([1, 2]);
  });

  it("are the person's own", async () => {
    await makePreferences(send, "home").set("getting_started", { closed: true });
    const pat = makePreferences(await server.join(await server.signIn(), "pat"), "home");
    expect(await pat.get("getting_started")).toBeUndefined();
  });
});

describe("changing the password", () => {
  const NEXT = "another made-up password";

  it("takes the current one", async () => {
    await expect(session.changePassword("wrong wrong wrong", NEXT)).rejects.toThrow(/password is not right/i);
    await session.signInWithPassword(OWNER, PASSWORD);
  });

  it("keeps this browser signed in, and ends the others and FiatLife's key", async () => {
    const elsewhere = await server.signIn();
    await makePeers(send).make();
    await session.changePassword(PASSWORD, NEXT);
    expect(await session.profile()).toMatchObject({ username: OWNER });
    expect(await makePeers(send).list()).toEqual([]);
    await expect(elsewhere("/me/profile")).rejects.toMatchObject({ status: 401 });
    await expect(session.signInWithPassword(OWNER, PASSWORD)).rejects.toThrow(/not right/i);
    await session.signInWithPassword(OWNER, NEXT);
  });
});
