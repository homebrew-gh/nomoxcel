# Security policy

## Reporting a vulnerability

If you believe you have found a security issue in **nomoxcel-utxo**, please report it privately so we can address it before public disclosure.

**Do not** open a public GitHub issue for security-sensitive bugs.

**Preferred:** Email the maintainer (see your GitHub profile or repo description for contact) with:

- A short description of the issue
- Steps to reproduce (if applicable)
- Impact (e.g. who can see UTXO data, signing in as someone else, etc.)
- Any suggested fix or reference to NIP/spec

We will acknowledge receipt and aim to respond within a reasonable time. We may ask for more detail and will work with you on disclosure timing (e.g. after a fix is released).

## Scope

- **In scope:** Signing in and sessions, who can see which records, handling of Nostr keys, storage of UTXO metadata, the Android app's copy of the records, and any code that could leak sensitive data.
- **Out of scope:** Bitcoin key generation/spending (this project does not hold Bitcoin keys), general Nostr protocol issues (report to nostr-protocol/nips or relay implementations), and third-party relay software you host.

Thank you for helping keep nomoxcel-utxo safe for users managing private UTXO data.
