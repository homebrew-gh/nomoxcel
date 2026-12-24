import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_7_1_0 = VersionInfo.of({
  version: '1.7.1:0',
  releaseNotes: {
    en_US:
      'Needs attention on Home now names the coin and the sats without a purchase, and opens the list on that coin. From 1.7.0: a new Home: what your bitcoin is worth on top, what needs attention, how much you have held over a year, and a table to compare wallets, funds and years bought. The yearly return now counts each purchase from its own day, the chart follows your bitcoin through moves, and sales show real figures. Coming from 1.3.0 or older, make a StartOS backup first: those versions cannot open the records after this one has run.',
  },
  migrations: { up: async () => {}, down: async () => {} },
})
