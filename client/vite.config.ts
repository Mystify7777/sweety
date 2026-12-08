import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Forward API calls to the Express backend (PORT defaults to 5000), so the
    // browser sees one origin and no CORS setup is needed in development.
    proxy: {
      '/api': { target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:5000', changeOrigin: true },
    },
    host: '0.0.0.0',
  },
})
