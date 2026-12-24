import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_5_1_0 = VersionInfo.of({
  version: '1.5.1:0',
  releaseNotes: {
    en_US:
      'Notices have a Send a test button, so you can check at any time that they still reach your phone. Coming from 1.3.0 or older, make a StartOS backup first: those versions cannot open the records after this one has run.',
  },
  migrations: { up: async () => {}, down: async () => {} },
})
