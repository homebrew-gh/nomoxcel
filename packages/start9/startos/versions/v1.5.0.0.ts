import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_5_0_0 = VersionInfo.of({
  version: '1.5.0:0',
  releaseNotes: {
    en_US:
      'Notices can come as private Nostr messages: under UTXO, Watch your coins, choose Set up notices. If the Nostr RS Relay service is installed it is filled in for you, and you can use other relays instead. It is off until you set it up. Settings shows your whole npub, ready to copy. Coming from 1.3.0 or older, make a StartOS backup first: those versions cannot open the records after this one has run.',
  },
  migrations: { up: async () => {}, down: async () => {} },
})
