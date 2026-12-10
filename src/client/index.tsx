import { createElement, type ComponentType, type ReactNode } from 'react'
import { PACKAGE_ID, PLUGIN_ID, TAB_KIND } from '../shared/protocol.ts'
import { ChartStudio } from './ChartStudio.tsx'
import { fileAddressBasename, isChartManifestPath, parseSessionFileAddress } from './file-address.ts'
import { L } from './i18n.ts'

interface ClientSidebarTabsLike {
  register(def: {
    readonly id: string
    readonly kind: string
    readonly patterns?: readonly string[]
    readonly priority?: 'extension' | 'builtin' | 'fallback'
    readonly canOpen?: (address: string) => boolean
    readonly title: (address: string) => string
    readonly keepMounted?: boolean
    readonly guide?: ReadonlyArray<{
      readonly id: string
      readonly order?: number
      readonly title: () => string
      readonly description?: () => string
      readonly icon?: ComponentType
    }>
  }): () => void
}

interface ClientSlotsLike {
  inject(slotName: string, factory: () => () => void): () => void
  register(
    options: {
      readonly name: string
      readonly key?: string
      readonly id?: string
      readonly order?: number
      readonly label?: () => string
      readonly inject?: (sessionId: string) => Record<string, unknown>
    },
    component: ComponentType<any>,
  ): () => void
}

export interface ClientContextLike {
  readonly slots: ClientSlotsLike
  readonly sidebarRightTabs: ClientSidebarTabsLike
  effect(fn: () => void | (() => void), label?: string): () => void
}

export const name = `${PLUGIN_ID}-client`
export const inject = ['slots', 'sidebarRightTabs']

function ChartPanelIcon({ size = 18 }: { readonly size?: number }): ReactNode {
  return createElement(
    'svg',
    {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.8,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    createElement('path', { d: 'M3 3v18h18' }),
    createElement('path', { d: 'M7 15l4-4 3 3 5-6' }),
    createElement('circle', { cx: 7, cy: 15, r: 1.3 }),
    createElement('circle', { cx: 11, cy: 11, r: 1.3 }),
    createElement('circle', { cx: 14, cy: 14, r: 1.3 }),
    createElement('circle', { cx: 19, cy: 8, r: 1.3 }),
  )
}

function GuideIcon(): ReactNode {
  return createElement(ChartPanelIcon, { size: 18 })
}

/**
 * Register `@transo/transo-editable-chart` as a dedicated right-sidebar panel
 * (claiming `*.chart.json` session files at extension priority with `keepMounted: true`).
 */
export function apply(ctx: ClientContextLike): void {
  ctx.effect(
    () =>
      ctx.sidebarRightTabs.register({
        id: PACKAGE_ID,
        kind: TAB_KIND,
        priority: 'extension',
        patterns: ['*.chart.json'],
        canOpen: (address: string) => {
          const parsed = parseSessionFileAddress(address)
          return parsed !== undefined && isChartManifestPath(parsed.path)
        },
        title: (address: string) => fileAddressBasename(address) ?? L('可编辑图表', 'Editable Charts'),
        keepMounted: true,
        guide: [
          {
            id: 'open',
            order: 45,
            title: () => L('可编辑图表', 'Editable Charts'),
            description: () =>
              L(
                '右侧专属 Matplotlib 图表编辑面板，支持直接编辑图表、数据表与样式并导出 SVG/PNG',
                'Dedicated Matplotlib chart editor panel beside chat for editing charts, data tables, styles, and exporting SVG/PNG',
              ),
            icon: GuideIcon,
          },
        ],
      }),
    `${PLUGIN_ID}: sidebar tab`,
  )

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: PACKAGE_ID,
            inject: (sessionId: string) => ({ sessionId }),
          },
          ChartStudio,
        ),
      ),
    `${PLUGIN_ID}: sidebar body`,
  )
}
