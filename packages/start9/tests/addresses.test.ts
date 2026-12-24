import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserAddresses, usableAddresses } from '../startos/addresses.ts'

test('every address a browser can open is kept once, in order', () => {
  const good = [
    'https://money.example.com',
    'https://box.local:49443',
    'https://192.168.1.50:49443',
    'https://[fd00::5]:49443',
    'http://abcdefexample.onion',
  ]
  assert.deepEqual(usableAddresses([...good, 'https://box.local:49443/']), good)
})

test('an address the server would refuse to start with is left out', () => {
  // StartOS lists a link-local IPv6 address with its network card's number.
  assert.deepEqual(
    usableAddresses([
      'https://box.local:49443',
      'https://[fe80::1%2]:49443',
      'nomoxcel.startos:3000',
      '',
    ]),
    ['https://box.local:49443'],
  )
})

test("Mempool's addresses are the ones a browser can open, https first", () => {
  assert.deepEqual(
    browserAddresses([
      'http://mempool.startos:8080',
      'http://localhost:8080',
      'http://127.0.0.1:8080',
      'http://box.local:4080',
      'https://box.local:4443',
      'https://192.168.1.50:4443/',
    ]),
    [
      'https://box.local:4443',
      'https://192.168.1.50:4443',
      'http://box.local:4080',
    ],
  )
})
