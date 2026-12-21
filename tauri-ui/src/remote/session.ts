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
const writeDeadlineMs = 30000

export async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  // Waiting is bounded; a timed-out write must never be automatically replayed.
  const isWrite = (options.method ?? 'GET').toUpperCase() !== 'GET'
  try {
    return await fetchJsonWithDeadline<T>(path, options, isWrite ? writeDeadlineMs : readDeadlineMs)
  } catch (error) {
    if (
      isWrite &&
      !options.signal?.aborted &&
      (error instanceof TypeError || (error as Error)?.name === 'TimeoutError')
    ) {
      throw Object.assign(new Error('mutation_outcome_unknown'), {
        code: 'mutation_outcome_unknown',
      })
    }
    throw error
  }
}

async function fetchJsonWithDeadline<T>(
  path: string,
  options: RequestInit,
  deadlineMs = readDeadlineMs,
): Promise<T> {
  const parent = options.signal
  const controller = new AbortController()
  const { signal } = controller
  const cancel = () => controller.abort(parent?.reason)
  if (parent?.aborted) cancel()
  if (signal.aborted) throw signal.reason
  parent?.addEventListener('abort', cancel, { once: true })
  const deadline = window.setTimeout(() => {
    controller.abort(new DOMException('LAN request timed out', 'TimeoutError'))
  }, deadlineMs)
  let reject: () => void = () => {}
  const aborted = new Promise<never>((_, fail) => {
    reject = () => fail(signal.reason)
    signal.addEventListener('abort', reject, { once: true })
  })
  try {
    // The request includes both headers and body; release the caller even if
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
  let data: unknown
  try {
    data = await response.json()
  } catch {
    // Preserve the HTTP status even when an error body is unreadable.
  }
  if (!response.ok) {
    const error = (data as { error?: unknown } | null)?.error
    const code = typeof error === 'string' && error ? error : 'request_failed'
    throw Object.assign(new Error(code), { code, status: response.status }) as ApiError
  }
  // LAN successes are nonempty objects, including pages with no rows. An
  // error envelope under a 2xx status cannot confirm a write either.
  if (
    typeof data !== 'object' ||
    data === null ||
    Array.isArray(data) ||
    Object.keys(data).length === 0 ||
    'error' in data
  ) {
    throw new TypeError('request_failed')
  }
  return data as T
}

export async function requestSignOut() {
  // Relinquish the wait on a lost response; never replay the mutation.
  const result = await fetchJsonWithDeadline<{ signedOut: boolean } | null>('/api/logout', {
    method: 'POST',
  })
  return result?.signedOut === true
}

export async function isSignedOut() {
  try {
    await requestJson('/api/v1/session')
    return false
  } catch (error) {
    return (error as Partial<ApiError>).status === 401
  }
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

export type SessionFailure = 'expired' | 'restricted' | 'administrator-required'

function sessionFailure(error: unknown): SessionFailure | undefined {
  const apiError = error as Partial<ApiError>
  if (apiError.status === 401) return 'expired'
  if (apiError.status === 403 && apiError.code === 'password_change_required') return 'restricted'
  if (apiError.status === 403 && apiError.code === 'administrator_required')
    return 'administrator-required'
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
