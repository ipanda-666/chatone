import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }

const MOBILE_PROD_CSP =
  "default-src 'self' capacitor: data: blob:; script-src 'self' capacitor:; style-src 'self' capacitor: 'unsafe-inline'; font-src 'self' capacitor: data:; img-src 'self' capacitor: data: blob: https: http:; frame-src 'self' capacitor: data: blob:; worker-src 'self' capacitor: blob:; connect-src 'self' capacitor: https: http: ws: wss:;"

function emitSandboxHtmlPlugin(): Plugin {
  return {
    name: 'chatone-emit-sandbox-html',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'sandbox.html',
        source: readFileSync(resolve('src/renderer/public/sandbox.html'), 'utf8')
      })
    }
  }
}

function tightenMobileCspPlugin(): Plugin {
  return {
    name: 'chatone-tighten-mobile-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        /<meta\s+http-equiv=["']Content-Security-Policy["']\s+content=(?:"[^"]*"|'[^']*')\s*\/?>/i,
        `<meta http-equiv="Content-Security-Policy" content="${MOBILE_PROD_CSP}" />`
      )
    }
  }
}

function katexWoff2OnlyPlugin(): Plugin {
  const stripFallbackFontSrc = (css: string): string =>
    css.replace(
      /@font-face\s*\{[^}]*KaTeX_[^}]*\}/gi,
      (block) =>
        block
          .replace(/,\s*url\([^)]+\.(?:woff|ttf)(?:\?[^)]*)?\)\s*format\([^)]+\)/gi, '')
          .replace(/url\([^)]+\.(?:woff|ttf)(?:\?[^)]*)?\)\s*format\([^)]+\)\s*,\s*/gi, '')
    )

  return {
    name: 'chatone-katex-woff2-only',
    apply: 'build',
    enforce: 'pre',
    transform(code, id) {
      if (id.includes('katex') && id.endsWith('.css')) {
        return { code: stripFallbackFontSrc(code), map: null }
      }
      return null
    },
    generateBundle(_options, bundle) {
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type === 'asset' && fileName.endsWith('.css') && typeof item.source === 'string') {
          item.source = stripFallbackFontSrc(item.source)
        }
        if (item.type === 'asset' && /KaTeX_.*\.(?:woff|ttf)$/i.test(fileName)) {
          delete bundle[fileName]
        }
      }
    }
  }
}

export default defineConfig({
  root: resolve('src/renderer'),
  base: './',
  publicDir: false,
  define: {
    __CHATONE_APP_VERSION__: JSON.stringify(pkg.version),
    __CHATONE_IS_WEB_BUILD__: 'false'
  },
  resolve: {
    alias: {
      '@': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  },
  plugins: [react(), tailwindcss(), tightenMobileCspPlugin(), emitSandboxHtmlPlugin(), katexWoff2OnlyPlugin()],
  build: {
    outDir: resolve('dist-mobile'),
    emptyOutDir: true,
    minify: 'esbuild',
    target: 'es2022',
    sourcemap: false
  }
})
