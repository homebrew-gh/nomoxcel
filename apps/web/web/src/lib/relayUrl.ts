export const RELAY_URL_POLICY =
  "Use wss:// for internet or LAN relays. On StartOS, use ws://your-relay-package.startos:PORT for container-to-container sync (e.g. ws://nostr-rs-relay.startos:8080). ws://127.0.0.1 is for local Holesail tunnels.";

export function isAllowedRelayUrl(url: string): boolean {
  if (url.startsWith("wss://")) return true;
  if (!url.startsWith("ws://")) return false;
  try {
    const parsed = new URL(url);
    if (parsed.hostname.endsWith(".startos")) return true;
    return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

/** Deduplicate and trim relay URLs (order preserved). */
export function normalizeRelayUrls(urls: string[]): string[] {
  const out: string[] = [];
  for (const raw of urls) {
    const url = raw.trim();
    if (!url || out.includes(url)) continue;
    out.push(url);
  }
  return out;
}

export function relayUrlsFromStatus(status: {
  relay_url?: string | null;
  relay_urls?: string[] | null;
  detected_relay_url?: string | null;
} | null | undefined): string[] {
  if (status?.relay_urls?.length) return status.relay_urls;
  const single = status?.relay_url?.trim();
  if (single) return [single];
  const detected = status?.detected_relay_url?.trim();
  return detected ? [detected] : [];
}

export function hasRelayConfigured(status: {
  relay_url?: string | null;
  relay_urls?: string[] | null;
  detected_relay_url?: string | null;
} | null | undefined): boolean {
  return relayUrlsFromStatus(status).length > 0;
}

/** Short hostname for status cards (e.g. `your-start9.local:64644`). */
export function relayHostLabel(relayUrl: string | null | undefined): string | null {
  if (!relayUrl) return null;
  try {
    const parsed = new URL(relayUrl);
    return parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  } catch {
    return relayUrl;
  }
}
