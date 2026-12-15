import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { getSettings, isDesktopRuntime } from './services/desktop'

async function startApplication() {
  if (import.meta.env.VITE_WDIO_TEST === 'true') {
    await import('@wdio/tauri-plugin')
  }

  const initialSettings = isDesktopRuntime()
    ? await getSettings().catch(() => undefined)
    : undefined

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App initialSettings={initialSettings} />
    </StrictMode>,
  )
}

void startApplication()
