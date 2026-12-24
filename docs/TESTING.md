# Testing

No production keys or real UTXOs in tests. Keys are generated in the test, and all other data is visibly
made up.

| Part | Commands | What they cover |
|---|---|---|
| Server | `cd server && cargo test --locked && cargo clippy --locked -- -D warnings` | The rules in [INVARIANTS.md](../INVARIANTS.md), the API against [openapi.json](openapi.json), the importer on made-up exports |
| Web app | `cd apps/web/web && npm test && npm run typecheck && npm run build` | `src/**/*.test.ts` is the app's own maths. `tests/` runs the app's code against a real server, so run `cargo build --locked` in `server/` first |
| Start9 package | `cd packages/start9 && npm run check && npm test && make test-image` | Versions, addresses, the first account; then the real image on made-up data |
| Android | `cd apps/android && ./gradlew test` | JVM tests, against a real server and the shared vectors, so run `cargo build --locked` in `server/` first |

`docs/vectors/` holds worked examples that the server, the web app and the Android app must all agree with (rule N6).
`server/tests/golden/` holds an export made by the old relay app, and that app's own reading of it.
