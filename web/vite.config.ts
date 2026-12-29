import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { '@scene': at('../scene'), '@sim': at('../sim'), '@city': at('../city/city.json') } },
  server: { fs: { allow: ['..'] }, proxy: { '/api': 'http://localhost:8095' } },
  test: { environment: 'happy-dom' },
})
