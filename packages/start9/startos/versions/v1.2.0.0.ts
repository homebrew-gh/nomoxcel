import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_2_0_0 = VersionInfo.of({
  version: '1.2.0:0',
  releaseNotes: {
    en_US:
      'Catch up after moves: under UTXO, add the wallet your bitcoin is in now (an Unchained or Caravan wallet configuration file, a descriptor or an xpub). Your own Mempool follows it back to the coins recorded here, and you approve each move it finds. Coins keep their purchases and get their real transaction ids. The wallet setup is kept encrypted on your server and never shown again. A coin whose recorded amount is slightly off can be corrected.',
  },
  // The records are kept the same way as in 1.0.0; a wallet's setup is one more encrypted row, which
  // an older version leaves alone.
  migrations: { up: async () => {}, down: async () => {} },
})
