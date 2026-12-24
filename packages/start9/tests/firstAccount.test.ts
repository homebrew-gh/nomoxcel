import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstAccountArgs } from '../startos/firstAccount.ts'

const npub = 'a'.repeat(64)

test('the first account always gets a password', () => {
  for (const key of [null, npub]) {
    const args = firstAccountArgs({
      username: 'owner',
      household: 'The Lake House',
      npub: key,
    })
    assert.ok(args.includes('--password-stdin'), `npub: ${key}`)
    assert.equal(args[args.indexOf('--household') + 1], 'the-lake-house')
    assert.equal(args[args.indexOf('--title') + 1], 'The Lake House')
  }
})

test('an npub is linked when there is one', () => {
  const args = firstAccountArgs({ username: 'owner', household: 'Home', npub })
  assert.equal(args[args.indexOf('--npub') + 1], npub)
  assert.ok(
    !firstAccountArgs({
      username: 'owner',
      household: 'Home',
      npub: null,
    }).includes('--npub'),
  )
})
