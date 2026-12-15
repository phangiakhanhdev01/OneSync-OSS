import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { setNonce } from 'get-nonce'
import RemoteApp from './RemoteApp'
import '../index.css'
import '../layout-tokens.css'
import 'sonner/dist/styles.css'
import './remote.css'

const root = document.getElementById('app')
if (!root) throw new Error('Remote app root is missing.')

const cspNonce =
  document.querySelector<HTMLMetaElement>('meta[name="onesync-csp-nonce"]')?.content ?? ''
// Radix's scroll lock uses a style element; keep the LAN policy nonce-only.
if (cspNonce) setNonce(cspNonce)

createRoot(root).render(
  <StrictMode>
    <RemoteApp cspNonce={cspNonce} />
  </StrictMode>,
)
