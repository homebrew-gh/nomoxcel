import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_3_0_0 = VersionInfo.of({
  version: '1.3.0:0',
  releaseNotes: {
    en_US:
      'Split a coin: when one coin here is really several on the blockchain, fill in the real amounts and addresses under UTXO. Each gets a share of every purchase behind the first, with their own dates and prices, and any leftover is recorded as network fees.',
  },
  // The records are kept the same way as in 1.0.0.
  migrations: { up: async () => {}, down: async () => {} },
})
