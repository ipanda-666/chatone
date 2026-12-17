import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.chatone.app',
  appName: 'ChatOne',
  webDir: 'dist-mobile',
  android: {
    allowMixedContent: true,
    adjustMarginsForEdgeToEdge: 'auto'
  },
  plugins: {
    // Keep global fetch unpatched so SSE ReadableStream works natively;
    // CORS-restricted calls import CapacitorHttp explicitly in mobileBridge.
    CapacitorHttp: {
      enabled: false
    },
    StatusBar: {
      overlaysWebView: false
    }
  }
}

export default config
