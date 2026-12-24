/** A relay just big enough for a remote signer (NIP-46) and the app to talk through, in a test. */
import type { AddressInfo } from "node:net";
import { matchFilters, type Filter, type NostrEvent } from "nostr-tools";
import { WebSocketServer, type WebSocket } from "ws";

export async function startRelay(): Promise<{ url: string; stop: () => void }> {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => wss.once("listening", r));
  const subs = new Map<WebSocket, Map<string, Filter[]>>();
  wss.on("connection", (ws) => {
    subs.set(ws, new Map());
    ws.on("close", () => subs.delete(ws));
    ws.on("message", (raw) => {
      const [kind, a, ...rest] = JSON.parse(String(raw)) as [string, unknown, ...unknown[]];
      if (kind === "REQ") {
        subs.get(ws)!.set(a as string, rest as Filter[]);
        ws.send(JSON.stringify(["EOSE", a]));
      } else if (kind === "CLOSE") subs.get(ws)!.delete(a as string);
      else if (kind === "EVENT") {
        const e = a as NostrEvent;
        ws.send(JSON.stringify(["OK", e.id, true, ""]));
        for (const [to, list] of subs) for (const [id, f] of list) if (matchFilters(f, e)) to.send(JSON.stringify(["EVENT", id, e]));
      }
    });
  });
  return {
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`,
    stop: () => {
      for (const c of wss.clients) c.terminate();
      wss.close();
    },
  };
}
