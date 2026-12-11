import type { ChatPPBridge } from '@shared/ipc-contract'
import { getMobileBridge } from './mobileBridge'

declare global {
  interface Window {
    chatppBridge?: ChatPPBridge
  }
}

export function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.chatppBridge)
}

export function isMobileRuntime(): boolean {
  return !isDesktopRuntime()
}

export function getBridge(): ChatPPBridge {
  if (typeof window !== 'undefined' && window.chatppBridge) {
    return window.chatppBridge
  }
  return getMobileBridge()
}
