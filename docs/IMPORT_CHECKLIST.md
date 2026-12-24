# Import checklist

How to move your data from the relays to NoMoXcel's own server: from version 0.2.4 on a Start9 to 1.0.0 or later.

The relays stay as they are throughout. The export zip holds your coins, purchases and cost basis in
plain text: keep it private, and don't send it to anyone. Nothing here ever needs your wallet's seed
words.

**Before the update**

1. Confirm your Nostr key is also held in a signer (Amber or a browser extension), and copy your
   **npub**. You need it in step 6.
2. Open the current app and let it finish loading. Make a last zip: Settings, **Export everything**. It
   should say the export is complete. **From here on, enter nothing in the current app**, on the
   Start9 or the phone: it wouldn't reach the new one.
3. Leave the Summary tab open in that browser, or take a screenshot of it. After the update the old app
   isn't there to look at.
4. In StartOS, make a backup that includes NoMoXcel.

**The update**

5. StartOS, **Sideload**, and choose the package. It says it updates NoMoXcel to that version. If it says it
   will delete anything, stop and ask.
6. Stop NoMoXcel if it is running. Under its **Actions**, run **Create First Account**: a username, your
   npub, and a household name. It shows a password once. **Save it.**
7. Start NoMoXcel, wait until the Web UI is ready, open it at its `https://` address and sign in.

**The import**

8. Settings, **Import from the old app**, choose the zip, **Check the zip**. Nothing changes yet. No figure
   should be marked as differing, and nothing should be under "Must be put right first".
9. Compare the "Everything" rows with the old Summary. "Sats held, less their fees" is the old app's
   Spendable sats.
10. **Import now.** It should say "Imported", with the same figures.
11. Press **Check the zip** once more. "To add" should be 0 on every line.
12. Open at least three coins and three purchases, and check them against your own records. The Summary's total is now a little higher than the old one: a note there says why.
13. Make a StartOS backup of the new version.
14. That's it: the import is verified.

**Later**

15. Keep the zip somewhere safe and private. It is your copy of what was on the relays.
16. When you're sure you won't go back, run **Remove Old Key** under Actions. The old version's locked key
    goes from the Start9.

**If something is wrong**, stop and ask. You can always go back: sideload 0.2.4 again and unlock it with
your old passphrase. It reads your relays as before, and what you imported stays on the server for when
you return. This stops working once you run **Remove Old Key**, and then 0.2.4 needs your key again.

## Reading the report

`utxos #12` means the twelfth coin in the export. Coins with no txid import fine, and you can add the
txids later.

| List | What it means | What to do |
|---|---|---|
| `problems` | The import stopped and wrote nothing | Stop, and find out why |
| `not_shown` | The old app hid this entry because something in it was broken. It isn't imported as a record, but its content is kept | Look at it before importing |
| `accepted_missing` | A part of a list was missing and the import was told to go on | Stop, and find out why |
| `spent_but_still_listed` | A coin was sold, but the old Summary tab still counted it. The new server doesn't, so its totals leave it out | Expect the old Summary tab to be higher by that coin |
| `dangling_refs` | It points at something that no longer exists, like a deleted fund | Usually nothing |
| `groups_without_allocations` | An older purchase group that doesn't say how many sats came from each purchase. It is counted the way the old app counted it, which can leave a purchase out of a coin's cost | They can be corrected in the new app |
| `purchases_used_elsewhere` | A purchase is marked as used, but no coin's cost includes it. It stays marked as used, as in the old app | The cost basis of a coin may be too low because of it |
| `kept_times` | A date also had a time. The date is used and the time is kept as a note | Nothing |
| `unknown_fields` | Something extra was in the entry. It is kept as a note | Nothing |
