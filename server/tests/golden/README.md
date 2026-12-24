# The golden export

`export.zip` was made by the relay app's own code, on made-up data: its functions bought, assigned,
linked, sold and moved, and its exporter encrypted the result to a key it made and forgot, and
exported it from a fake relay. Nothing in it is real.

- `reconcile.txt`: the figures a separate script worked out from the zip. The importer's report must
  agree (`tests/golden.rs`).
- `records.json`: the relay web app's own reading of the zip. The web app must show the same from
  the server (`apps/web/web/tests/records.test.ts`).

The relay app is gone, so none of these can be made again from today's code. The last commit that
could make them is `afd924f`: `make-golden.ts` and `reconcile-backup.ts` in `apps/web/web/scripts`,
and the `make_golden_zip` test in `apps/web/server`. `records.json` is what that commit's
`parseRelayData` returns for the zip's events, without its counts and errors (there were none).
