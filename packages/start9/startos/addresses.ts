/**
 * The addresses a browser can open, each once and in the order given. The server won't start with
 * one that isn't a web address, and StartOS also lists link-local IPv6 ones (`[fe80::1%2]`), which
 * browsers don't accept.
 */
export const usableAddresses = (urls: string[]): string[] =>
  [...new Set(urls.map((u) => u.replace(/\/+$/, '')))].filter(
    (u) => URL.canParse(u) && /^https?:$/.test(new URL(u).protocol),
  )

/**
 * The addresses of another service that a browser can open: not the name packages have for each
 * other, nor the box's inner network. https first, as this app's own page is opened over it.
 */
export const browserAddresses = (urls: string[]): string[] => {
  const open = usableAddresses(urls).filter((u) => {
    const host = new URL(u).hostname
    return !/(^|\.)startos$|^localhost$|^127\.|^\[::1\]$/.test(host)
  })
  const https = (u: string) => u.startsWith('https://')
  return [...open.filter(https), ...open.filter((u) => !https(u))]
}
