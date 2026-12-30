export const short = {
  en_US: 'Bitcoin UTXOs, purchases and cost basis, on your own server.',
}

export const long = {
  en_US:
    'NoMoXcel keeps track of what you paid for your bitcoin: purchases, the coins they became, moves between wallets, sales, and the figures a tax return asks for. This package runs the NoMoXcel server on your StartOS box: your records stay here, in one database that StartOS backs up. It never holds or asks for keys or seed words, and can’t spend. Sign in with a username and password, or with a Nostr key if you already have one. Part of the homebrew suite beside FiatLife, CypherLog and ERV.',
}

export const installAlert = {
  en_US:
    'StartOS asks you to create your account before the first start. Have your password manager ready: the password is shown only once. Trust this server’s root certificate on each phone and computer too, so its https addresses open.',
}

export const uninstallAlert = {
  en_US:
    'Uninstalling deletes your NoMoXcel records from this server. Make a StartOS backup first if you want to keep them.',
}

export const updateAlert = {
  en_US:
    'Coming from 0.2: this version keeps your records on this server instead of on Nostr relays, and does not read the old ones. Before updating, open Settings in NoMoXcel and use Export everything. Keep the zip: you import it after the update. Make a StartOS backup too. Nothing on your relays is deleted. The Android app still works with the relays only, so anything entered there after the export will not appear here.',
}
