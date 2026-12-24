import { T } from '@start9labs/start-sdk'
import { mempoolInterfaceId, mempoolPackageId } from './mempool'
import { relayInterfaceId, relayPackageId } from './relay'
import { sdk } from './sdk'

/**
 * Mempool and the Nostr relay are optional, and only reported once installed, so StartOS doesn't flag them as
 * missing. Without Mempool NoMoXcel asks mempool.space for the BTC price.
 */
export const setDependencies = sdk.setupDependencies(async ({ effects }) => {
  const installed = async (packageId: string, id: string) =>
    (await sdk.serviceInterface
      .get(effects, { id, packageId }, (i) => !!i)
      .const()) ?? false

  const deps: T.CurrentDependenciesResult<any> = {}
  if (await installed(mempoolPackageId, mempoolInterfaceId)) {
    deps[mempoolPackageId] = { kind: 'exists', versionRange: '*' }
  }
  if (await installed(relayPackageId, relayInterfaceId)) {
    deps[relayPackageId] = { kind: 'exists', versionRange: '*' }
  }
  return deps
})
