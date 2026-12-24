import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_5_2_0 = VersionInfo.of({
  version: '1.5.2:0',
  releaseNotes: {
    en_US:
      'Notices sent as Nostr messages now arrive through relays that greet first, such as nos.lol, and a relay that refuses one is reported. Coming from 1.3.0 or older, make a StartOS backup first: those versions cannot open the records after this one has run.',
  },
  migrations: { up: async () => {}, down: async () => {} },
})
