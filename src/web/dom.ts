export function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

export function onChartChange(path: string, runtimeId: string, callbacks: {
  change(): void
  ready(): void
  error(message: string): void
  reconnecting(): void
}) {
  const url = new URL('api/events', new URL('.', location.href))
  url.searchParams.set('project',path)
  url.searchParams.set('runtimeId',runtimeId)
  const events = new EventSource(url)
  events.onmessage = callbacks.change
  events.addEventListener('runtime-ready', callbacks.ready)
  events.addEventListener('runtime-error', event => {
    events.close()
    try {
      const { error } = JSON.parse((event as MessageEvent<string>).data)
      callbacks.error(typeof error === 'string' ? error : '无法准备绘图环境，请重试。')
    }
    catch { callbacks.error('无法准备绘图环境，请重试。') }
  })
  events.onerror = () => {
    if (events.readyState === EventSource.CLOSED) callbacks.error('无法连接绘图服务，请重试。')
    else callbacks.reconnecting()
  }
  window.addEventListener('focus',callbacks.change)
  return () => {events.close();window.removeEventListener('focus',callbacks.change)}
}
