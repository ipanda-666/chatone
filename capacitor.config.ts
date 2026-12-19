import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.chatone.app',
  appName: 'ChatOne',
  webDir: 'dist-mobile',
  android: {
    allowMixedContent: true
  },
  plugins: {
    // Keep global fetch unpatched so SSE ReadableStream works natively in browser;
    // native Android requests & streams use ChatOneNative (OkHttp) to bypass WebView CORS.
    CapacitorHttp: {
      enabled: false
    },
    SystemBars: {
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover'
    }
  }
}

export default config
