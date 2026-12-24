import { rm, stat } from 'node:fs/promises'

/**
 * What 0.2.4 kept beside where the new server's folder is now: the sealed nsec with the relay
 * addresses, the key of its cookies, and its copy of past prices.
 */
const OLD = ['state.json', 'cookie.key', 'btc_usd_history.json']

/** Removes them, and nothing else. `path` gives a file's place on the volume; answers how many went. */
export async function removeOldFiles(
  path: (name: string) => string,
  saved: boolean,
): Promise<number> {
  if (!saved)
    throw new Error(
      'Nothing was removed. Save your key somewhere else first, then turn the switch on.',
    )
  let removed = 0
  for (const name of OLD) {
    const there = await stat(path(name)).then(
      () => true,
      () => false,
    )
    if (!there) continue
    await rm(path(name))
    removed++
  }
  return removed
}
