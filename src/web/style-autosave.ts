import type { StyleChange, StyleValue } from './types'

interface Batch {
  edits: Map<string, StyleChange>
  saving: boolean
  done?: Promise<void>
  timer?: ReturnType<typeof setTimeout>
  error: string
}

function group(path: string[]) {
  return JSON.stringify(path[0] === 'mapping' ? ['mapping'] : path[0] === 'axes' ? path.slice(0, 2) : path)
}

export class EditConflict extends Error {}

// Keep pending values visible while Matplotlib renders an earlier edit.
export class StyleAutosave {
  private batches = new Map<string, Batch>()

  private send: (changes: StyleChange[]) => Promise<void>
  private update: () => void

  constructor(send: (changes: StyleChange[]) => Promise<void>, update: () => void) {
    this.send = send
    this.update = update
  }

  value(path: string[], saved: StyleValue) {
    const edit = this.batches.get(group(path))?.edits.get(JSON.stringify(path))
    return edit ? edit.value : saved
  }

  error(path?: string[]) {
    if (path) return this.batches.get(group(path))?.error ?? ''
    return [...this.batches.values()].map(batch => batch.error).filter(Boolean).join('\n')
  }

  schedule(changes: StyleChange[], delay: number) {
    const key = group(changes[0].path)
    const batch = this.batches.get(key) ?? { edits: new Map<string, StyleChange>(), saving: false, error: '' }
    this.batches.set(key, batch)
    batch.error = ''
    for (const change of changes) {
      const field = JSON.stringify(change.path)
      const previous = batch.edits.get(field)?.previous
      batch.edits.set(field, { ...change, previous: previous === undefined ? change.previous : previous })
    }
    clearTimeout(batch.timer)
    batch.timer = setTimeout(() => {
      batch.timer = undefined
      void this.save(key, batch)
    }, delay)
  }

  flush() {
    for (const [key, batch] of this.batches) {
      if (batch.timer === undefined) continue
      clearTimeout(batch.timer)
      batch.timer = undefined
      void this.save(key, batch)
    }
  }

  async finish(): Promise<boolean> {
    do {
      this.flush()
      await Promise.all([...this.batches.values()].map(batch => batch.done))
    } while ([...this.batches.values()].some(batch => batch.saving || batch.timer !== undefined))
    return !this.error()
  }

  private async save(key: string, batch: Batch) {
    if (batch.saving) return
    batch.saving = true
    let complete!: () => void
    batch.done = new Promise(resolve => { complete = resolve })
    const snapshot = [...batch.edits]
    try {
      const changes = snapshot.map(([, change]) => change).filter(change => change.value !== change.previous)
      if (changes.length) await this.send(changes)
      for (const [field, sent] of snapshot) {
        const latest = batch.edits.get(field)!
        if (latest.value === sent.value) batch.edits.delete(field)
        else latest.previous = sent.value
      }
    } catch (cause) {
      // A correction made during a failed render should still be tried.
      if (cause instanceof EditConflict) {
        batch.edits.clear()
        batch.error = cause.message
      } else if (snapshot.every(([field, sent]) => batch.edits.get(field) === sent) && snapshot.length === batch.edits.size) {
        batch.error = cause instanceof Error ? cause.message : String(cause)
      }
    } finally {
      batch.saving = false
      if (!batch.edits.size) {
        clearTimeout(batch.timer)
        batch.timer = undefined
        if (!batch.error) this.batches.delete(key)
      } else if (!batch.error && batch.timer === undefined) {
        void this.save(key, batch)
      }
      this.update()
      complete()
    }
  }
}
