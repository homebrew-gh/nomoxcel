import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_6_0_0 = VersionInfo.of({
  version: '1.6.0:0',
  releaseNotes: {
    en_US:
      'A tidier UTXO tab, with Coins, Activity and Tools behind a switch at the top. Notices on your phone are now set up in Settings, where you also see which relay they use. Coming from 1.3.0 or older, make a StartOS backup first: those versions cannot open the records after this one has run.',
  },
  migrations: { up: async () => {}, down: async () => {} },
})
