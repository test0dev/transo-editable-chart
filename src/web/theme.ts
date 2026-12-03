/** The chart iframe has its own document, so copy the resolved DSH palette into it. */
export function followHostTheme() {
  const host = window.frameElement?.ownerDocument
  if (!host?.documentElement.hasAttribute('data-ds-theme-source')) return

  const root = document.documentElement
  const apply = () => {
    root.style.colorScheme = host.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
    const palette = getComputedStyle(host.body)
    for (const token of ['bg-base', 'bg-layer-1', 'label-primary', 'label-secondary', 'border-l3', 'link', 'interactive-bg-hover-solid']) {
      const property = `--dsw-alias-${token}`
      root.style.setProperty(property, palette.getPropertyValue(property))
    }
  }
  const observer = new MutationObserver(apply)
  const observe = () => {
    apply()
    observer.observe(host.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'style'] })
  }
  observe()
  window.addEventListener('pagehide', () => observer.disconnect())
  window.addEventListener('pageshow', observe)
}
