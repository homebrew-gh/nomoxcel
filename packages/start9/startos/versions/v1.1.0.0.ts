import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_1_0_0 = VersionInfo.of({
  version: '1.1.0:0',
  releaseNotes: {
    en_US:
      "Find the transaction id of each coin: under UTXO, your own Mempool looks up the address a coin was received at and suggests the payment, and you pick the right one. It needs the Mempool service with an Electrum server such as Fulcrum behind it, and never asks a public one. Saved ids can be checked, opened on your Mempool and removed. Also: the tax export's year is always the one shown.",
  },
  // The records are kept the same way as in 1.0.0.
  migrations: { up: async () => {}, down: async () => {} },
})
