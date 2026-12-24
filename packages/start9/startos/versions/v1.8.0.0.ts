import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_8_0_0 = VersionInfo.of({
  version: '1.8.0:0',
  releaseNotes: {
    en_US:
      'FiatLife can now count each of your bitcoin wallets in your net worth. Make a key under Settings, FiatLife, and paste it into FiatLife, which needs a version that takes it. The key reads wallet names and totals, and nothing else. Coming from 1.3.0 or older, make a StartOS backup first: those versions cannot open the records after this one has run.',
  },
  migrations: { up: async () => {}, down: async () => {} },
})
