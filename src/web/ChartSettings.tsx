import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { errorMessage } from './dom'
import { displaySetting, settingChanges, settingFields, type SettingField, type SettingsMetadata } from './settings-model'
import type { ChartData, ChartStyle, StyleChange } from './types'

interface Props {
  data: ChartData
  onApply(changes: StyleChange[]): Promise<unknown>
  disabled?: boolean
}

type Values = Record<string, string | boolean>

function capabilities(data: ChartData): SettingField[] {
  const doc = new DOMParser().parseFromString(data.svg, 'image/svg+xml')
  let metadata: SettingsMetadata = {}
  for (const description of doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'description')) {
    try {
      const parsed = JSON.parse(description.textContent ?? '')
      if (!parsed || typeof parsed !== 'object') continue
      metadata = {
        settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : undefined,
        targets: Object.fromEntries(Object.entries(parsed.targets ?? {}).filter(([id]) => Boolean(doc.getElementById(id)))) as SettingsMetadata['targets'],
        seriesColors: parsed.seriesColors,
      }
      break
    } catch { /* Legacy SVG descriptions may contain ordinary text. */ }
  }
  return settingFields(metadata.settings ? {} : data.settingsDefaults, metadata)
}

function initialValues(fields: SettingField[], style: ChartStyle): Values {
  return Object.fromEntries(fields.map(field => [field.key, displaySetting(field, style)]))
}

function Field({ field, value, update }: { field: SettingField; value: string | boolean; update(value: string | boolean): void }) {
  if (field.kind === 'checkbox') return <label className="tec-settings-check"><input type="checkbox" checked={value === true} onChange={event => update(event.target.checked)}/>{field.label}</label>
  if (field.kind === 'select') {
    const options = field.options ?? []
    const current = String(value)
    return <label>{field.label}<select value={current} onChange={event => update(event.target.value)}>
      {!options.some(([key]) => key === current) && <option value={current}>{current}</option>}
      {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
  }
  if (field.kind === 'color') return <label className="tec-settings-color">{field.label}<input type="color" value={String(value)} onChange={event => update(event.target.value)}/></label>
  return <label>{field.label}<input type={field.kind === 'number' ? 'number' : 'text'} value={String(value)}
    min={field.min} max={field.max} step={field.step} placeholder={field.fallback === null || field.key === 'bins' ? '自动' : undefined}
    onChange={event => update(event.target.value)}/></label>
}

export function ChartSettings({ data, onApply, disabled }: Props) {
  const [fields, setFields] = useState<SettingField[]>([])
  const [open, setOpen] = useState(false)
  const [baseline, setBaseline] = useState(data.style)
  const [draft, setDraft] = useState<Values>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const groups = [...new Set(fields.map(field => field.group))]

  function changeOpen(next: boolean) {
    if (saving) return
    if (next) {
      const nextFields = capabilities(data)
      setFields(nextFields)
      setBaseline(data.style)
      setDraft(initialValues(nextFields, data.style))
      setError('')
    }
    setOpen(next)
  }

  function update(key: string, value: string | boolean) {
    setDraft(current => ({ ...current, [key]: value }))
    setError('')
  }

  async function apply() {
    setError('')
    try {
      const changes = settingChanges(fields, baseline, draft)
      setSaving(true)
      if (changes.length) await onApply(changes)
      setOpen(false)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setSaving(false) }
  }

  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger asChild><button type="button" className={`tec-btn tec-btn-icon ${open ? 'tec-btn-active' : ''}`} aria-label="图表设置" title="图表设置" disabled={disabled}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m9.5 3-.7 2.2-1.6.9-2.2-.5L2.5 10l1.5 1.7v1.8L2.5 15 5 19.4l2.2-.5 1.6.9.7 2.2h5l.7-2.2 1.6-.9 2.2.5 2.5-4.4-1.5-1.5v-1.8l1.5-1.7L19 5.6l-2.2.5-1.6-.9L14.5 3z"/>
        <circle cx="12" cy="12.5" r="3.2"/>
      </svg>
    </button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="tec-settings-overlay"/>
      <Dialog.Content className="tec-settings-drawer" aria-describedby="chart-settings-description" onEscapeKeyDown={event => { if (saving) event.preventDefault() }} onPointerDownOutside={event => { if (saving) event.preventDefault() }}>
        <header className="tec-settings-heading"><Dialog.Title>图表设置</Dialog.Title><Dialog.Close asChild><button type="button" className="tec-settings-close" aria-label="关闭设置" disabled={saving}>×</button></Dialog.Close></header>
        <Dialog.Description id="chart-settings-description">调整当前图表，点击应用后保存并更新预览。</Dialog.Description>
        <form noValidate className="tec-settings-form" onSubmit={event => { event.preventDefault(); void apply() }}>
          <div className="tec-settings-scroll">
            {groups.map(group => <fieldset key={group} disabled={saving}>
              <legend>{group}</legend>
              <div className="tec-settings-fields">{fields.filter(field => field.group === group).map(field =>
                <Field key={field.key} field={field} value={draft[field.key] ?? displaySetting(field, data.style)} update={value => update(field.key, value)}/>
              )}</div>
            </fieldset>)}
          </div>
          <footer className="tec-settings-footer">
            {error && <p className="tec-error-text" role="alert" style={{ marginBottom: 10 }}>{error}</p>}
            <div className="tec-settings-footer-actions"><Dialog.Close asChild><button type="button" className="tec-btn" disabled={saving}>取消</button></Dialog.Close><button type="submit" className="tec-btn tec-btn-primary" disabled={saving || disabled} aria-busy={saving}>{saving ? '正在应用…' : '应用'}</button></div>
          </footer>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}
