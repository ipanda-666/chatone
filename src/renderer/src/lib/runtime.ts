import { Capacitor } from '@capacitor/core'
import { isDesktopRuntime } from './bridge'

export type RuntimeKind = 'desktop' | 'android' | 'ios' | 'web'

export function getRuntimeKind(): RuntimeKind {
  if (isDesktopRuntime()) return 'desktop'
  try {
    if (Capacitor.isNativePlatform()) {
      const p = Capacitor.getPlatform()
      if (p === 'android') return 'android'
      if (p === 'ios') return 'ios'
    }
  } catch {
    // ignore outside Capacitor context
  }
  return 'web'
}

export function isWebRuntime(): boolean {
  return getRuntimeKind() === 'web'
}

export function isNativeMobileRuntime(): boolean {
  const kind = getRuntimeKind()
  return kind === 'android' || kind === 'ios'
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const nav = window.navigator as Navigator & { standalone?: boolean }
    return (
      window.matchMedia?.('(display-mode: standalone)').matches === true ||
      nav.standalone === true
    )
  } catch {
    return false
  }
}
