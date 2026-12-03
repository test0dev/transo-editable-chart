import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { StyleAutosave } from '../src/web/style-autosave.js'

test('leaving a project waits for the pending style and edits made during its save', async () => {
  const releases: (() => void)[] = []
  const sent: string[] = []
  const save = new StyleAutosave(async changes => {
    sent.push(String(changes[0].value))
    await new Promise<void>(resolve => { releases.push(resolve) })
  }, () => {})
  save.schedule([{ path: ['title'], previous: 'Before', value: 'First' }], 10_000)
  let finished = false
  const leaving = save.finish().then(ok => { finished = true; return ok })
  await setImmediate()
  assert.deepEqual(sent, ['First'])
  save.schedule([{ path: ['title'], previous: 'Before', value: 'Second' }], 10_000)
  releases[0]()
  await setImmediate()
  assert.deepEqual(sent, ['First', 'Second'])
  assert.equal(finished, false)
  releases[1]()
  assert.equal(await leaving, true)
})

test('a failed style save keeps the project open and exposes its error', async () => {
  const save = new StyleAutosave(async () => { throw Error('Could not save') }, () => {})
  save.schedule([{ path: ['title'], previous: 'Before', value: 'After' }], 10_000)
  assert.equal(await save.finish(), false)
  assert.equal(save.error(), 'Could not save')
})
