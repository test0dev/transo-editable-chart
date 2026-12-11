import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { errorMessage } from './dom'
import type { StyleAutosave } from './style-autosave'
import type { SvgTarget } from './svg-targets'
import type { ChartData, ChartEdit, ChartStyle, StyleValue } from './types'

export interface Selection {
  target: SvgTarget
  shape: SVGGraphicsElement
  original: DOMRect
  data: ChartData
}
interface Props {
  selection: Selection
  data: ChartData
  previewVersion?: string
  frame: HTMLIFrameElement
  autosave: StyleAutosave
  commit: (edit: ChartEdit) => Promise<{ revision: string }>
  onClose: () => void
}
function savedValue(style: ChartStyle, path: string[]): StyleValue {
  let value: unknown = style
  for (const key of path) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return null
    value = (value as Record<string, unknown>)[key]
  }
  return typeof value === 'string' || typeof value === 'number' ? value : null
}

type FieldProps = Pick<Props, 'autosave' | 'data'> & { path: string[]; label: string }
function ScaleField({ autosave, data, path, label }: FieldProps) {
  const field = useRef<HTMLInputElement>(null)
  const saved = savedValue(data.style, path)
  const projected = autosave.value(path, saved)
  useLayoutEffect(() => {
    const input = field.current!
    if (document.activeElement === input && (input.validity.badInput || input.valueAsNumber === projected)) return
    input.value = String(projected ?? '')
  }, [projected])
  return <label>{label}<input ref={field} type="number" step="any" placeholder="自动" onChange={e => {
    const input = e.currentTarget
    if (input.validity.badInput) { input.reportValidity(); return }
    autosave.schedule([{ path, previous: saved, value: input.value === '' ? null : input.valueAsNumber }], 500)
  }}/></label>
}

export function StyleField({ autosave, data, target, swatchOnly = false }: Pick<Props, 'autosave' | 'data'> & {
  target: Exclude<SvgTarget, {editor: 'value' | 'scale'}>
  swatchOnly?: boolean
}) {
  const { path, editor, label, fallback } = target
  const saved = savedValue(data.style, path)
  const value = autosave.value(path, saved)
  const edited = useRef(false)
  const composing = useRef(false)
  const display = String((value === '' && !edited.current ? fallback : value) ?? fallback ?? '')
  const [draft, setDraft] = useState(display)
  useEffect(() => { if (!composing.current) setDraft(display) }, [display])
  function update(value: string) {
    edited.current = true
    setDraft(value)
    if (!composing.current) autosave.schedule([{ path, previous: saved, value }], editor === 'palette' ? 0 : 500)
  }
  if (swatchOnly) {
    // The native picker expects hex, while saved styles may use named colors.
    let color = draft
    if (!/^#[0-9a-f]{6}$/i.test(color)) {
      const paint = document.createElement('canvas').getContext('2d')!
      if (fallback) paint.fillStyle = fallback
      paint.fillStyle = color
      color = paint.fillStyle
    }
    return <input type="color" aria-label={label} value={color} onChange={e => update(e.target.value)}/>
  }
  if (editor === 'palette') return <select aria-label={label} value={draft} onChange={e => update(e.target.value)}>
    {data.palettes.map(name => <option key={name}>{name}</option>)}</select>
  return <>
    {editor === 'seriesColor' && <input type="color" aria-label="选择颜色" value={/^#[0-9a-f]{6}$/i.test(draft) ? draft : '#000000'}
      onChange={e => update(e.target.value)}/>}
    <input aria-label={label} value={draft} placeholder={fallback} onChange={e => update(e.target.value)}
      onCompositionStart={() => { composing.current = true }}
      onCompositionEnd={e => { composing.current = false; update(e.currentTarget.value) }}/>
  </>
}

export function FigureEditor({ selection, data, frame, previewVersion, autosave, commit, onClose }: Props) {
  const { target, shape, original } = selection
  const inline = !['scale', 'palette', 'seriesColor'].includes(target.editor)
  const [content, setContent] = useState<HTMLDivElement | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const initial = target.editor === 'value' ? selection.data.rows[target.row][selection.data.headers.indexOf(target.column)] : ''
  const last = useRef({ value: initial, revision: selection.data.revision })
  const pending = useRef<Promise<boolean> | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const composing = useRef(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const styleError = target.editor === 'value' ? '' : autosave.error(target.editor === 'scale' ? ['axes', target.axis] : target.path)

  async function saveValue(): Promise<boolean> {
    clearTimeout(timer.current)
    if (target.editor !== 'value' || !input.current) return true
    if (composing.current) return false
    if (pending.current) {
      const ok = await pending.current
      if (!ok || !input.current) return ok
      return saveValue()
    }
    const value = input.current.value.trim()
    if (value === last.current.value) return true
    setSaving(true)
    pending.current = commit({ kind: 'cell', row: target.row, column: target.column, source: 'svg',
      value, previous: last.current.value, revision: last.current.revision }).then(result => {
      last.current = { value, revision: result.revision }
      setError('')
      return true
    }, cause => { setError(errorMessage(cause)); return false })
      .finally(() => { pending.current = null; setSaving(false) })
    return pending.current
  }
  function schedule() {
    clearTimeout(timer.current)
    setError('')
    if (!composing.current) timer.current = setTimeout(() => void saveValue(), 600)
  }
  async function close(discardInvalid = false) {
    autosave.flush()
    if (discardInvalid || await saveValue()) onClose()
  }
  useEffect(() => {
    const leave = () => { void saveValue(); autosave.flush() }
    window.addEventListener('pagehide', leave)
    return () => { window.removeEventListener('pagehide', leave); clearTimeout(timer.current) }
  }, [selection, autosave])

  useLayoutEffect(() => {
    function place() {
      const dialog = content
      if (!dialog) return
      const outer = frame.getBoundingClientRect()
      const element = shape.id ? frame.contentDocument?.getElementById(shape.id) : undefined
      const box = element?.getBoundingClientRect() ?? original
      if (inline) dialog.style.width = Math.max(140, Math.min(box.width + 40, 320, innerWidth - 16)) + 'px'
      const left = outer.left + box.left + (box.width - dialog.offsetWidth) / 2
      const below = outer.top + box.bottom + 5
      const top = inline ? outer.top + box.top + box.height / 2 - 19 :
        below + dialog.offsetHeight <= innerHeight - 8 ? below : outer.top + box.top - dialog.offsetHeight - 5
      dialog.style.left = Math.max(8, Math.min(left, innerWidth - dialog.offsetWidth - 8)) + 'px'
      dialog.style.top = Math.max(8, Math.min(top, innerHeight - dialog.offsetHeight - 8)) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    if (content) observer.observe(content)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [frame, previewVersion, shape, original, inline, content])
  return <Dialog.Root open onOpenChange={open => { if (!open) void close() }}>
    <Dialog.Portal><Dialog.Overlay className="tec-edit-overlay"/>
      <Dialog.Content ref={setContent} id="edit" className="tec-edit-popover" data-inline={inline} aria-describedby={undefined} aria-busy={saving}
        onOpenAutoFocus={e => {
          e.preventDefault()
          const field = (e.currentTarget as HTMLElement).querySelector<HTMLInputElement|HTMLSelectElement>('input:not([type=color]), select')
          field?.focus()
          if (field instanceof HTMLInputElement) field.select()
        }}
        onEscapeKeyDown={e => { e.preventDefault(); void close(!!error) }}
        onCloseAutoFocus={e => { e.preventDefault(); const el = shape.id && frame.contentDocument?.getElementById(shape.id); (el || shape).focus() }}>
        <form noValidate onSubmit={e => { e.preventDefault(); void close() }}>
          <div className="tec-edit-head"><Dialog.Title asChild><span className="tec-edit-title">{target.label}</span></Dialog.Title>
            <button id="edit-close" className="tec-edit-close" type="button" aria-label="关闭编辑" onClick={() => void close(!!error)}>×</button></div>
          <div id="edit-controls" className="tec-edit-controls">
            {target.editor === 'value' ? <input ref={input} aria-label={target.label} inputMode="decimal" defaultValue={initial}
              onChange={schedule} onCompositionStart={() => { composing.current = true; clearTimeout(timer.current) }}
              onCompositionEnd={() => { composing.current = false; schedule() }}/> :
              target.editor === 'scale' ? (['min','max','step'] as const).map((key, i) => <ScaleField key={key} autosave={autosave} data={data}
                path={['axes', target.axis, key]} label={['下限','上限','刻度间隔'][i]}/>) :
              <StyleField autosave={autosave} data={data} target={target}/>}
          </div>
          {saving && <p className="tec-edit-progress" role="status">
            <span aria-hidden="true" className="tec-spinner tec-spinner-sm"/>
            正在绘图…
          </p>}
          <p className="tec-error-text" role="alert">{error || styleError}</p>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
