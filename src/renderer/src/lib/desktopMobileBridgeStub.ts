import type { ChatOneBridge } from '@shared/ipc-contract'

/**
 * Desktop-only replacement for `./mobileBridge` aliased in `electron.vite.config.ts`.
 * Prevents mobile-only dependencies (cheerio, mammoth, xlsx, pdfjs-dist, @capacitor/*)
 * from being bundled into the Electron renderer output.
 */
export function getMobileBridge(): ChatOneBridge {
  throw new Error(
    'ChatOne desktop bridge (window.chatoneBridge) is unavailable. Please check the preload script or reinstall the desktop client.'
  )
}
