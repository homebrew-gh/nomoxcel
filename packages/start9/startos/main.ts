import { browserAddresses } from './addresses'
import { storeJson } from './fileModels/store.json'
import { i18n } from './i18n'
import {
  mempoolInterfaceId,
  mempoolInternalUrl,
  mempoolPackageId,
} from './mempool'
import {
  relayForPhones,
  relayForServer,
  relayInterfaceId,
  relayPackageId,
} from './relay'
import { sdk } from './sdk'
import { mounts, timezone, uiAddresses, uiPort } from './utils'

export const main = sdk.setupMain(async ({ effects }) => {
  console.info(i18n('Starting NoMoXcel'))

  // Reading both with const() restarts the server when either changes.
  const chosen = (await storeJson.read((s) => s.publicUrl).const(effects)) ?? ''
  const addresses = (await uiAddresses(effects).const()) ?? []
  const publicUrl = chosen || addresses[0] || `http://localhost:${uiPort}`
  // The server answers at every address StartOS gives the web UI (LAN, StartTunnel, Tor, …);
  // the chosen one is only what links (invitations, password resets) are built from.
  const also = addresses.filter((a) => a !== publicUrl)
  console.info(
    `Link address: ${publicUrl}; also answering at: ${also.join(', ') || 'none'}`,
  )

  // Only set when Mempool is installed, so the server doesn't wait on a dead host.
  const mempoolAt =
    (await sdk.serviceInterface
      .get(
        effects,
        { id: mempoolInterfaceId, packageId: mempoolPackageId },
        (i) =>
          i?.addressInfo
            ? {
                all: i.addressInfo.format(),
                web: i.addressInfo.nonLocal.format(),
              }
            : null,
      )
      .const()) ?? null
  const mempoolUrls = mempoolAt?.all
  const mempool = mempoolUrls
    ? (mempoolUrls.find(
        (u) => u.startsWith('http://') && u.includes('.startos'),
      ) ?? mempoolInternalUrl)
    : null

  // Only set when the relay is installed; a person still has to choose it for their notices.
  const relayAt =
    (await sdk.serviceInterface
      .get(effects, { id: relayInterfaceId, packageId: relayPackageId }, (i) =>
        i?.addressInfo
          ? {
              all: i.addressInfo.format(),
              phones: i.addressInfo.nonLocal.format(),
            }
          : null,
      )
      .const()) ?? null

  const subcontainer = await sdk.SubContainer.of(
    effects,
    { imageId: 'main' },
    mounts(),
    'nomoxcel-sub',
  )

  return sdk.Daemons.of(effects).addDaemon('primary', {
    subcontainer,
    exec: {
      command: ['/usr/local/bin/nomoxcel-run', 'serve'],
      env: {
        NOMOXCEL_PUBLIC_URL: publicUrl,
        NOMOXCEL_ALSO_URLS: also.join(','),
        NOMOXCEL_TIMEZONE: timezone,
        // The server refuses private addresses unless they are listed.
        ...(mempool
          ? {
              NOMOXCEL_MEMPOOL_URL: mempool,
              NOMOXCEL_OUTBOUND_ALLOW: new URL(mempool).hostname,
              // Only for the links that open a transaction there.
              NOMOXCEL_MEMPOOL_WEB_URLS: browserAddresses(
                mempoolAt?.web ?? [],
              ).join(','),
            }
          : {}),
        ...(relayAt
          ? {
              NOMOXCEL_NOSTR_RELAY: relayForServer(relayAt.all),
              NOMOXCEL_NOSTR_RELAY_ADDRESSES: relayForPhones(
                relayAt.phones,
              ).join(','),
            }
          : {}),
      },
    },
    ready: {
      display: i18n('Web UI'),
      fn: async () => {
        try {
          const res = await fetch(`http://localhost:${uiPort}/api/v1/health`)
          return res.ok
            ? {
                result: 'success',
                message: i18n('The NoMoXcel web UI is ready'),
              }
            : {
                result: 'failure',
                message: i18n('The NoMoXcel web UI is not ready'),
              }
        } catch {
          return { result: 'starting', message: i18n('Starting NoMoXcel') }
        }
      },
    },
    requires: [],
  })
})
