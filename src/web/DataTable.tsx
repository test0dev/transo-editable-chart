import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { errorMessage } from './dom'
import type { ChartData, ChartEdit } from './types'

const roleNames: Record<string, string> = { x: 'X 轴', y: 'Y 轴', z: 'Z 轴', group: '分组', value: '颜色数值', error: '误差', duration: '时长', size: '点面积', other: '第二曲线' }
export interface TableHandle { finish(): Promise<boolean> }
type Cell = Extract<ChartEdit, { kind: 'cell' }>
interface Props {
  ref: Ref<TableHandle>
  id: string
  data: ChartData
  commit: (edit: Cell) => Promise<{ revision: string }>
}

export function DataTable({ ref, id, data, commit }: Props) {
  const mapping = useMemo(() => {
    if (Object.keys(data.style.mapping).length || !data.svg) return data.style.mapping
    const doc = new DOMParser().parseFromString(data.svg, 'image/svg+xml')
    const description = doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'description')[0]
    try { return JSON.parse(description?.textContent ?? '{}').mapping ?? {} }
    catch { return {} }
  }, [data.style.mapping, data.svg])
  const [cell, setCell] = useState<Cell | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<Promise<boolean> | null>(null)
  const composing = useRef(false)
  const saveAfterComposition = useRef(false)
  const closing = useRef(false)
  const latest = useRef(data)
  const revision = useRef(data.revision)
  useLayoutEffect(() => { latest.current = data; revision.current = data.revision }, [data])
  const failed = useRef<string | null>(null)
  useLayoutEffect(() => { input.current?.focus(); input.current?.select() }, [cell])

  function close(restoreFocus: boolean) {
    closing.current = true
    const field = input.current
    if (restoreFocus && field === document.activeElement) field?.closest('td')?.focus()
    setCell(null)
    setError('')
    failed.current = null
  }

  function save(restoreFocus = false): Promise<boolean> {
    if (pending.current) return pending.current
    if (closing.current || !input.current || !cell) return Promise.resolve(true)
    if (composing.current) { saveAfterComposition.current = true; return Promise.resolve(false) }
    const value = input.current.value.trim()
    if (value === failed.current) return Promise.resolve(false)
    if (value === cell.previous) { close(restoreFocus); return Promise.resolve(true) }
    setBusy(true)
    pending.current = commit({ ...cell, value }).then(result => {
      revision.current = result.revision
      close(restoreFocus)
      return true
    }, cause => {
      failed.current = value
      setError(errorMessage(cause))
      return false
    }).finally(() => { pending.current = null; setBusy(false) })
    return pending.current
  }

  useImperativeHandle(ref, () => ({ finish: save }))
  async function edit(row: number, column: string) {
    if (cell?.row === row && cell.column === column) return
    if (cell && !await save()) return
    const previous = latest.current.rows[row]?.[latest.current.headers.indexOf(column)]
    if (previous === undefined) return
    closing.current = false
    composing.current = saveAfterComposition.current = false
    failed.current = null
    setError('')
    setCell({ kind: 'cell', row, column, previous, value: previous, revision: revision.current })
  }

  return <div className="data-panel">
    <div className="table-head flex items-center justify-between gap-2.5"><strong id="source">{id}</strong><span id="dimensions">{data.rows.length} 行 · {data.headers.length} 列</span></div>
    <div className="max-h-[62vh] overflow-auto"><table className="w-full border-separate border-spacing-0 text-left text-sm tabular-nums"><thead><tr>{data.headers.map(column =>
      <th className="sticky top-0 z-1 text-left" scope="col" key={column}>{column}{Object.entries(mapping).filter(([, name]) => name === column)
        .map(([role]) => <small key={role}>{roleNames[role] ?? role}</small>)}</th>
    )}</tr></thead><tbody>{data.rows.map((row, i) => <tr key={i}>{row.map((value, j) => {
      const column = data.headers[j]
      const editing = cell?.row === i && cell.column === column
      return <td className="cursor-text whitespace-nowrap" key={column} tabIndex={0} onDoubleClick={() => void edit(i, column)}
        onKeyDown={e => { if (e.target === e.currentTarget && e.key === 'Enter') { e.preventDefault(); void edit(i, column) } }}
        onMouseLeave={editing ? () => void save() : undefined}>
        {editing ? <><input ref={input} defaultValue={cell.previous} readOnly={busy}
          aria-label={'编辑第 ' + (i + 1) + ' 行 ' + column} aria-invalid={!!error}
          onBlur={() => void save()} onInput={() => { failed.current = null; setError('') }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false; if (saveAfterComposition.current) { saveAfterComposition.current = false; void save() } }}
          onKeyDown={e => {
            if (composing.current || e.nativeEvent.isComposing || busy) return
            if (e.key === 'Escape') { e.preventDefault(); close(true) }
            if (e.key === 'Enter') { e.preventDefault(); void save(true) }
          }} /><div className="error" role="alert">{error}</div></> : value}
      </td>
    })}</tr>)}</tbody></table></div>
    <p className="note">双击单元格编辑。移出单元格、切换焦点或按 Enter 自动保存，Esc 取消。</p>
  </div>
}
