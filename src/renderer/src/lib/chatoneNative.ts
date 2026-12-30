import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export interface NativeHttpRequestOptions {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: string
  bodyBase64?: string
  responseType?: 'text' | 'base64'
  timeoutMs?: number
  maxResponseBytes?: number
  blockPrivateNetwork?: boolean
  strictHttps?: boolean
  disableRedirects?: boolean
}

export interface NativeHttpResponse {
  status: number
  ok: boolean
  headers: Record<string, string>
  text: string
  base64?: string
}

export interface NativeStreamEvent {
  requestId: string
  type: 'response' | 'chunk' | 'end' | 'error'
  status?: number
  headers?: Record<string, string>
  data?: string
  aborted?: boolean
  error?: string
}

export interface NativePickedFile {
  name: string
  mimeType: string
  size: number
  base64: string
}

export interface NativeAppInfo {
  packageName: string
  versionName: string
  versionCode: number
  abi: string
}

export interface NativeApkProgressEvent {
  downloadId?: string
  stage: 'downloading' | 'downloaded' | 'cancelled' | 'error'
  progressPercent: number
  filePath?: string
  sha256?: string
  error?: string
}

export interface ChatOneNativePluginInterface {
  request(options: NativeHttpRequestOptions): Promise<NativeHttpResponse>
  startStream(options: {
    requestId: string
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
    timeoutMs?: number
  }): Promise<{ started: boolean }>
  abortStream(options: { requestId: string }): Promise<void>
  openExternal(options: { url: string }): Promise<void>
  pickFiles(options: { multiple?: boolean; mimeTypes?: string[] }): Promise<{ files: NativePickedFile[] }>
  getAppInfo(): Promise<NativeAppInfo>
  canRequestPackageInstalls(): Promise<{ allowed: boolean }>
  openInstallPermissionSettings(): Promise<void>
  downloadApk(options: {
    url: string
    fileName?: string
    downloadId?: string
    expectedSha256?: string
    allowedMirrorHosts?: string[]
    allowedMirrorPrefixes?: string[]
    timeoutMs?: number
  }): Promise<{ started: boolean; downloadId?: string }>
  cancelApkDownload(options?: { downloadId?: string }): Promise<void>
  checkCachedApk?(options: { filePath: string }): Promise<{ exists: boolean }>
  installApk(options: {
    filePath?: string
    expectedSha256?: string
  }): Promise<{ installed: boolean; needsPermission: boolean }>
  addListener(
    eventName: 'streamEvent',
    listenerFunc: (event: NativeStreamEvent) => void
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'apkDownloadProgress',
    listenerFunc: (event: NativeApkProgressEvent) => void
  ): Promise<PluginListenerHandle>
}

export const ChatOneNative = registerPlugin<ChatOneNativePluginInterface>('ChatOneNative')

export function hasChatOneNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ChatOneNative')
  } catch {
    return false
  }
}
