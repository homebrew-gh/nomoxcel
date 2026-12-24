import { IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'

export const v_0_2_4_0 = VersionInfo.of({
  version: '0.2.4:0',
  releaseNotes: {
    en_US:
      'Adds Settings > Export everything: one zip with every NoMoXcel record on your relays, for moving to the new NoMoXcel server. The zip holds your data in plain text, so keep it private.',
  },
  migrations: {
    up: async () => {},
    down: IMPOSSIBLE,
  },
})
