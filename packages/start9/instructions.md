# NoMoXcel

What you paid for your bitcoin: purchases, the coins they became, moves between wallets, sales and the
figures for a tax return, kept on your own StartOS server. NoMoXcel never asks for keys or seed words,
and can't spend.

## Get started

[scrappletown.com/get-started](https://scrappletown.com/get-started/) has the same steps with more detail.

1. Trust this server's certificate on your computer (below).
2. Run **Create First Account** and choose a username. StartOS makes the password. Save both in your
   password manager, in an entry named NoMoXcel: the password is shown only once. NoMoXcel doesn't start
   before this is done. Leave the npub empty unless you already use Nostr.
3. Start NoMoXcel, open the **Web UI** at an address that begins with `https://`, and sign in.
4. Add your first purchase.
5. Make a backup: in StartOS, open **System**, then **Backups**, and choose **Create**.
6. Connect your phone (below).

## Connect your phone

1. Install the NoMoXcel Android app and trust the certificate on the phone.
2. In StartOS, open NoMoXcel and choose **Interfaces**.
3. Find the `https://` address marked **Private** under your StartTunnel gateway. If you don't use
   StartTunnel, find the `.local` one, which works only at home.
4. Click **QR** next to it and scan the code in the app. You can also type the address.
5. Sign in with the username and password you saved.

This is a different code from WireGuard's, which StartTunnel shows and the WireGuard app scans.

## Trust this server's certificate

StartOS signs its own `https://` addresses. Each phone and computer has to trust this server's root
certificate once, or NoMoXcel won't open cleanly at home or over StartTunnel. Steps for every device
are in [Start9's guide](https://docs.start9.com/start-os/trust-ca.html). In short:

1. On the device, open `http://your-server-name.local` (**http**, not https) and download the
   certificate. In StartOS it is also under **System → About this Server**.
2. **Android 13+:** Settings → Security → More security settings → Encryption & credentials → Install a
   certificate → **CA certificate** → Install anyway, and pick the file. Then use Chrome: Firefox needs
   the extra steps in the guide.
3. **iPhone:** download it in Safari, install the profile under Settings → General → VPN & Device
   Management, then turn it on under Settings → General → About → Certificate Trust Settings.
4. **Computer:** follow the guide for your system. Firefox on Linux doesn't use the system's
   certificates until `security.enterprise_roots.enabled` is **true** in `about:config`.

If another StartOS service already opens at its `https://` address on that device, this is done.

## Coming from NoMoXcel 0.2

1. **Before updating**, open NoMoXcel, let it finish loading, and under **Settings** use **Export
   everything**. The zip is your records in plain text: keep it private. Enter nothing in the old app
   afterwards.
2. Make a StartOS backup of NoMoXcel, then update. Nothing on your relays is deleted.
3. Run **Create First Account** with the **npub** the zip was made with. The import checks this. You sign
   in with the password it shows, so that key doesn't have to be in your browser.
4. Start the service, sign in, and under **Settings → Import from the old app** choose the zip. **Check
   the zip** shows what would come in, with the old app's totals beside the new ones, and changes
   nothing. Then **Import now**.
5. When everything is there and your Nostr key is safe in a signer app, run **Remove Old Key**.

The Android app needs version 1.0.0 or newer for this server. Older ones read only the relays.

## Going back to 0.2.4

Until you run **Remove Old Key**, you can install 0.2.4 over this version. It unlocks with your old
passphrase and reads your relays, as before. What you entered in this version isn't on the relays, so
0.2.4 doesn't show it, but it stays on the server and is there again when you update.

## Addresses

NoMoXcel works at every address StartOS gives its Web UI: `.local` and the LAN IP at home, StartTunnel
or a domain away from home, Tor (in Tor Browser). Use the `https://` ones: browsers won't keep you
signed in over plain `http://`. You sign in once at each. **Choose Link Address** only picks which
address goes into invitation and password-reset links.

## The bitcoin price

With the **Mempool** service installed on this server, the price comes from there. Without it, or when
it doesn't answer, NoMoXcel asks mempool.space. The request says nothing about you or your coins.

## Finding transaction ids

Under **UTXO → Tools**, **Transaction ids** lists the coins without one. **Find** looks up the address a coin was
first received at, and you pick the right payment; nothing is saved before that. It asks only the
**Mempool** service on this server, never a public one. Mempool needs an Electrum server, such as Fulcrum,
chosen in its settings, and has to be caught up.

## Catching up after moves

If your bitcoin moved to other wallets and NoMoXcel still shows the old ones, use **Catch up after moves**
under **UTXO → Tools**:

1. Add the wallet your bitcoin is in now. For a vault with several keys, such as Unchained's, that is its
   wallet configuration file. For a wallet with one key it is the xpub. Compare the addresses it shows with
   the wallet's own, then save with your password.
2. Add the wallets in between and the old ones too if you have their xpubs. It isn't required, but it makes
   the matches surer.
3. **Look for moves** follows the bitcoin back on your own Mempool. Settle what it asks, and approve each move,
   the oldest first.

If one coin here is really several on the blockchain, open it under **UTXO → Coins** and choose **Split** first.
Its purchases are shared out over the real coins.

It is all entered here, on your own server, and never sent anywhere. Never enter seed words or a private key.
It needs the same Mempool service as finding transaction ids.

## Watching your coins

Under **UTXO → Activity**, **Watch your coins** asks your own Mempool every ten minutes about the addresses saved with
your coins. It is off until you turn it on. When a coin is spent it says so and offers to record the move or the
sale, and it lists new payments to your addresses. It never records anything by itself.

The first check is a summary to go through. After that, notices can tell your phone: set them up under
**Settings → Notices on your phone**. A notice says that
something happened and where to look, never an amount, an address or which coin. There are two ways:

- **Nostr message:** a private message to your npub, for a Nostr app that reads them (NIP-17). The
  public relay nos.lol is filled in; your phone's app has to use the same one. With the **Nostr RS Relay**
  service installed you can choose that relay instead, and see the addresses to add on your phone. If its
  **Restrict Access** lists authorized pubkeys, it refuses these messages, because each is signed with a
  one-time key.
- **ntfy app:** through ntfy's server, without Nostr.

**Send a test** checks at any time that notices still reach your phone.

Only addresses saved with a coin are watched, so a wallet's new addresses aren't yet.

## Locked out

Stop the service and run **Reset an Account**. It signs that account out everywhere and gives a
one-time link to set a new password. Start the service and open the link within 24 hours.

## Backups

A version from before 1.4.0 can't open the records once 1.4.0 has run. Going back to 1.0.0–1.3.0 needs a backup
from that time; installing 1.4.0 or newer again always works.

StartOS backups carry everything: the database and settings. After a restore, every device reloads its
data from the server.
