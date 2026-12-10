import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChartStudio, type SidebarTabInfoLike } from '../client/ChartStudio.tsx'

function PlaygroundApp() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  const requestedProject = new URL(location.href).searchParams.get('project')

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    document.documentElement.dataset.theme = theme
    return () => {
      document.documentElement.classList.remove('dark')
      delete document.documentElement.dataset.theme
    }
  }, [theme])

  const useTabInfo = requestedProject
    ? (): SidebarTabInfoLike => ({
        tab: {
          contentId: `dsh-resource://file/session/local-demo/${requestedProject}`,
          navigation: { address: `dsh-resource://file/session/local-demo/${requestedProject}` },
        },
      })
    : undefined

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        background: theme === 'dark' ? '#111113' : '#f4f4f5',
        color: theme === 'dark' ? '#f4f4f5' : '#18181b',
        fontFamily: 'Inter, "PingFang SC", system-ui, sans-serif',
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: 40,
          padding: '0 14px',
          borderBottom: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)'}`,
          fontSize: 12.5,
          flex: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong>@transo/transo-editable-chart</strong>
          <span style={{ opacity: 0.65 }}>Right-Sidebar Panel Playground · Resident Python + SVG Cache</span>
        </div>
        <button
          type="button"
          onClick={() => { setTheme(t => (t === 'light' ? 'dark' : 'light')) }}
          style={{
            height: 26,
            padding: '0 10px',
            borderRadius: 6,
            border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.16)'}`,
            background: 'transparent',
            color: 'inherit',
            cursor: 'pointer',
            fontSize: 12,
          }}
        >
          {theme === 'light' ? '🌙 深色主题' : '☀️ 浅色主题'}
        </button>
      </header>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ChartStudio sessionId="local-demo" useTabInfo={useTabInfo} />
      </div>
    </div>
  )
}

document.body.style.margin = '0'
createRoot(document.getElementById('app')!).render(<PlaygroundApp />)
