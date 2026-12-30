import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_9_0_0 = VersionInfo.of({
  version: '1.9.0:0',
  releaseNotes: {
    en_US:
      'Setting up is easier. A new install asks you to create your account before the first start, sign-in puts the password first, and Home shows what to do next. You can change your password in Settings. Android app 1.2.0 finds your server by scanning the code StartOS shows for its address. Coming from 1.3.0 or older, make a StartOS backup first: those versions cannot open the records after this one has run.',
  },
  migrations: { up: async () => {}, down: async () => {} },
})
