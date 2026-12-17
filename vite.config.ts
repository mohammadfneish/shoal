import { defineConfig } from 'vite'

export default defineConfig({
  clearScreen: false,
  server: { port: 1430, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // The oldest webviews in use: Safari 15.4 on macOS 12.3, and evergreen WebView2.
  build: { target: ['safari15.4', 'chrome110'], chunkSizeWarningLimit: 800 },
})
