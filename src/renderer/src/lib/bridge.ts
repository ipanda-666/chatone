import type { ChatOneBridge } from '@shared/ipc-contract'
import { getMobileBridge } from './mobileBridge'

declare global {
  interface Window {
    chatoneBridge?: ChatOneBridge
  }
}

export function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.chatoneBridge)
}

export function isMobileRuntime(): boolean {
  return !isDesktopRuntime()
}

export function getBridge(): ChatOneBridge {
  if (typeof window !== 'undefined' && window.chatoneBridge) {
    return window.chatoneBridge
  }
  return getMobileBridge()
}
