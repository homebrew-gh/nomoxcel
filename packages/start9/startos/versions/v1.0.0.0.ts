import { VersionInfo } from '@start9labs/start-sdk'

export const v_1_0_0_0 = VersionInfo.of({
  version: '1.0.0:0',
  releaseNotes: {
    en_US:
      'NoMoXcel now runs its own server on your StartOS box and keeps your records there, instead of on Nostr relays. Bring them across with the zip from Export everything: run Create First Account with the npub the zip was made with, sign in with the password it shows, and import the zip under Settings. New: sign in with a password or a Nostr key; add the transaction id that proves each coin; sell a coin before its transaction id is known; the total counts every sat you hold; other people can join your household; the bitcoin price can come from your own Mempool. Nothing on your relays is deleted, and 0.2.4 can be installed again. The Android app still works with the relays only.',
  },
  migrations: {
    // 0.2 kept its records on relays, and its sealed key and settings in files beside where the new
    // server makes its folder. Neither version reads the other's files, so there is nothing to change
    // on the way up, or on the way back to 0.2.4. The Remove Old Key action ends the way back.
    up: async () => {},
    down: async () => {},
  },
})
