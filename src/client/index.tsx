/** Register *.chart.json with DSH's document preview extension point. */
import React from 'react'

const ID = '@transo/transo-editable-chart'

interface FileResource {
  status: string
  value?: { absolutePath: string; version: string }
}
interface PreviewProps {
  sessionId: string
  resourceAddress: string
  content: { kind: string; loaded?: (version: string) => void }
  useResource(address: string): FileResource
}

/** Embed the same HTML editor served to a local browser. */
function ChartPreview({ sessionId, resourceAddress, content, useResource }: PreviewProps): React.ReactElement {
  const metadata = useResource(resourceAddress)
  const project = metadata.value?.absolutePath
  const version = metadata.value?.version
  React.useEffect(() => {
    if (version && content.kind === 'renderer') content.loaded?.(version)
  }, [version, content])
  if (!project) return <p role="status">Loading chart project…</p>
  return <iframe
    title="Editable chart project"
    src={`/generating-editable-charts/session/${encodeURIComponent(sessionId)}/?project=${encodeURIComponent(project)}`}
    style={{ width: '100%', height: '100%', minHeight: 500, border: 0 }}
  />
}

interface ClientContext {
  effect(callback: () => () => void): void
  documentPreviews: {
    register(definition: { id: string; extensions: string[]; title(): string; loading: 'renderer' }): () => void
  }
  slots: {
    inject(name: string, callback: () => () => void): () => void
    register(definition: { name: string; key: string }, component: typeof ChartPreview): () => void
  }
}

export const inject = ['documentPreviews', 'slots']

/** Attach metadata and body with reversible Cordis effects. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.documentPreviews.register({ id: ID, extensions: ['chart.json'], title: () => 'Editable charts', loading: 'renderer' }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({ name: 'sidebar.right.tab.document', key: ID }, ChartPreview)))
}
