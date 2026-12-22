import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const v_0_2_2_0 = VersionInfo.of({
  version: '0.2.2:0',
  releaseNotes: {
    en_US:
      'Adds UTXO provenance tracking for internal wallet transfers and consolidations, including preserved purchase lots, network-fee allocation, partial transfers, immutable spend snapshots, navigable history, and wallet archival.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
