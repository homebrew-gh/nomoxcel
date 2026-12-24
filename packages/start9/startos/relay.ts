/** StartOS Nostr relay package (optional dependency) — only for notices sent as private Nostr messages. */
export const relayPackageId = 'nostr-rs-relay'
export const relayInterfaceId = 'relay'
const internalUrl = `ws://${relayPackageId}.startos:8080`

const isInside = (u: string) =>
  /(^|\.)startos$|^startos\.internal$|^localhost$|^127\.|^\[::1\]$/.test(new URL(u).hostname)
const relays = (urls: string[]) =>
  [...new Set(urls.map((u) => u.replace(/\/+$/, '')))].filter(
    (u) => URL.canParse(u) && /^wss?:$/.test(new URL(u).protocol),
  )

/** Where the server reaches the relay, over the box's own network. */
export const relayForServer = (urls: string[]): string =>
  relays(urls).find((u) => u.startsWith('ws://') && u.includes('.startos')) ??
  internalUrl

/** A name of its own, which usually has a certificate every phone trusts. */
const hasDomain = (u: string) =>
  /\.[a-z]+$/.test(new URL(u).hostname) &&
  !/\.(local|onion)$/.test(new URL(u).hostname)

/** Where a phone's Nostr app finds the same relay: a domain first, then encrypted addresses. */
export const relayForPhones = (urls: string[]): string[] => {
  const open = relays(urls).filter((u) => !isInside(u))
  const rank = (u: string) =>
    !u.startsWith('wss://') ? 2 : hasDomain(u) ? 0 : 1
  return open.sort((a, b) => rank(a) - rank(b))
}
