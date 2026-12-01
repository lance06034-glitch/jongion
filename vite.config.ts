import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const api = `http://127.0.0.1:${process.env.PORT ?? 5180}`
export default defineConfig({
  plugins: [react()],
  server: { port: 5181, host: '127.0.0.1', proxy: { '/api': api, '/img': api } },
  build: { target: 'es2023', chunkSizeWarningLimit: 3000 },
  optimizeDeps: { exclude: ['@rhwp/core'] },
})
