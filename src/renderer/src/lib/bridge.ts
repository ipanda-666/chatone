import type { ChatPPBridge } from '@shared/ipc-contract'

declare global {
  interface Window {
    chatppBridge?: ChatPPBridge
  }
}

export function getBridge(): ChatPPBridge {
  if (!window.chatppBridge) {
    throw new Error('ChatPPBridge 未初始化：当前不在 Electron 环境中。')
  }
  return window.chatppBridge
}
