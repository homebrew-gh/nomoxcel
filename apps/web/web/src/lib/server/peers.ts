/** The key FiatLife reads wallet totals with (SCHEMA §3.5). */
import type { Sender } from "./records";

export type PeerKey = { id: string; label: string; lastUsed: string | null };
type Token = { id: string; kind: string; label: string; scopes: string[]; last_used_utc: string | null };

export const makePeers = (send: Sender) => ({
  list: async (): Promise<PeerKey[]> =>
    (await send<{ tokens: Token[] }>("/auth/tokens")).tokens
      .filter((t) => t.kind === "peer_app" && t.scopes.includes("peer"))
      .map((t) => ({ id: t.id, label: t.label, lastUsed: t.last_used_utc })),
  /** The key itself is answered once and can't be read again. */
  make: async (): Promise<string> =>
    (await send<{ token: string }>("/auth/tokens", { json: { kind: "peer_app", label: "FiatLife", scopes: ["peer"], households: ["*"], allowed_visibilities: ["household", "private"] } })).token,
  remove: (id: string) => send<void>(`/auth/tokens/${id}`, { method: "DELETE" }),
});
