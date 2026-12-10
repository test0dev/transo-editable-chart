function isChineseLocale(): boolean {
  if (typeof document !== 'undefined') {
    const lang = document.documentElement.lang.trim().toLowerCase()
    if (lang.startsWith('zh')) return true
    if (lang !== '' && !lang.startsWith('zh')) return false
  }
  if (typeof navigator !== 'undefined') {
    const navLang = (navigator.language || '').toLowerCase()
    return navLang.startsWith('zh')
  }
  return true
}

export function L(zh: string, en: string): string {
  return isChineseLocale() ? zh : en
}
