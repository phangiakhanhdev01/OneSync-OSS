import { useCallback, useLayoutEffect, useRef } from 'react'

export type RemoteRole = 'guest' | 'administrator' | 'standard_user'
export type ApiError = Error & { code: string; status: number }

export type RemoteBootstrap = { administratorExists: boolean; selfRegistrationEnabled: boolean }
export type RemoteIdentity = {
  role: RemoteRole
  username: string | null
  mustChangePassword: boolean
}
export type RemoteSession<T = RemoteIdentity> = { identity: T }

const readDeadlineMs = 10000

export async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  // Scope deadlines to JSON reads. Never replay an ambiguous mutation.
  if ((options.method ?? 'GET').toUpperCase() !== 'GET') {
    return fetchJson<T>(path, options)
  }
  const parent = options.signal
  const controller = new AbortController()
  const { signal } = controller
  const cancel = () => controller.abort(parent?.reason)
  if (parent?.aborted) cancel()
  if (signal.aborted) throw signal.reason
  parent?.addEventListener('abort', cancel, { once: true })
  const deadline = window.setTimeout(() => {
    controller.abort(new DOMException('LAN read timed out', 'TimeoutError'))
  }, readDeadlineMs)
  let reject: () => void = () => {}
  const aborted = new Promise<never>((_, fail) => {
    reject = () => fail(signal.reason)
    signal.addEventListener('abort', reject, { once: true })
  })
  try {
    // The read includes both headers and body; release the caller even if
    // the transport never settles in response to cancellation.
    return await Promise.race([fetchJson<T>(path, { ...options, signal }), aborted])
  } finally {
    window.clearTimeout(deadline)
    signal.removeEventListener('abort', reject)
    parent?.removeEventListener('abort', cancel)
  }
}

async function fetchJson<T>(path: string, options: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', ...options.headers },
  })
  return parseJsonResponse<T>(response)
}

export async function parseJsonResponse<T>(response: Response): Promise<T> {
  let data: { error?: string } | null = null
  try {
    data = (await response.json()) as { error?: string }
  } catch {
    data = null
  }
  if (!response.ok) {
    const code = data?.error ?? 'request_failed'
    throw Object.assign(new Error(code), { code, status: response.status }) as ApiError
  }
  return data as T
}

export function readStartup(signal: AbortSignal) {
  return Promise.all([
    requestJson<RemoteBootstrap>('/api/bootstrap', { signal }),
    requestJson<RemoteSession<RemoteIdentity | null>>('/api/v1/session', { signal }).catch(
      (error: unknown) => {
        if ((error as Partial<ApiError>).status === 401) return { identity: null }
        throw error
      },
    ),
  ])
}

export function jsonBody(value: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(value) }
}

export type SessionFailure = 'expired' | 'restricted'

function sessionFailure(error: unknown): SessionFailure | undefined {
  const apiError = error as Partial<ApiError>
  if (apiError.status === 401) return 'expired'
  if (apiError.status === 403 && apiError.code === 'password_change_required') return 'restricted'
}

// Degrade independently when optional data is unavailable, but propagate an
// authorization failure immediately even if the primary read is stalled.
export function optionalPageData(error: unknown) {
  if (sessionFailure(error)) throw error
  return null
}

// Scope mutations and downloads to the mounted workspace, separate from
// supersedable page reads. Never let an old response affect a new sign-in.
export function useSessionRequests(onFailure: (failure: SessionFailure) => void) {
  const lifetime = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    return () => controller.abort()
  }, [])

  const signal = useCallback(() => {
    const current = lifetime.current
    if (!current) throw new DOMException('Session unavailable', 'AbortError')
    current.signal.throwIfAborted()
    return current.signal
  }, [])

  const request = useCallback(
    async <T>(path: string, options?: RequestInit) => {
      const scope = signal()
      const value = await requestJson<T>(path, { ...options, signal: scope })
      scope.throwIfAborted()
      return value
    },
    [signal],
  )

  const handleError = useCallback(
    (error: unknown) => {
      if (lifetime.current?.signal.aborted) return true
      const failure = sessionFailure(error)
      if (!failure) return false
      lifetime.current?.abort()
      onFailure(failure)
      return true
    },
    [onFailure],
  )

  return { request, signal, handleError }
}

export type SessionRequests = ReturnType<typeof useSessionRequests>
