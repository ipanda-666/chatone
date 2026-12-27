import { Capacitor } from '@capacitor/core'
import { isDesktopRuntime } from './bridge'

export type RuntimeKind = 'desktop' | 'android' | 'ios' | 'web'
export type ClientFormFactor = 'desktop' | 'mobile'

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

export function isMobileUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false
  try {
    const nav = navigator as Navigator & {
      userAgentData?: { mobile?: boolean }
    }
    if (typeof nav.userAgentData?.mobile === 'boolean') {
      return nav.userAgentData.mobile
    }
    const ua = navigator.userAgent || ''
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|HarmonyOS|MicroMessenger/i.test(ua)) {
      return true
    }
    // iPadOS Safari reports a Macintosh desktop UA with touch points
    if (/Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1) {
      return true
    }
  } catch {
    // ignore
  }
  return false
}

export function detectClientFormFactor(): ClientFormFactor {
  if (isNativeMobileRuntime()) return 'mobile'
  if (isMobileUserAgent()) return 'mobile'
  if (typeof window !== 'undefined' && window.innerWidth < 768) return 'mobile'
  return 'desktop'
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
