import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

// The packed bundle, as StartOS reads it: `npm run build` first.
const { manifest } = createRequire(import.meta.url)('../javascript/index.js')

test('0.2.4 and every version since can be updated to this version, and installed again after it', () => {
  assert.equal(manifest.version, '1.8.0:0')
  assert.equal(manifest.canMigrateFrom, '<=1.8.0:0')
  assert.equal(manifest.canMigrateTo, '>=0.2.4:0 && <=1.8.0:0')
})

test('Mempool and the Nostr relay are both optional', () => {
  assert.deepEqual(Object.keys(manifest.dependencies), ['mempool', 'nostr-rs-relay'])
  assert.equal(manifest.dependencies.mempool.optional, true)
  assert.equal(manifest.dependencies['nostr-rs-relay'].optional, true)
})
