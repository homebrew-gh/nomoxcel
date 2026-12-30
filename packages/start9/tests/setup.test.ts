import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { asksForFirstAccount } from '../startos/firstAccount.ts'

// The packed bundle, as StartOS runs it: `npm run build` first.
const { init } = createRequire(import.meta.url)('../javascript/index.js')

/** Runs the package's own init and answers with the tasks it raised. */
async function tasksAfter(kind: string | null): Promise<any[]> {
  const tasks: any[] = []
  const effects: any = new Proxy(
    {},
    {
      get: (_, name) => {
        if (name === 'then') return undefined
        if (name === 'child') return () => effects
        if (name === 'isInContext') return true
        if (name === 'onLeaveContext') return () => {}
        if (name === 'getDataVersion')
          return async () => (kind === 'install' ? null : '1.8.0:0')
        if (name === 'action')
          return new Proxy(
            {},
            {
              get: (_, call) => async (options: unknown) => {
                if (call === 'createTask') tasks.push(options)
                return null
              },
            },
          )
        return async () => null
      },
    },
  )
  await init({ effects, kind })
  return tasks
}

test('a new install asks for the first account, and holds the start until it is made', async () => {
  const [task, ...others] = await tasksAfter('install')
  assert.equal(others.length, 0)
  assert.equal(task.actionId, 'create-admin')
  assert.equal(task.severity, 'critical')
  assert.equal(task.reason, 'Create your account before starting NoMoXcel.')
})

test('an update and a plain restart never ask', async () => {
  for (const kind of ['update', null])
    assert.deepEqual(await tasksAfter(kind), [], `${kind}`)
})

// Restoring runs the server's own command, so only the rule is tried here.
test('nor does a restore', () => {
  assert.equal(asksForFirstAccount('install'), true)
  assert.equal(asksForFirstAccount('restore'), false)
})
