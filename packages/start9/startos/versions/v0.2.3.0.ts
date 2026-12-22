import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const v_0_2_3_0 = VersionInfo.of({
  version: '0.2.3:0',
  releaseNotes: {
    en_US:
      'Fixes UTXO multi-select so purchase-assigned coins can be consolidated or moved, keeps Transfer / consolidate visible, and enlarges the provenance window.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
