/**
 * A real NoMoXcel server for a test: a new data folder, holding the made-up household of
 * `server/tests/golden/export.zip`. Build it first: `cargo build --locked` in `server/`.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ApiError } from "../src/lib/apiError";
import type { Send } from "../src/lib/server/http";

export const ROOT = resolve(__dirname, "../../../../server");
const BIN = process.env.NOMOXCEL_BIN ?? join(ROOT, "target/debug/nomoxcel");
export const GOLDEN = join(ROOT, "tests/golden/export.zip");
export const OWNER = "owner";
export const PASSWORD = "a made-up test password";

export type Sender = <T>(path: string, opts?: Send) => Promise<T>;
export type TestServer = { url: string; /** Its data folder. */ data: string; signIn: (user?: string) => Promise<Sender>; browser: () => typeof fetch; join: (owner: Sender, username: string) => Promise<Sender>; stop: () => void };

// Tests put `browser()` in its place.
const realFetch = globalThis.fetch;

const freePort = () =>
  new Promise<number>((done) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

export function goldenKey(): string {
  const out = spawnSync("unzip", ["-p", GOLDEN, "manifest.json"], { encoding: "utf8" });
  return (JSON.parse(out.stdout) as { pubkey: string }).pubkey;
}

/** `key` is the Nostr key the owner signs in with: the golden export's own, unless a test has one. */
export async function startServer({ golden = true, key = goldenKey(), env = {} as Record<string, string> } = {}): Promise<TestServer> {
  if (!existsSync(BIN)) throw new Error(`no server at ${BIN}: run cargo build --locked in server/`);
  const data = mkdtempSync(join(tmpdir(), "nomoxcel-web-test-"));
  const run = (args: string[], input = "") => {
    const r = spawnSync(BIN, [...args, "--data", data, "--timezone", "America/New_York"], { input, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`${args[0]}: ${r.stderr}`);
  };
  run(["bootstrap", "--username", OWNER, "--npub", key, "--password-stdin", "--household", "home", "--title", "Home"], `${PASSWORD}\n`);
  if (golden) run(["import", "--household", "home", "--user", OWNER, "--zip", GOLDEN]);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(BIN, ["serve", "--data", data, "--listen", `127.0.0.1:${port}`, "--public-url", url, "--timezone", "America/New_York"], { stdio: "ignore", env: { ...process.env, ...env } });
  const stop = () => {
    child.kill();
    rmSync(data, { recursive: true, force: true });
  };
  for (let i = 0; ; i++) {
    if (await fetch(`${url}/api/v1/me/profile`).then(() => true, () => false)) break;
    if (i > 100) {
      stop();
      throw new Error("the server didn't start");
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  /** `fetch` as a browser on that page has it: relative addresses, one cookie jar, and an Origin. */
  const browser = (): typeof fetch => {
    const jar = new Map<string, string>();
    return async (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set("Origin", url);
      if (jar.size) headers.set("Cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
      const res = await realFetch(new URL(String(input), url), { ...init, headers });
      for (const c of res.headers.getSetCookie()) {
        const [, k, v] = /^([^=]+)=([^;]*)/.exec(c)!;
        if (/max-age=0/i.test(c) || !v) jar.delete(k!);
        else jar.set(k!, v!);
      }
      return res;
    };
  };
  const signIn = async (username = OWNER): Promise<Sender> => {
    const res = await realFetch(`${url}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ username, password: PASSWORD, remember_device: false }),
    });
    if (!res.ok) throw new Error(`login: ${res.status} ${await res.text()}`);
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return async <T>(path: string, { method, json, raw }: Send = {}) => {
      const body = raw ?? (json === undefined ? undefined : JSON.stringify(json));
      const r = await realFetch(`${url}/api/v1${path}`, {
        method: method ?? (body ? "POST" : "GET"),
        headers: { Cookie: cookie, Origin: url, ...(body ? { "Content-Type": raw ? "application/octet-stream" : "application/json" } : {}) },
        body,
      });
      const text = await r.text();
      if (!r.ok) throw new ApiError(r.status, text);
      return (text ? JSON.parse(text) : undefined) as T;
    };
  };
  /** A second member, invited by `owner`. */
  const addPerson = async (owner: Sender, username: string) => {
    const { link } = await owner<{ link: string }>("/households/home/invitations", { json: { email: `${username}@example.com`, role: "contributor" } });
    const r = await realFetch(`${url}/api/v1/invitations/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ token: link.split("#token=")[1], username, display_name: username, password: PASSWORD, remember_device: false }),
    });
    if (!r.ok) throw new Error(`join: ${r.status} ${await r.text()}`);
    return signIn(username);
  };
  return { url, data, signIn, browser, join: addPerson, stop };
}
