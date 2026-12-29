import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// The browser build starts from another file and has no server, see ../sim.
const browser: Plugin = { name: 'browser', transformIndexHtml: { order: 'pre', handler: (html) => html.replace('/src/main.ts', '/src/browser.ts') } }

export default defineConfig({
  plugins: [vue(), process.env.BROWSER_BUILD ? browser : null],
  resolve: { alias: { '@scene': at('../scene'), '@sim': at('../sim'), '@city': at('../city/city.json') } },
  server: { fs: { allow: ['..'] }, proxy: { '/api': 'http://localhost:8095' } },
  test: { environment: 'happy-dom' },
})
