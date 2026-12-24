import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relayForPhones, relayForServer } from '../startos/relay.ts'

const urls = [
  'ws://box.local:4080',
  'wss://box.local:4443/',
  'ws://nostr-rs-relay.startos:8080',
  'ws://127.0.0.1:8080',
  'http://box.local:4080',
  'not an address',
  'ws://abcdefexample.onion',
  'wss://192.168.1.50:4443',
  'wss://startos.internal:4443',
  'ws://startos.internal:4080',
  'wss://relay.example.com',
]

test('the server uses the relay over the inner network', () => {
  assert.equal(relayForServer(urls), 'ws://nostr-rs-relay.startos:8080')
  assert.equal(relayForServer([]), 'ws://nostr-rs-relay.startos:8080')
})

test('phones are given only addresses they can open, a domain first, then encrypted', () => {
  assert.deepEqual(relayForPhones(urls), [
    'wss://relay.example.com',
    'wss://box.local:4443',
    'wss://192.168.1.50:4443',
    'ws://box.local:4080',
    'ws://abcdefexample.onion',
  ])
})
