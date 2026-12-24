import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_4_0_0 = VersionInfo.of({
  version: '1.4.0:0',
  releaseNotes: {
    en_US:
      'Watch your coins: turn it on under UTXO, and your own Mempool is asked every ten minutes about the addresses saved with your coins. NoMoXcel marks a coin that was spent, offers to record the move or the sale, and lists new payments. Notices on your phone are optional and never hold an amount or an address. Nothing is recorded by itself. Make a StartOS backup first: versions 1.0.0 to 1.3.0 cannot open the records after this one has run.',
  },
  // The server adds its new tables itself when it starts, and keeps a copy of the database from before.
  // Going down changes nothing: 0.2.4 never reads the database, and 1.0.0 to 1.3.0 refuse it unharmed.
  migrations: { up: async () => {}, down: async () => {} },
})
