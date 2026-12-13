import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig } from 'vite'

const rootDir = import.meta.dirname

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) return
          const distDir = path.resolve(rootDir, 'dist')
          fs.copyFileSync(path.join(rootDir, 'UndoAI-Native.zip'), path.join(distDir, 'UndoAI-Native.zip'))
          fs.copyFileSync(path.join(distDir, 'workbench.html'), path.join(distDir, 'index.html'))
          const srcAssets = path.resolve(rootDir, 'src/assets')
          const distAssets = path.resolve(distDir, 'src/assets')
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true })
          }
        }
      }
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.')
      }
    },
    build: {
      outDir: 'dist',
      rollupOptions: { input: ['workbench.html', 'UndoAI-Demo.html'] }
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {}
    }
  }
})
