/** StartOS Nostr RS Relay package (optional dependency). */
export const nostrRelayPackageId = 'nostr-rs-relay'
export const nostrRelayInterfaceId = 'relay'
export const nostrRelayInternalPort = 8080
export const nostrRelayInternalUrl = `ws://${nostrRelayPackageId}.startos:${nostrRelayInternalPort}`

/**
 * StartOS service interfaces often expose LAN `wss://*.local` URLs. Sibling
 * containers must use `ws://<package>.startos:<port>` instead — ignore LAN
 * candidates and fall back to the canonical internal address.
 */
export function pickInternalRelayUrl(
  candidate: string | null | undefined,
): string {
  const trimmed = candidate?.trim()
  if (trimmed) {
    try {
      const host = new URL(trimmed).hostname
      if (host.endsWith('.startos')) {
        return trimmed.startsWith('wss://')
          ? trimmed.replace(/^wss:\/\//, 'ws://')
          : trimmed
      }
    } catch {
      // use default below
    }
  }
  return nostrRelayInternalUrl
}
