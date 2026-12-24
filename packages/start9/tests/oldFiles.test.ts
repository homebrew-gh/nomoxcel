import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { removeOldFiles } from '../startos/oldFiles.ts'

test("only the old version's files are removed, and only when the key is saved elsewhere", async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nomoxcel-old-'))
  const path = (name: string) => join(dir, name)
  try {
    const old = ['btc_usd_history.json', 'cookie.key', 'state.json']
    for (const name of [...old, 'startos.json'])
      await writeFile(path(name), 'made up')
    await mkdir(path('server'))
    await writeFile(path('server/nomoxcel.db'), 'made up')

    await assert.rejects(removeOldFiles(path, false), /Nothing was removed/)
    assert.equal((await readdir(dir)).length, 5)

    assert.equal(await removeOldFiles(path, true), 3)
    assert.deepEqual((await readdir(dir)).sort(), ['server', 'startos.json'])
    assert.deepEqual(await readdir(path('server')), ['nomoxcel.db'])
    assert.equal(await removeOldFiles(path, true), 0)
  } finally {
    await rm(dir, { recursive: true })
  }
})
