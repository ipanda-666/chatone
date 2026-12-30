import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }

const WEB_PROD_CSP =
  "default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob: https: http:; frame-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' https: http: ws: wss:;"

function webHtmlPlugin(): Plugin {
  return {
    name: 'chatone-web-html',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const tightened = html
          .replace(
            /<title>[^<]*<\/title>/i,
            '<title>ChatOne - 多模型 AI 对话工作台</title>'
          )
          .replace(
            /<meta\s+http-equiv=["']Content-Security-Policy["']\s+content=(?:"[^"]*"|'[^']*')\s*\/?>/i,
            `<meta http-equiv="Content-Security-Policy" content="${WEB_PROD_CSP}" />`
          )
        return {
          html: tightened,
          tags: [
            {
              tag: 'meta',
              attrs: {
                name: 'description',
                content: 'ChatOne - 多模型 AI 聊天与工作台，打开即用，数据存本地'
              },
              injectTo: 'head'
            },
            {
              tag: 'meta',
              attrs: { name: 'theme-color', content: '#0f766e' },
              injectTo: 'head'
            },
            {
              tag: 'meta',
              attrs: { name: 'mobile-web-app-capable', content: 'yes' },
              injectTo: 'head'
            },
            {
              tag: 'meta',
              attrs: { name: 'apple-mobile-web-app-capable', content: 'yes' },
              injectTo: 'head'
            },
            {
              tag: 'meta',
              attrs: { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
              injectTo: 'head'
            },
            {
              tag: 'meta',
              attrs: { name: 'apple-mobile-web-app-title', content: 'ChatOne' },
              injectTo: 'head'
            },
            {
              tag: 'link',
              attrs: { rel: 'manifest', href: './manifest.webmanifest' },
              injectTo: 'head'
            },
            {
              tag: 'link',
              attrs: {
                rel: 'icon',
                type: 'image/png',
                sizes: '32x32',
                href: './icons/favicon-32.png'
              },
              injectTo: 'head'
            },
            {
              tag: 'link',
              attrs: {
                rel: 'apple-touch-icon',
                sizes: '180x180',
                href: './icons/apple-touch-icon.png'
              },
              injectTo: 'head'
            }
          ]
        }
      }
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
  publicDir: resolve('src/renderer/public'),
  define: {
    __CHATONE_APP_VERSION__: JSON.stringify(pkg.version),
    __CHATONE_IS_WEB_BUILD__: 'true'
  },
  resolve: {
    alias: {
      '@': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  },
  plugins: [react(), tailwindcss(), webHtmlPlugin(), katexWoff2OnlyPlugin()],
  build: {
    outDir: resolve('dist-web'),
    emptyOutDir: true,
    minify: 'esbuild',
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/')
          if (!norm.includes('/node_modules/')) return undefined
          if (/\/node_modules\/(react|react-dom|scheduler|zustand|lucide-react)\//.test(norm)) {
            return 'react-vendor'
          }
          if (/\/node_modules\/katex\//.test(norm)) {
            return 'katex-vendor'
          }
          if (
            /\/node_modules\/(react-markdown|remark-|rehype-|unified|mdast-|hast-|micromark|highlight\.js|property-information|vfile|unist-|decode-named-character-reference|character-entities|bail|trough|is-plain-obj|space-separated-tokens|comma-separated-tokens|html-void-elements|parse-entities|stringify-entities|devlop|zwitch|estree-util-|ccount|longest-streak|markdown-table|trim-lines)/.test(
              norm
            )
          ) {
            return 'markdown-vendor'
          }
          return undefined
        }
      }
    }
  }
})
