import test from 'node:test'
import assert from 'node:assert/strict'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { tsImport } from 'tsx/esm/api'
import { makeTempDir } from './helpers.mjs'

const { watchFixture } = await tsImport('../engine/fixture-watch.ts', import.meta.url)
const { loadSamples } = await tsImport('../engine/sample-file.ts', import.meta.url)

async function until(condition) {
  const deadline = Date.now() + 4000
  while (!condition() && Date.now() < deadline) await sleep(5)
  assert.ok(condition())
}

test('fixture polling recovers a missing file and stopping cancels scheduled work', async t => {
  const path = join(await makeTempDir(t, 'element-watch-'), 'manifest.json')
  let calls = 0
  const stop = watchFixture(path, () => calls++)
  try {
    await until(() => calls > 0)
    const before = calls
    await writeFile(path, '{}')
    await until(() => calls > before)
    await writeFile(path, '{"props":{}}')
  } finally {
    stop()
  }
  const stopped = calls
  await writeFile(path, '{}')
  await sleep(350)
  assert.equal(calls, stopped)
})

test('samples keep following the latest inode across a burst of replacements and subsequent writes', async t => {
  const root = await makeTempDir(t, 'element-watch-replace-')
  const path = join(root, 'samples.json')
  const temp = join(root, 'save.tmp')
  const contents = id => JSON.stringify({ props: { id } })
  await writeFile(path, contents(0))
  const samples = await loadSamples(path)
  const stop = samples.watch()
  try {
    const at = id => until(() => samples('Card.tsx').id === id)
    for (let id = 1; id <= 12; id++) {
      await writeFile(temp, contents(id))
      await rename(temp, path)
      if (id % 4 === 0) await at(id)
    }
    await writeFile(path, contents(13))
    await at(13)
    await unlink(path)
    await writeFile(path, contents(14))
    await at(14)
  } finally {
    stop()
  }
})
