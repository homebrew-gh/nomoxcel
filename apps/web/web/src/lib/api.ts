// Thin wrapper around the backend API. Every call goes through the same
// fetch helper so we can centralize cookie behavior (`credentials: "include"`)
// and JSON error handling. Endpoints mirror the contract documented in
// docs/WEB_APP.md and apps/web/server/src/main.rs.

export type AuthStatus = {
  has_state: boolean;
  unlocked: boolean;
  npub?: string | null;
  relay_url?: string | null;
  relay_urls?: string[];
  /** StartOS auto-detected nostr-rs-relay internal URL, when installed. */
  detected_relay_url?: string | null;
  detected_relay_label?: string | null;
};

export type BtcPrice = {
  usd: number | null;
};

export type BtcHistoryPoint = {
  timestamp_millis: number;
  price_usd_per_btc: number;
};

export type AppDataRecord = {
  event_id: string;
  d_tag?: string | null;
  ciphertext: string;
  plaintext?: string | null;
  decrypt_error?: string | null;
};

export type SetupBody = {
  nsec: string;
  passphrase: string;
  /** Omit or leave empty when the server reports `detected_relay_url`. */
  relay_url?: string;
};

export type UnlockBody = {
  passphrase: string;
};

export type WipeBody = {
  passphrase: string;
  confirmation: string;
};

export type RelaySettings = {
  relay_url: string;
  relay_urls: string[];
};

export type RelaySettingsInput = {
  relay_url?: string;
  relay_urls?: string[];
};

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let unauthorizedHandler: (() => void) | null = null;

/** Called when any API request returns 401 (session expired or backend restarted). */
export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

async function request<T>(
  path: string,
  init?: RequestInit & { json?: unknown },
): Promise<T> {
  const headers = new Headers(init?.headers);
  let body: BodyInit | undefined = init?.body ?? undefined;
  if (init?.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  headers.set("Accept", "application/json");
  const res = await fetch(path, {
    ...init,
    headers,
    body,
    credentials: "same-origin",
  });
  const text = await res.text();
  let parsed: unknown = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { error: text };
    }
  }
  if (!res.ok) {
    const msg =
      (parsed as { error?: string } | undefined)?.error ??
      `${res.status} ${res.statusText}`;
    if (res.status === 401 && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw new ApiError(res.status, msg);
  }
  return parsed as T;
}

export const api = {
  health: () => request<{ ok: boolean }>("/api/health"),
  authStatus: () => request<AuthStatus>("/api/auth/status"),
  authSetup: (body: SetupBody) =>
    request<AuthStatus>("/api/auth/setup", { method: "POST", json: body }),
  authUnlock: (body: UnlockBody) =>
    request<AuthStatus>("/api/auth/unlock", { method: "POST", json: body }),
  authLock: () =>
    request<{ ok: boolean }>("/api/auth/lock", { method: "POST" }),
  authWipe: (body: WipeBody) =>
    request<{ ok: boolean }>("/api/auth/wipe", { method: "POST", json: body }),
  getRelay: () => request<RelaySettings>("/api/settings/relay"),
  setRelay: (body: RelaySettingsInput) =>
    request<RelaySettings>("/api/settings/relay", { method: "PUT", json: body }),
  nip44EncryptSelf: (plaintext: string) =>
    request<{ ciphertext: string }>("/api/crypto/nip44/encrypt-self", {
      method: "POST",
      json: { plaintext },
    }),
  nip44DecryptSelf: (ciphertext: string) =>
    request<{ plaintext: string }>("/api/crypto/nip44/decrypt-self", {
      method: "POST",
      json: { ciphertext },
    }),
  listAppData: () => request<AppDataRecord[]>("/api/nostr/app-data"),
  publishAppData: (body: { d_tag: string; plaintext: string }) =>
    request<{ event_id: string }>("/api/nostr/app-data", {
      method: "POST",
      json: body,
    }),
  btcPrice: () => request<BtcPrice>("/api/btc/price"),
  btcHistory: (fromMs: number) =>
    request<{ points: BtcHistoryPoint[] }>(
      `/api/btc/history?from=${encodeURIComponent(String(fromMs))}`,
    ),
};
