import { T } from '@start9labs/start-sdk'
import { usableAddresses } from './addresses'
import { sdk } from './sdk'

/** The NoMoXcel server listens here inside the container (NOMOXCEL_LISTEN in the image). */
export const uiPort = 3000

/** The server's data folder, a subfolder of the `main` volume mounted at /data. */
export const dataDir = '/data/server'

/** No date in NoMoXcel depends on it: days are written as typed, and times are stored in UTC. */
export const timezone = 'UTC'

/** The volume mount every subcontainer uses. */
export const mounts = () =>
  sdk.Mounts.of().mountVolume({
    volumeId: 'main',
    subpath: null,
    mountpoint: '/data',
    readonly: false,
  })

/**
 * The web UI's HTTPS addresses, best first: a public domain (a certificate phones trust), then
 * the LAN `.local` address, then any other address. The server answers at all of them; the
 * "Choose Link Address" action picks which one links are built from.
 */
export const uiAddresses = (effects: T.Effects) =>
  sdk.serviceInterface.getOwn(effects, 'ui', (i) => {
    const info = i?.addressInfo
    if (!info) return [] as string[]
    const domain = info
      .filter({ visibility: 'public', kind: 'domain', predicate: (h) => h.ssl })
      .format()
    const lan = info.filter({ kind: 'mdns', predicate: (h) => h.ssl }).format()
    const ssl = info.filter({ predicate: (h) => h.ssl }).format()
    const all = info.format()
    return usableAddresses([...domain, ...lan, ...ssl, ...all])
  })
