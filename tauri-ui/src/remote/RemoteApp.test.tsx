import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RemoteApp from './RemoteApp'
import { requestJson } from './session'
import { getRemoteCopy } from './copy'

type Identity = {
  role: 'guest' | 'administrator' | 'standard_user'
  username: string | null
  mustChangePassword: boolean
} | null
type Account = {
  id: string
  username: string
  role: 'administrator' | 'standard_user'
  enabled: boolean
  createdAt: string
  lastLoginAt: string | null
  mustChangePassword: boolean
  activeSessions: number
}

const copy = getRemoteCopy(false)
const profile = {
  id: 'profile-1',
  name: 'Work backup',
  mode: 'one-way' as const,
  compareMode: 'fast' as const,
  conflictPolicy: 'newest' as const,
  status: 'running' as const,
  includeSubfolders: true,
  includeHidden: false,
  autoStart: true,
  maxFileSizeMB: 0,
  maxConcurrentFiles: 8,
}
const application = {
  application: {
    name: 'OneSync',
    version: '1.0.6-beta.2',
    portable: false,
    developer: 'OneSync',
    releaseNotes: [
      {
        version: '1.0.6-beta.2',
        date: '2026-11-17',
        draft: false,
        title: { en: 'Remote access improvements' },
        items: { en: ['Added a read-only LAN view.'] },
      },
    ],
  },
  hostPreferences: {
    theme: 'system',
    language: 'en',
    formatLocale: 'en-US',
    launchAtLogin: false,
    startInTray: false,
    notificationsEnabled: true,
    remoteAccessEnabled: true,
  },
}

let identity: Identity
let bootstrap: { administratorExists: boolean; selfRegistrationEnabled: boolean }
let accounts: Account[]
let remoteProfiles: (typeof profile)[]
let requests: Array<{ path: string; method: string; body: unknown }> = []
let rejectCurrentPassword = false
let forcedFailure: { path: string; method: string; status: number; error: string } | null = null
let rejectLogout = false
const fetchMock = vi.fn<typeof fetch>()

function jsonResponse(value: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  })
}

function makeHistory(count = 62) {
  return Array.from({ length: count }, (_, index) => ({
    eventId: `history-${index + 1}`,
    time: new Date(Date.UTC(2026, 10, 18, 10, 0, index)).toISOString(),
    profileName: index % 2 ? 'Work backup' : null,
    level: (index === 0 ? 'warning' : 'success') as 'success' | 'warning' | 'error' | 'info',
    operation: 'copy',
    messageKey: 'copiedFile',
    fileName: `report-${String(index + 1).padStart(2, '0')}.txt`,
    bytes: (index + 1) * 1024,
    copied: 1,
    skipped: 0,
    errors: 0,
    downloadable: true,
  }))
}

type HistoryFixtureItem = Omit<ReturnType<typeof makeHistory>[number], 'fileName'> & {
  fileName: string | null
}
let historyItems: HistoryFixtureItem[] = makeHistory()
let downloadStatus = 200

function accountPage(url: URL) {
  const query = (url.searchParams.get('query') ?? '').toLowerCase()
  const role = url.searchParams.get('role') ?? ''
  const matching = accounts.filter(
    (account) =>
      (!query || account.username.toLowerCase().includes(query)) &&
      (!role || account.role === role),
  )
  const page = Number(url.searchParams.get('page') ?? 1)
  const limit = Number(url.searchParams.get('limit') ?? 25)
  const items = matching.slice((page - 1) * limit, page * limit)
  return {
    items,
    total: matching.length,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(matching.length / limit)),
    firstItem: items.length ? (page - 1) * limit + 1 : 0,
    lastItem: items.length ? (page - 1) * limit + items.length : 0,
  }
}

function historyPage(url: URL) {
  const params = url.searchParams
  const fileNameQuery = params.get('fileNameQuery')?.toLowerCase()
  let matching = historyItems.filter(
    (item) =>
      (!fileNameQuery || item.fileName?.toLowerCase().includes(fileNameQuery)) &&
      (!params.get('profileId') || item.profileName === 'Work backup') &&
      (!params.get('level') || item.level === params.get('level')) &&
      (!params.get('from') || item.time >= `${params.get('from')}T00:00:00.000Z`) &&
      (!params.get('to') || item.time <= `${params.get('to')}T23:59:59.999Z`) &&
      (!params.get('minBytes') || item.bytes >= Number(params.get('minBytes'))) &&
      (!params.get('maxBytes') || item.bytes <= Number(params.get('maxBytes'))),
  )
  const sortDirection = params.get('sortDirection') === 'asc' ? 1 : -1
  if (params.get('sortKey') === 'fileName') {
    matching = [...matching].sort(
      (left, right) => sortDirection * (left.fileName ?? '').localeCompare(right.fileName ?? ''),
    )
  }
  const page = Number(params.get('page') ?? 1)
  const limit = Number(params.get('limit') ?? 50)
  const items = matching.slice((page - 1) * limit, page * limit)
  return {
    items,
    total: matching.length,
    files: matching.length,
    bytes: matching.reduce((sum, item) => sum + item.bytes, 0),
    issues: matching.filter((item) => item.level === 'warning' || item.level === 'error').length,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(matching.length / limit)),
    firstItem: items.length ? (page - 1) * limit + 1 : 0,
    lastItem: items.length ? (page - 1) * limit + items.length : 0,
  }
}

function setFetchFixture() {
  fetchMock.mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'https://onesync.test')
    const method = init?.method ?? 'GET'
    let body: unknown = null
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body) as unknown
      } catch {
        body = init.body
      }
    }
    requests.push({ path: `${url.pathname}${url.search}`, method, body })

    if (forcedFailure && url.pathname === forcedFailure.path && method === forcedFailure.method) {
      return jsonResponse({ error: forcedFailure.error }, forcedFailure.status)
    }

    if (url.pathname === '/api/bootstrap') return jsonResponse(bootstrap)
    if (url.pathname === '/api/v1/session') return jsonResponse({ identity })
    if (url.pathname === '/api/login') {
      const login = body as { username?: string }
      if (login.username === 'invalid') {
        const response = jsonResponse({ error: 'account_credentials_invalid' }, 401)
        return response
      }
      identity = {
        role: 'administrator',
        username: login.username ?? 'audit-admin',
        mustChangePassword: false,
      }
      return jsonResponse({ signedIn: true })
    }
    if (url.pathname === '/api/register') {
      const registration = body as { username?: string }
      identity = {
        role: 'standard_user',
        username: registration.username ?? 'reader',
        mustChangePassword: false,
      }
      return jsonResponse({ registered: true }, 201)
    }
    if (url.pathname === '/api/pair') {
      identity = { role: 'guest', username: null, mustChangePassword: false }
      return jsonResponse({ paired: true })
    }
    if (url.pathname === '/api/logout') {
      if (rejectLogout) return jsonResponse({ error: 'request_failed' }, 500)
      identity = null
      return jsonResponse({ signedOut: true })
    }
    if (url.pathname === '/api/v1/overview') {
      return jsonResponse({
        runningProfiles: profile.status === 'running' ? 1 : 0,
        totalProfiles: 1,
        filesCopiedToday: 3,
        totalFileCopies: 42,
        profiles: [profile],
        progress: [
          {
            profileName: profile.name,
            scanId: 2,
            phase: 'scanning',
            scanned: 8,
            processed: 6,
            total: 10,
            copied: 2,
            unchanged: 3,
            timestampUpdated: 0,
            skipped: 1,
            filtered: 0,
            oversized: 0,
            errors: 0,
            bytesCopied: 2048,
            watchersDegraded: 0,
          },
        ],
      })
    }
    if (url.pathname === '/api/v1/profiles') return jsonResponse({ profiles: remoteProfiles })
    if (url.pathname === '/api/v1/history' && method === 'GET')
      return jsonResponse(historyPage(url))
    if (url.pathname.startsWith('/api/v1/history/') && url.pathname.endsWith('/download')) {
      if (downloadStatus === 401) return jsonResponse({ error: 'authentication_required' }, 401)
      if (downloadStatus !== 200) return new Response('download failed', { status: downloadStatus })
      return new Response(new Blob(['isolated test file']), {
        status: 200,
        headers: { 'content-disposition': 'attachment; filename="report.txt"' },
      })
    }
    if (url.pathname === '/api/v1/application') return jsonResponse(application)
    if (url.pathname === '/api/v1/accounts' && method === 'GET')
      return jsonResponse(accountPage(url))
    if (url.pathname === '/api/v1/accounts' && method === 'POST') {
      const newAccount = body as { username: string; role: Account['role'] }
      accounts.push({
        id: `account-${accounts.length + 1}`,
        username: newAccount.username,
        role: newAccount.role,
        enabled: true,
        createdAt: '2026-11-19T00:00:00.000Z',
        lastLoginAt: null,
        mustChangePassword: true,
        activeSessions: 0,
      })
      return jsonResponse({ created: true }, 201)
    }
    if (url.pathname === '/api/v1/accounts/settings/registration' && method === 'PUT') {
      bootstrap = {
        ...bootstrap,
        selfRegistrationEnabled: Boolean((body as { enabled?: boolean }).enabled),
      }
      return jsonResponse(bootstrap)
    }
    if (url.pathname === '/api/v1/account/password' && method === 'PUT') {
      if (rejectCurrentPassword) return jsonResponse({ error: 'account_credentials_invalid' }, 401)
      return jsonResponse({ passwordChanged: true })
    }
    if (url.pathname.startsWith('/api/v1/accounts/')) {
      const parts = url.pathname.split('/').filter(Boolean)
      const id = parts[3]
      if (parts.at(-1) === 'revoke' && method === 'POST') {
        accounts = accounts.map((account) =>
          account.id === id ? { ...account, activeSessions: 0 } : account,
        )
        return jsonResponse({ revoked: true })
      }
      if (parts.at(-1) === 'password' && method === 'POST') return jsonResponse({ reset: true })
      if (method === 'PATCH') {
        const update = body as Partial<Account>
        accounts = accounts.map((account) =>
          account.id === id ? { ...account, ...update } : account,
        )
        return jsonResponse({ updated: true })
      }
      if (method === 'DELETE') {
        accounts = accounts.filter((account) => account.id !== id)
        return jsonResponse({ deleted: true })
      }
    }
    return jsonResponse({ error: 'request_failed' }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
}

async function selectRoute(
  container: HTMLElement,
  route: 'overview' | 'profiles' | 'history' | 'settings' | 'about' | 'accounts' | 'account',
) {
  const navItem = container.querySelector<HTMLElement>(`.remote-nav-item[data-route="${route}"]`)
  if (!navItem) throw new Error(`Remote route '${route}' was not rendered.`)
  fireEvent.click(navItem)
  const title = {
    overview: copy.overview,
    profiles: copy.profiles,
    history: copy.history,
    settings: copy.settings,
    about: copy.about,
    accounts: copy.accounts,
    account: copy.myAccount,
  }[route]
  await screen.findByRole('heading', { name: title })
}

function focusAndClick(element: HTMLElement) {
  element.focus()
  fireEvent.click(element)
}

async function renderRemote(
  initialIdentity: Identity = {
    role: 'administrator',
    username: 'audit-admin',
    mustChangePassword: false,
  },
) {
  identity = initialIdentity
  const view = render(<RemoteApp cspNonce="test-nonce" />)
  if (initialIdentity) await screen.findByRole('heading', { name: copy.overview })
  else await screen.findByRole('tab', { name: copy.accountSignInShort })
  return view
}

beforeEach(() => {
  identity = { role: 'administrator', username: 'audit-admin', mustChangePassword: false }
  bootstrap = { administratorExists: true, selfRegistrationEnabled: true }
  accounts = [
    {
      id: 'admin-1',
      username: 'audit-admin',
      role: 'administrator',
      enabled: true,
      createdAt: '2026-11-17T08:00:00.000Z',
      lastLoginAt: '2026-11-18T10:00:00.000Z',
      mustChangePassword: false,
      activeSessions: 2,
    },
    {
      id: 'reader-1',
      username: 'test-reader',
      role: 'standard_user',
      enabled: true,
      createdAt: '2026-11-17T09:00:00.000Z',
      lastLoginAt: null,
      mustChangePassword: true,
      activeSessions: 1,
    },
  ]
  remoteProfiles = Array.from({ length: 27 }, (_, index) => ({
    ...profile,
    id: `profile-${index + 1}`,
    name: `Folder ${String(index + 1).padStart(2, '0')}`,
  }))
  historyItems = makeHistory()
  downloadStatus = 200
  requests = []
  rejectCurrentPassword = false
  forcedFailure = null
  rejectLogout = false
  fetchMock.mockReset()
  window.sessionStorage.clear()
  setFetchFixture()
  // JSDOM has no layout. Give Tabster the geometry it needs to focus dialog controls.
  vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, window.innerWidth, window.innerHeight),
  )
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.parentElement
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((media: string) => ({
      matches: false,
      media,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  })
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:onesync-test'),
  })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  class TestResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: TestResizeObserver })
  vi.stubGlobal('ResizeObserver', TestResizeObserver)
  localStorage.clear()
})

afterEach(async () => {
  cleanup()
  await waitFor(() => expect(document.querySelectorAll('.remote-dialog').length).toBe(0))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('remote read deadlines', () => {
  it.each(['', '{"created":', 'null', '[]', 'true', '{}', '{"error":"request_failed"}'])(
    'treats an invalid write acknowledgement (%s) as unknown without replaying the request',
    async (body) => {
      fetchMock.mockResolvedValueOnce(new Response(body, { status: 201 }))
      await expect(requestJson('/api/v1/accounts', { method: 'POST' })).rejects.toMatchObject({
        code: 'mutation_outcome_unknown',
      })
      expect(fetchMock).toHaveBeenCalledOnce()
    },
  )

  it('retains an authentication failure status even when the body is unreadable', async () => {
    fetchMock.mockResolvedValueOnce(new Response('', { status: 401 }))
    await expect(requestJson('/api/v1/session')).rejects.toMatchObject({
      status: 401,
      code: 'request_failed',
    })
  })

  it('ends a lost mutation with an unknown result, without replaying it', async () => {
    vi.useFakeTimers()
    try {
      fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
      const result = expect(requestJson('/api/login', { method: 'POST' })).rejects.toMatchObject({
        code: 'mutation_outcome_unknown',
      })
      await vi.advanceTimersByTimeAsync(30000)
      await result
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
  it('leaves the loading state and retries a hung Profiles read without replaying any writes', async () => {
    vi.useFakeTimers()
    try {
      const original = fetchMock.getMockImplementation()!
      const signals: (AbortSignal | null | undefined)[] = []
      let hung = true
      fetchMock.mockImplementation((input, init) => {
        if (hung && String(input) === '/api/v1/profiles') {
          signals.push(init?.signal)
          return new Promise<Response>(() => {})
        }
        return original(input, init)
      })
      await act(async () => {
        render(<RemoteApp cspNonce="test-nonce" />)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: copy.profiles }))
      })
      expect(screen.getByText(copy.loading)).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })
      expect(signals).toHaveLength(1)
      expect(signals[0]?.aborted).toBe(true)
      expect(screen.queryByText(copy.loading)).toBeNull()
      hung = false
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: copy.retry }))
      })
      expect(screen.getByText(remoteProfiles[0].name)).toBeTruthy()
      expect(requests.every(({ method }) => method === 'GET')).toBe(true)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('bounds a hung session body and a hung startup retry before recovering to sign-in', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      const original = fetchMock.getMockImplementation()!
      const signals: (AbortSignal | null | undefined)[] = []
      const readBody = vi.fn(() => new Promise<never>(() => {}))
      fetchMock.mockImplementation((input, init) => {
        if (String(input) !== '/api/v1/session') return original(input, init)
        signals.push(init?.signal)
        if (signals.length === 1) {
          const response = jsonResponse({})
          response.json = readBody
          return Promise.resolve(response)
        }
        if (signals.length === 2) return new Promise<Response>(() => {})
        return Promise.resolve(jsonResponse({ error: 'authentication_required' }, 401))
      })
      await act(async () => {
        render(<RemoteApp cspNonce="test-nonce" />)
      })
      expect(readBody).toHaveBeenCalledOnce()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })
      expect(signals[0]?.aborted).toBe(true)
      expect(screen.getByText(copy.automaticRetry, { exact: false })).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(signals).toHaveLength(2)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000)
      })
      expect(signals[1]?.aborted).toBe(true)
      expect(signals).toHaveLength(3)
      expect(screen.getByRole('tab', { name: copy.accountSignInShort })).toBeTruthy()
      expect(screen.queryByText(copy.automaticRetry, { exact: false })).toBeNull()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps prior History rows visible when background refresh fails and refreshes again', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      historyItems = makeHistory(1)
      await act(async () => {
        render(<RemoteApp cspNonce="test-nonce" />)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: copy.history }))
      })
      const renderedFile = () => screen.queryAllByText('report-01.txt')
      expect(renderedFile().length).toBeGreaterThan(0)
      for (const body of ['{"items":[', '{}']) {
        fetchMock.mockResolvedValueOnce(new Response(body))
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000)
        })
        expect(renderedFile().length).toBeGreaterThan(0)
      }

      forcedFailure = {
        path: '/api/v1/history',
        method: 'GET',
        status: 503,
        error: 'request_failed',
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(renderedFile().length).toBeGreaterThan(0)
      expect(screen.queryByRole('button', { name: copy.retry })).toBeNull()
      forcedFailure = null
      historyItems = []
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(renderedFile()).toHaveLength(0)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('keeps Profiles visible but marks them stale until the next successful update', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      await act(async () => {
        render(<RemoteApp cspNonce="test-nonce" />)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: copy.profiles }))
      })
      expect(screen.getByText('Folder 01')).toBeTruthy()
      forcedFailure = {
        path: '/api/v1/profiles',
        method: 'GET',
        status: 503,
        error: 'request_failed',
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.getByText('Folder 01')).toBeTruthy()
      const stale = 'Could not refresh this page. The information shown may be out of date.'
      expect(screen.getByText(stale)).toBeTruthy()
      forcedFailure = null
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.queryByText(stale)).toBeNull()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('removes the Accounts view and its rows when the host reports a changed role on focus', async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const view = await renderRemote()
    await selectRoute(view.container, 'accounts')
    expect((await screen.findAllByText('test-reader')).length).toBeGreaterThan(0)

    identity = { role: 'standard_user', username: 'audit-admin', mustChangePassword: false }
    fireEvent.focus(window)
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: copy.accounts })).toBeNull()
      expect(screen.queryAllByText('test-reader')).toHaveLength(0)
    })
  })

  it('clears cached Accounts when a routine refresh reports that administrator access is required', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      await act(async () => {
        render(<RemoteApp cspNonce="test-nonce" />)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: copy.accounts }))
      })
      expect(screen.queryAllByText('test-reader').length).toBeGreaterThan(0)
      forcedFailure = {
        path: '/api/v1/accounts',
        method: 'GET',
        status: 403,
        error: 'administrator_required',
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.getByText(copy.adminRequired)).toBeTruthy()
      expect(screen.queryAllByText('test-reader')).toHaveLength(0)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('aborts a superseded Profiles read and ignores its late unauthorized response', async () => {
    const original = fetchMock.getMockImplementation()!
    let receive: ((value: Response) => void) | undefined
    let signal: AbortSignal | null | undefined
    fetchMock.mockImplementation((input, init) => {
      if (String(input) === '/api/v1/profiles') {
        signal = init?.signal
        return new Promise<Response>((resolve) => {
          receive = resolve
        })
      }
      return original(input, init)
    })
    await act(async () => {
      render(<RemoteApp cspNonce="test-nonce" />)
    })
    fireEvent.click(screen.getByRole('button', { name: copy.profiles }))
    fireEvent.click(screen.getByRole('button', { name: copy.settings }))
    expect(signal?.aborted).toBe(true)
    await act(async () => receive?.(jsonResponse({ error: 'authentication_required' }, 401)))
    expect(screen.getByRole('heading', { name: copy.settings })).toBeTruthy()
    expect(screen.queryByRole('tab', { name: copy.accountSignInShort })).toBeNull()
  })

  it('expires a workspace on a denied companion read without waiting for a hung History response', async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      await act(async () => {
        render(<RemoteApp cspNonce="test-nonce" />)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: copy.history }))
      })
      const original = fetchMock.getMockImplementation()!
      let pending: AbortSignal | null | undefined
      fetchMock.mockImplementation((input, init) => {
        if (String(input).startsWith('/api/v1/history?')) {
          pending = init?.signal
          return new Promise<Response>(() => {})
        }
        return original(input, init)
      })
      forcedFailure = {
        path: '/api/v1/profiles',
        method: 'GET',
        status: 401,
        error: 'authentication_required',
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(pending?.aborted).toBe(true)
      expect(screen.getByRole('tab', { name: copy.accountSignInShort })).toBeTruthy()
      expect(document.querySelector('.remote-shell')).toBeNull()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})

describe('remote startup recovery', () => {
  it.each(['signed out', 'signed in'] as const)(
    'recovers while visible when the browser is %s',
    async (session) => {
      vi.useFakeTimers()
      try {
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        forcedFailure = {
          path: '/api/bootstrap',
          method: 'GET',
          status: 503,
          error: 'request_failed',
        }

        await act(async () => {
          render(<RemoteApp cspNonce="test-nonce" />)
        })
        expect(screen.getByText(copy.automaticRetry, { exact: false })).toBeTruthy()

        forcedFailure =
          session === 'signed out'
            ? {
                path: '/api/v1/session',
                method: 'GET',
                status: 401,
                error: 'authentication_required',
              }
            : null
        requests = []
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000)
        })
        expect(requests).toHaveLength(0)
        expect(screen.getByText(copy.automaticRetry, { exact: false })).toBeTruthy()

        visibility.mockReturnValue('visible')
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000)
        })

        expect(requests.filter(({ path }) => path === '/api/bootstrap')).toHaveLength(1)
        expect(requests.filter(({ path }) => path === '/api/v1/session')).toHaveLength(1)
        expect(screen.queryByText(copy.automaticRetry, { exact: false })).toBeNull()
        if (session === 'signed out') {
          expect(screen.getByRole('tab', { name: copy.accountSignInShort })).toBeTruthy()
          expect(requests.some(({ path }) => path === '/api/v1/overview')).toBe(false)
          await act(async () => {
            await vi.advanceTimersByTimeAsync(5000)
          })
          expect(requests.filter(({ path }) => path === '/api/v1/session')).toHaveLength(1)
        } else {
          expect(screen.getByRole('heading', { name: copy.overview })).toBeTruthy()
          expect(requests.some(({ path }) => path === '/api/v1/overview')).toBe(true)
        }
      } finally {
        cleanup()
        vi.useRealTimers()
      }
    },
  )
})

describe('remote UI user operations', () => {
  it('provides localized placeholder guidance for remote text and filter fields', () => {
    const vietnameseCopy = getRemoteCopy(true)

    expect(vietnameseCopy.usernamePlaceholder).toBe('Ví dụ: linh')
    expect(vietnameseCopy.temporaryPasswordPlaceholder).toBe('Tạo mật khẩu tạm thời')
    expect(vietnameseCopy.currentPasswordPlaceholder).toBe('Nhập mật khẩu hiện tại')
    expect(vietnameseCopy.newPasswordPlaceholder).toBe('Từ 12 ký tự')
    expect(vietnameseCopy.activitySearchPlaceholder).toBe('Tìm nội dung hoạt động')
    expect(vietnameseCopy.anySizePlaceholder).toBe('Bất kỳ')
  })

  it('applies the selected remote theme to native browser controls', async () => {
    localStorage.setItem('onesync.remote.theme', 'dark')
    await renderRemote()

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })

  it('waits for a short new password before showing its validation message', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'account')
    const newPassword = view.container.querySelector<HTMLInputElement>(
      '.remote-account-password-form input[name="newPassword"]',
    )!

    expect(screen.queryByText(copy.passwordHelp)).toBeNull()
    fireEvent.change(newPassword, { target: { value: 'short' } })
    expect(screen.queryByText(copy.passwordHelp)).toBeNull()
    fireEvent.blur(newPassword)
    expect(await screen.findByText(copy.passwordHelp)).toBeTruthy()
    expect(newPassword.getAttribute('aria-invalid')).toBe('true')

    fireEvent.change(newPassword, { target: { value: 'ValidPassword123!' } })
    expect(screen.queryByText(copy.passwordHelp)).toBeNull()
    expect(newPassword.getAttribute('aria-invalid')).not.toBe('true')
  })

  it('keeps page headers free of help popovers and removes the repeated footer strip', async () => {
    const view = await renderRemote()

    expect(view.container.querySelector('.remote-header .remote-help-trigger')).toBeNull()
    expect(view.container.querySelector('.remote-footer')).toBeNull()
    await selectRoute(view.container, 'accounts')
    expect(view.container.querySelector('.remote-header .remote-help-trigger')).toBeNull()
    expect(view.container.querySelector('.remote-footer')).toBeNull()
  })

  it('requires a password change when a protected view returns the server policy error', async () => {
    forcedFailure = {
      path: '/api/v1/overview',
      method: 'GET',
      status: 403,
      error: 'password_change_required',
    }
    identity = { role: 'administrator', username: 'audit-admin', mustChangePassword: false }
    const view = render(<RemoteApp cspNonce="test-nonce" />)

    expect(await screen.findByRole('heading', { name: copy.forcePasswordChange })).toBeTruthy()
    expect(view.container.querySelector('.remote-account-password-form')).toBeTruthy()
    expect(await screen.findByText(copy.passwordChangeRequired)).toBeTruthy()
  })

  it('clears the local remote session even when the host rejects logout', async () => {
    rejectLogout = true
    const view = await renderRemote()

    fireEvent.keyDown(screen.getByRole('button', { name: copy.accountActions }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: copy.signOut }))

    expect(await screen.findByRole('tab', { name: copy.accountSignInShort })).toBeTruthy()
    expect(
      requests.some((request) => request.path === '/api/logout' && request.method === 'POST'),
    ).toBe(true)
    expect(view.container.querySelector('.remote-nav')).toBeNull()
    expect(
      await screen.findByText('This tab is locked. The host has not confirmed sign-out.'),
    ).toBeTruthy()

    expect(screen.getByText(/in OneSync Desktop Settings and select Revoke sessions/)).toBeTruthy()

    view.unmount()
    const locked = render(<RemoteApp cspNonce="test-nonce" />)
    expect(
      await screen.findByText('This tab is locked. The host has not confirmed sign-out.'),
    ).toBeTruthy()
    expect(locked.container.querySelector('.remote-nav')).toBeNull()
    const check = screen.getByRole('button', { name: 'Check sign-out' })
    identity = null
    forcedFailure = {
      path: '/api/v1/session',
      method: 'GET',
      status: 401,
      error: 'authentication_required',
    }
    fireEvent.click(check)
    expect(
      await screen.findByText(
        'The host found no active session for this browser. Previous sessions were not verified.',
      ),
    ).toBeTruthy()
    expect(screen.queryByText('The host confirmed sign-out for this session.')).toBeNull()
    expect(requests.filter((request) => request.path === '/api/logout')).toHaveLength(1)
  })

  it('locks Remote immediately and requires an explicit sign-out acknowledgement', async () => {
    const original = fetchMock.getMockImplementation()!
    let respond!: (response: Response) => void
    fetchMock.mockImplementation((input, init) => {
      if (String(input) === '/api/logout') {
        return new Promise<Response>((resolve) => {
          respond = resolve
        })
      }
      return original(input, init)
    })
    const view = await renderRemote()
    fireEvent.keyDown(screen.getByRole('button', { name: copy.accountActions }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: copy.signOut }))

    expect(view.container.querySelector('.remote-nav')).toBeNull()
    expect(screen.getByText('Waiting for the host to confirm sign-out…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Check sign-out' })).toBeNull()
    await act(async () => respond(jsonResponse({})))
    expect(
      screen.getByText('This tab is locked. The host has not confirmed sign-out.'),
    ).toBeTruthy()
    expect(screen.queryByText('The host confirmed sign-out for this session.')).toBeNull()
  })

  it('shows confirmation for this session after the host acknowledges sign-out', async () => {
    await renderRemote()
    fireEvent.keyDown(screen.getByRole('button', { name: copy.accountActions }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: copy.signOut }))

    expect(await screen.findByText('The host confirmed sign-out for this session.')).toBeTruthy()
  })

  it('stops waiting for a lost sign-out acknowledgement without retrying the POST', async () => {
    vi.useFakeTimers()
    try {
      const original = fetchMock.getMockImplementation()!
      let logoutSignal: AbortSignal | null | undefined
      const logouts = vi.fn(() => new Promise<Response>(() => {}))
      fetchMock.mockImplementation((input, init) => {
        if (String(input) === '/api/logout') {
          logoutSignal = init?.signal
          return logouts()
        }
        return original(input, init)
      })
      await act(async () => {
        render(<RemoteApp cspNonce="test-nonce" />)
      })
      fireEvent.keyDown(screen.getByRole('button', { name: copy.accountActions }), { key: 'Enter' })
      fireEvent.click(screen.getByRole('menuitem', { name: copy.signOut }))
      expect(screen.getByText(copy.logoutPending)).toBeTruthy()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })
      expect(screen.getByText(copy.logoutUnconfirmed)).toBeTruthy()
      expect(logoutSignal?.aborted).toBe(true)
      expect(logouts).toHaveBeenCalledTimes(1)
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('starts the next account as a standard user after creating an administrator', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'accounts')
    const openCreate = async () => {
      focusAndClick(await screen.findByRole('button', { name: copy.createUser }))
      return screen.findByRole('dialog', { name: copy.createUser })
    }
    const dialog = await openCreate()
    for (const [name, value] of Object.entries({
      username: 'next-admin',
      password: 'CorrectPassword123!',
      confirmPassword: 'CorrectPassword123!',
    })) {
      fireEvent.change(dialog.querySelector(`input[name="${name}"]`)!, { target: { value } })
    }
    fireEvent.click(dialog.querySelector('[data-slot=select-trigger]')!)
    fireEvent.click(await screen.findByRole('option', { name: copy.administrator }))
    fireEvent.submit(dialog.querySelector('form')!)
    await waitFor(() => expect(dialog.isConnected).toBe(false))
    expect(accounts.find((account) => account.username === 'next-admin')?.role).toBe(
      'administrator',
    )
    const next = await openCreate()
    expect(new FormData(next.querySelector('form')!).get('role')).toBe('standard_user')
  })

  it('discards unsaved role and status changes when reopening the same account', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'accounts')
    await screen.findAllByText('test-reader')
    const openReader = async () => {
      const row = [...view.container.querySelectorAll('.remote-account-table tbody tr')].find(
        (candidate) => candidate.textContent?.includes('test-reader'),
      )
      focusAndClick(row!.querySelector('button')!)
      return screen.findByRole('dialog', { name: 'test-reader' })
    }
    const dialog = await openReader()
    fireEvent.click(dialog.querySelector('[data-slot=select-trigger]')!)
    fireEvent.click(await screen.findByRole('option', { name: copy.administrator }))
    fireEvent.click(within(dialog).getByRole('switch', { name: copy.accountStatus }))
    fireEvent.click(dialog.querySelector('.remote-dialog-close')!)
    await waitFor(() => expect(dialog.isConnected).toBe(false))
    const next = await openReader()
    expect(next.querySelector('[data-slot=select-trigger]')?.textContent).toContain(
      copy.standardUser,
    )
    expect(
      within(next).getByRole('switch', { name: copy.accountStatus }).getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('keeps the account creation dialog open and reports a username conflict', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'accounts')

    forcedFailure = {
      path: '/api/v1/accounts',
      method: 'POST',
      status: 409,
      error: 'account_username_unavailable',
    }
    focusAndClick(screen.getByRole('button', { name: copy.createUser }))
    const createDialog = await screen.findByRole('dialog', { name: copy.createUser })
    fireEvent.change(createDialog.querySelector<HTMLInputElement>('input[name="username"]')!, {
      target: { value: 'test-reader' },
    })
    fireEvent.change(createDialog.querySelector<HTMLInputElement>('input[name="password"]')!, {
      target: { value: 'CorrectPassword123!' },
    })
    fireEvent.change(
      createDialog.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!,
      { target: { value: 'CorrectPassword123!' } },
    )
    fireEvent.submit(createDialog.querySelector('form')!)
    expect((await screen.findAllByText(copy.accountDuplicate)).length).toBeGreaterThan(0)
    expect(screen.getByRole('dialog', { name: copy.createUser })).toBeTruthy()
    fireEvent.click(createDialog.querySelector<HTMLButtonElement>('.remote-dialog-close')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(createDialog.isConnected).toBe(false))
    expect(accounts).toHaveLength(2)
    expect(view.container.querySelector('.remote-account-table')).toBeTruthy()
  })

  it('handles account login failure/success, registration validation and Guest pairing', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const view = await renderRemote(null)
    const username = screen.getByRole('textbox', { name: copy.username })
    const password = view.container.querySelector<HTMLInputElement>(
      '.remote-auth-form input[name="password"]',
    )!
    expect((username as HTMLInputElement).placeholder).toBe(copy.usernamePlaceholder)
    expect(password.placeholder).toBe(copy.passwordPlaceholder)
    fireEvent.change(username, { target: { value: 'invalid' } })
    fireEvent.change(password, { target: { value: 'wrong-password' } })
    fireEvent.click(screen.getByRole('button', { name: copy.signIn }))
    await waitFor(() =>
      expect(requests.some((request) => request.path === '/api/login')).toBe(true),
    )
    expect(await screen.findByText(copy.invalidLogin)).toBeTruthy()

    fireEvent.change(username, { target: { value: 'audit-admin' } })
    fireEvent.change(password, { target: { value: 'correct-password' } })
    fireEvent.click(screen.getByRole('button', { name: copy.signIn }))
    expect(await screen.findByRole('heading', { name: copy.overview })).toBeTruthy()
    expect(
      requests.some((request) => request.path === '/api/login' && request.method === 'POST'),
    ).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: copy.signOut }))
    expect(await screen.findByRole('tab', { name: copy.accountSignInShort })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: copy.register }))
    expect(await screen.findByRole('tab', { name: copy.registerTab })).toBeTruthy()
    expect(
      view.container.querySelector<HTMLInputElement>('.remote-auth-form input[name="password"]')
        ?.placeholder,
    ).toBe('12 or more characters')
    expect(screen.getByText('Create password')).toBeTruthy()
    expect(
      view.container.querySelector<HTMLInputElement>(
        '.remote-auth-form input[name="confirmPassword"]',
      )?.placeholder,
    ).toBe(copy.confirmPasswordPlaceholder)
    fireEvent.change(screen.getByRole('textbox', { name: copy.username }), {
      target: { value: 'new-reader' },
    })
    fireEvent.change(
      view.container.querySelector<HTMLInputElement>('.remote-auth-form input[name="password"]')!,
      { target: { value: 'CorrectPassword123!' } },
    )
    fireEvent.change(
      view.container.querySelector<HTMLInputElement>(
        '.remote-auth-form input[name="confirmPassword"]',
      )!,
      { target: { value: 'DifferentPassword123!' } },
    )
    fireEvent.click(screen.getByRole('button', { name: copy.createAccount }))
    const confirmationError = await screen.findByText('The passwords do not match.')
    const confirmation = view.container.querySelector<HTMLInputElement>(
      'input[name="confirmPassword"]',
    )!
    expect(confirmation.getAttribute('aria-invalid')).toBe('true')
    expect(confirmation.getAttribute('aria-describedby')?.split(' ')).toContain(
      confirmationError.id,
    )
    expect(document.activeElement).toBe(confirmation)
    expect(requests.some((request) => request.path === '/api/register')).toBe(false)

    fireEvent.change(
      view.container.querySelector<HTMLInputElement>(
        '.remote-auth-form input[name="confirmPassword"]',
      )!,
      { target: { value: 'CorrectPassword123!' } },
    )
    fireEvent.click(screen.getByRole('button', { name: copy.createAccount }))
    await screen.findByRole('heading', { name: copy.overview })
    expect(identity?.role).toBe('standard_user')
    expect(view.container.querySelector('.remote-nav-item[data-route="accounts"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: copy.signOut }))
    fireEvent.mouseDown(await screen.findByRole('tab', { name: copy.guestAccessShort }), {
      button: 0,
    })
    const pairingInput = screen.getByRole<HTMLInputElement>('textbox', { name: copy.pairingCode })
    pairingInput.focus()
    fireEvent.paste(pairingInput, { clipboardData: { getData: () => 'ab12-cd34-ef56' } })
    expect(pairingInput.value).toBe('AB12CD34EF56')
    fireEvent.click(screen.getByRole('button', { name: copy.pair }))
    await screen.findByRole('heading', { name: copy.overview })
    expect(identity?.role).toBe('guest')
    expect(view.container.querySelector('.remote-nav-item[data-route="accounts"]')).toBeNull()
    fireEvent.click(view.container.querySelector('.remote-nav-item[data-route="account"]')!)
    expect(await screen.findByText(copy.guestPasswordNote)).toBeTruthy()
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('reveals and hides passwords independently in sign-in and registration', async () => {
    const view = await renderRemote(null)
    const loginPassword = view.container.querySelector<HTMLInputElement>(
      '.remote-auth-form input[name="password"]',
    )!
    const showLoginPassword = screen.getByRole('button', { name: 'Show password' })

    expect(loginPassword.type).toBe('password')
    fireEvent.click(showLoginPassword)
    expect(loginPassword.type).toBe('text')
    const hideLoginPassword = screen.getByRole('button', { name: 'Hide password' })
    expect(hideLoginPassword.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(hideLoginPassword)
    expect(loginPassword.type).toBe('password')

    fireEvent.click(screen.getByRole('button', { name: copy.register }))
    const registrationForm = view.container.querySelector<HTMLFormElement>('.remote-auth-form')!
    const password = registrationForm.querySelector<HTMLInputElement>('input[name="password"]')!
    const confirmation = registrationForm.querySelector<HTMLInputElement>(
      'input[name="confirmPassword"]',
    )!
    const showButtons = within(registrationForm).getAllByRole('button', { name: 'Show password' })
    expect(showButtons).toHaveLength(2)

    fireEvent.click(showButtons[0])
    expect(password.type).toBe('text')
    expect(confirmation.type).toBe('password')
    fireEvent.click(within(registrationForm).getByRole('button', { name: 'Hide password' }))
    expect(password.type).toBe('password')
    expect(confirmation.type).toBe('password')
  })

  it('uses the official Sidebar menu with an accessible current route and persistent collapse', async () => {
    const view = await renderRemote()
    const wrapper = view.container.querySelector('[data-slot="sidebar-wrapper"]')
    const sidebar = view.container.querySelector('[data-slot="sidebar"]')
    const navigation = screen.getByRole('navigation', { name: copy.workspace })
    const menu = within(navigation).getByRole('list')
    expect(wrapper?.classList.contains('remote-shell')).toBe(true)
    expect(sidebar).toBeTruthy()
    expect(screen.queryByText(copy.workspace)).toBeNull()
    expect(menu.getAttribute('data-slot')).toBe('sidebar-menu')

    const overview = within(menu).getByRole('button', { name: copy.overview })
    expect(overview.getAttribute('data-slot')).toBe('sidebar-menu-button')
    expect(overview.getAttribute('aria-current')).toBe('page')
    expect(overview.getAttribute('data-active')).toBe('true')

    await selectRoute(view.container, 'profiles')
    const profiles = within(menu).getByRole('button', { name: copy.profiles })
    expect(profiles.getAttribute('aria-current')).toBe('page')
    expect(profiles.getAttribute('data-active')).toBe('true')
    expect(overview.getAttribute('aria-current')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: copy.collapseNavigation }))
    expect(sidebar?.getAttribute('data-state')).toBe('collapsed')
    expect(within(menu).getByRole('button', { name: copy.profiles })).toBe(profiles)
    expect(profiles.getAttribute('title')).toBeNull()
    expect(localStorage.getItem('onesync.remote.nav-collapsed')).toBe('true')
  })

  it('searches/sorts/pages Profiles and operates Settings, navigation, account menu, and About dialogs', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'profiles')
    await screen.findByText('Folder 01')
    const search = screen.getByRole('searchbox', { name: copy.searchProfiles })
    fireEvent.change(search, { target: { value: 'Folder 26' } })
    expect(await screen.findByText('Folder 26')).toBeTruthy()
    expect(screen.queryByText('Folder 25')).toBeNull()

    fireEvent.change(search, { target: { value: '' } })
    fireEvent.click(screen.getByRole('combobox', { name: copy.profileSort }))
    fireEvent.click(await screen.findByRole('option', { name: copy.profileNameDescending }))
    expect(await screen.findByText('Folder 27')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: `${copy.last} page` }))
    expect(await screen.findByText('Folder 02')).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: copy.profileDetails })[0])
    const details = await screen.findByRole('dialog', { name: 'Folder 02' })
    expect(within(details).getByText(copy.includeSubfolders)).toBeTruthy()
    fireEvent.click(details.querySelector<HTMLButtonElement>('.remote-dialog-close')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await selectRoute(view.container, 'settings')
    fireEvent.click(screen.getByRole('combobox', { name: copy.themePreference }))
    fireEvent.click(await screen.findByRole('option', { name: copy.themeDarkOption }))
    expect(view.container.querySelector('.remote-shell')?.getAttribute('data-theme')).toBe('dark')
    fireEvent.click(screen.getByRole('combobox', { name: copy.browserLanguage }))
    fireEvent.click(await screen.findByRole('option', { name: copy.languageVietnamese }))
    const vietnamese = getRemoteCopy(true)
    expect(await screen.findByRole('heading', { name: vietnamese.settings })).toBeTruthy()
    expect(localStorage.getItem('onesync.remote.language')).toBe('vi')

    const collapse = screen.getByRole('button', { name: vietnamese.collapseNavigation })
    fireEvent.click(collapse)
    expect(
      view.container
        .querySelector('.remote-shell')
        ?.classList.contains('remote-shell--nav-collapsed'),
    ).toBe(true)
    expect(localStorage.getItem('onesync.remote.nav-collapsed')).toBe('true')
    fireEvent.keyDown(screen.getByRole('button', { name: vietnamese.accountActions }), {
      key: 'Enter',
    })
    expect(await screen.findByRole('menu')).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: vietnamese.signOut }))
    expect(await screen.findByRole('tab', { name: vietnamese.accountSignInShort })).toBeTruthy()

    view.unmount()
    identity = { role: 'administrator', username: 'audit-admin', mustChangePassword: false }
    localStorage.setItem('onesync.remote.language', 'en')
    const aboutView = await renderRemote()
    await selectRoute(aboutView.container, 'about')
    await screen.findByRole('heading', { name: copy.about })
    fireEvent.click(screen.getByRole('button', { name: copy.syncGuide }))
    const guide = await screen.findByRole('dialog', { name: copy.syncGuideTitle })
    expect(within(guide).getByText(copy.guideModesBody)).toBeTruthy()
    fireEvent.click(guide.querySelector<HTMLButtonElement>('.remote-dialog-close')!)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('maps decomposed Vietnamese History activity to canonical message keys', async () => {
    const language = getRemoteCopy(true)
    localStorage.setItem('onesync.remote.language', 'vi')
    const view = render(<RemoteApp cspNonce="test-nonce" />)
    await screen.findByRole('heading', { name: language.overview })
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-route="history"]')!)
    fireEvent.click(await screen.findByRole('button', { name: language.filterButton }))
    fireEvent.click(screen.getByRole('button', { name: language.advancedFilters }))
    fireEvent.change(screen.getByPlaceholderText(language.activitySearchPlaceholder), {
      target: { value: language.copiedFile.normalize('NFD') },
    })
    fireEvent.click(screen.getByRole('button', { name: language.applyFilters }))
    await waitFor(() => {
      const matching = requests.find(({ path }) => path.includes('activityQuery='))
      expect(matching).toBeDefined()
      const query = new URL(matching!.path, 'https://onesync.test').searchParams
      expect(query.get('activityQuery')).toBe(language.copiedFile.normalize('NFC'))
      expect(query.get('activityMessageKeys')?.split(',')).toContain('copiedFile')
    })
  })

  it('shows and searches for the stream data warning in Remote History', async () => {
    historyItems = [
      {
        ...historyItems[0],
        level: 'warning',
        operation: 'sync',
        fileName: null,
        bytes: 0,
        messageKey: 'syncStreamMetadataWarning',
        downloadable: false,
      },
    ]
    const view = await renderRemote()
    await selectRoute(view.container, 'history')
    const warning = await screen.findByRole('row', { name: /additional file data/ })
    expect(within(warning).queryByRole('button', { name: new RegExp(copy.download) })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: copy.filterButton }))
    fireEvent.click(screen.getByRole('button', { name: copy.advancedFilters }))
    fireEvent.change(screen.getByPlaceholderText(copy.activitySearchPlaceholder), {
      target: { value: 'additional file data' },
    })
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    await waitFor(() => {
      const matching = requests.find(({ path }) => path.includes('activityQuery='))
      expect(matching).toBeDefined()
      const query = new URL(matching!.path, 'https://onesync.test').searchParams
      expect(query.get('activityMessageKeys')).toBe('syncStreamMetadataWarning')
    })
  })

  it('keeps Vietnamese History formatting stable after loading English host preferences', async () => {
    const language = getRemoteCopy(true)
    localStorage.setItem('onesync.remote.language', 'vi')
    const view = render(<RemoteApp cspNonce="test-nonce" />)
    await screen.findByRole('heading', { name: language.overview })
    const historyRoute = view.container.querySelector<HTMLButtonElement>('[data-route="history"]')!
    fireEvent.click(historyRoute)
    const recent = historyItems[0]
    const formatted = new Intl.DateTimeFormat('vi-VN', {
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(new Date(recent.time))
    expect((await screen.findAllByText(formatted)).length).toBeGreaterThan(0)
    fireEvent.click(view.container.querySelector<HTMLButtonElement>('[data-route="settings"]')!)
    await screen.findByText('en-US')
    fireEvent.click(historyRoute)
    expect((await screen.findAllByText(formatted)).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: language.history })).toBeTruthy()
  })

  it('retains the total and size preference without page controls for empty History', async () => {
    historyItems = []
    const view = await renderRemote()
    await selectRoute(view.container, 'history')
    expect(await screen.findByText(copy.noHistory)).toBeTruthy()
    const footer = view.container.querySelector<HTMLElement>(
      '.remote-history-page .remote-pagination-row',
    )!
    expect(footer.querySelector('.remote-pagination-summary__full')?.textContent).toContain('0')
    expect(within(footer).getByRole('combobox', { name: copy.rowsPerPage })).toBeTruthy()
    expect(footer.querySelector('.remote-pagination-controls')).toBeNull()
  })

  it('keeps the Profiles range in the bottom footer without disabled controls on a single page', async () => {
    remoteProfiles = [profile]
    const view = await renderRemote()
    await selectRoute(view.container, 'profiles')
    expect(await screen.findByText(profile.name)).toBeTruthy()
    const footer = view.container.querySelector('.remote-profiles-page .remote-pagination-wrap')
    expect(footer?.querySelector('.remote-pagination-summary__full')?.textContent).toBe(
      'Showing 1–1 of 1',
    )
    expect(footer?.querySelector('.remote-pagination-controls')).toBeNull()
    expect(view.container.querySelector('.remote-page__body .remote-list-summary')).toBeNull()
  })

  it('filters, validates, sorts, resizes, paginates, changes density, and downloads History rows', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'history')
    await waitFor(() => expect(screen.getAllByText('report-01.txt').length).toBeGreaterThan(0))
    expect(view.container.querySelectorAll('.remote-history-table thead button')).toHaveLength(0)
    expect(
      view.container.querySelector(
        '.remote-history-page .remote-pagination-row .remote-pagination-summary__full',
      )?.textContent,
    ).toMatch(/^Showing 1–50 of \d+$/)
    expect(view.container.querySelector('.remote-history-summary .remote-history-range')).toBeNull()
    const historyPageSize = screen.getByRole('combobox', { name: copy.rowsPerPage })
    expect(historyPageSize.getAttribute('aria-label')).toBe(copy.rowsPerPage)
    expect(
      view.container.querySelector(
        '.remote-history-page .remote-page-size [data-slot=field-label]',
      ),
    ).toBeNull()

    const historySearch = screen.getByRole('searchbox', { name: copy.searchFileNames })
    expect(view.container.querySelector('.remote-history-toolbar')?.contains(historySearch)).toBe(
      true,
    )
    fireEvent.change(historySearch, { target: { value: 'report-61' } })
    await waitFor(() => expect(screen.getAllByText('report-61.txt').length).toBeGreaterThan(0))
    expect(requests.some((request) => request.path.includes('fileNameQuery=report-61'))).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: copy.filterButton }))
    expect(screen.getByLabelText(copy.from)).toBeTruthy()
    expect(screen.queryByRole('searchbox', { name: copy.activityFilter })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: copy.advancedFilters }))
    expect(
      (screen.getByRole('searchbox', { name: copy.activityFilter }) as HTMLInputElement)
        .placeholder,
    ).toBe(copy.activitySearchPlaceholder)
    expect(
      (screen.getByRole('textbox', { name: copy.minSize }) as HTMLInputElement).placeholder,
    ).toBe(copy.anySizePlaceholder)
    expect(
      (screen.getByRole('textbox', { name: copy.maxSize }) as HTMLInputElement).placeholder,
    ).toBe(copy.anySizePlaceholder)
    fireEvent.click(await screen.findByRole('combobox', { name: copy.profileFilter }))
    fireEvent.click(await screen.findByRole('option', { name: 'Folder 01' }))
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path.includes('fileNameQuery=report-61') &&
            request.path.includes('profileId=profile-1'),
        ),
      ).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: copy.filterButton }))
    fireEvent.click(screen.getByRole('button', { name: copy.clearFilters }))
    await waitFor(() => expect(screen.getAllByText('report-01.txt').length).toBeGreaterThan(0))

    fireEvent.click(screen.getByRole('button', { name: copy.filterButton }))
    fireEvent.input(screen.getByLabelText(copy.to), { target: { value: '9999-12-31' } })
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    expect(await screen.findByText(copy.invalidDate)).toBeTruthy()
    expect(requests.some((request) => request.path.includes('to=9999-12-31'))).toBe(false)
    fireEvent.input(screen.getByLabelText(copy.from), { target: { value: '2026-11-20' } })
    fireEvent.input(screen.getByLabelText(copy.to), { target: { value: '2026-11-19' } })
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    expect(await screen.findByText(copy.invalidRange)).toBeTruthy()
    fireEvent.input(screen.getByLabelText(copy.from), { target: { value: '2026-11-18' } })
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path.includes('from=2026-11-18') && request.path.includes('to=2026-11-19'),
        ),
      ).toBe(true),
    )

    fireEvent.click(screen.getByRole('button', { name: copy.filterButton }))
    fireEvent.click(screen.getByRole('button', { name: copy.advancedFilters }))
    fireEvent.input(screen.getByLabelText(copy.minSize), { target: { value: '90000' } })
    fireEvent.input(screen.getByLabelText(copy.maxSize), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    expect(await screen.findByText(copy.invalidSizeRange)).toBeTruthy()
    fireEvent.input(screen.getByLabelText(copy.maxSize), { target: { value: '100000' } })
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path.includes('minBytes=90000') && request.path.includes('maxBytes=100000'),
        ),
      ).toBe(true),
    )

    fireEvent.click(screen.getByRole('button', { name: copy.filterButton }))
    fireEvent.click(screen.getByRole('button', { name: copy.clearFilters }))
    await waitFor(() => expect(screen.getAllByText('report-01.txt').length).toBeGreaterThan(0))
    fireEvent.click(screen.getByRole('button', { name: copy.sortButton }))
    fireEvent.click(screen.getByRole('combobox', { name: copy.sortBy }))
    fireEvent.click(await screen.findByRole('option', { name: copy.sortFile }))
    fireEvent.click(screen.getByRole('combobox', { name: copy.sortDirection }))
    fireEvent.click(await screen.findByRole('option', { name: copy.descending }))
    fireEvent.click(screen.getByRole('button', { name: copy.applySort }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path.includes('sortKey=fileName') &&
            request.path.includes('sortDirection=desc'),
        ),
      ).toBe(true),
    )
    fireEvent.keyDown(screen.getByRole('button', { name: copy.view }), { key: 'Enter' })
    const spacious = await screen.findByRole('menuitemradio', { name: copy.spacious })
    const comfortable = screen.getByRole('menuitemradio', { name: copy.comfortable })
    expect(spacious.closest('[role="group"]')).not.toBeNull()
    expect(spacious.closest('[role="group"]')).toBe(comfortable.closest('[role="group"]'))
    fireEvent.click(spacious)
    expect(localStorage.getItem('onesync.remote.history-density')).toBe('spacious')
    expect(view.container.querySelector('.remote-history-page--spacious')).toBeTruthy()

    const resize = screen.getByRole('separator', {
      name: copy.resizeColumn.replace('{column}', copy.file),
    })
    fireEvent.keyDown(resize, { key: 'ArrowRight' })
    expect(localStorage.getItem('onesync.remote.history-column-widths')).toContain('file')
    fireEvent.click(screen.getByRole('combobox', { name: copy.rowsPerPage }))
    fireEvent.click(await screen.findByRole('option', { name: /25/ }))
    await waitFor(() =>
      expect(requests.some((request) => request.path.includes('limit=25'))).toBe(true),
    )
    fireEvent.click(screen.getByRole('button', { name: copy.next }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) => request.path.includes('page=2') && request.path.includes('limit=25'),
        ),
      ).toBe(true),
    )

    const downloadButton = screen.getByRole('button', { name: `${copy.download}: report-26.txt` })
    fireEvent.click(downloadButton)
    await screen.findByText(copy.downloadStarted)
    expect(requests.some((request) => request.path === '/api/v1/history/history-26/download')).toBe(
      true,
    )
  }, 15_000)

  it('opens compact History details by tap and exposes only safe swipe actions', async () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const originalResizeObserver = Object.getOwnPropertyDescriptor(window, 'ResizeObserver')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((media: string) => ({
        matches: media === '(max-width: 760px)',
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      })),
    })
    const view = await renderRemote()
    try {
      await selectRoute(view.container, 'history')
      const row = view.container.querySelector('.remote-history-row--touch') as HTMLTableRowElement
      expect(row).toBeTruthy()

      fireEvent.click(row)
      const details = await screen.findByRole('dialog', { name: copy.historyDetails })
      expect(within(details).getByText('report-01.txt')).toBeTruthy()
      expect(within(details).getByText(copy.unassigned)).toBeTruthy()
      expect(
        within(details).getByRole('button', { name: copy.download }).getAttribute('data-variant'),
      ).toBe('default')
      expect(
        within(details)
          .getAllByRole('button', { name: copy.close })
          .at(-1)
          ?.getAttribute('data-variant'),
      ).toBe('outline')
      fireEvent.click(within(details).getAllByRole('button', { name: copy.close }).at(-1)!)
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: copy.historyDetails })).toBeNull(),
      )

      const touchPoint = (clientX: number, clientY: number) => ({
        identifier: 7,
        target: row,
        clientX,
        clientY,
        screenX: clientX,
        screenY: clientY,
        pageX: clientX,
        pageY: clientY,
        radiusX: 2,
        radiusY: 2,
        rotationAngle: 0,
        force: 1,
      })
      fireEvent.touchStart(row, {
        touches: [touchPoint(240, 100)],
        changedTouches: [touchPoint(240, 100)],
      })
      fireEvent.touchMove(row, {
        touches: [touchPoint(170, 102)],
        changedTouches: [touchPoint(170, 102)],
      })
      fireEvent.touchEnd(row, { touches: [], changedTouches: [touchPoint(170, 102)] })
      expect(
        view.container.querySelector('.remote-history-mobile-details__swipe-actions'),
      ).toBeTruthy()
      expect(
        view.container.querySelector(
          '.remote-history-mobile-details__swipe-actions button[aria-label*="Delete"]',
        ),
      ).toBeNull()
      fireEvent.click(
        view.container.querySelector(
          '.remote-history-mobile-details__swipe-actions button[aria-label="View event details"]',
        )!,
      )
      expect(await screen.findByRole('dialog', { name: copy.historyDetails })).toBeTruthy()
    } finally {
      view.unmount()
      if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia)
      else Reflect.deleteProperty(window, 'matchMedia')
      if (originalResizeObserver)
        Object.defineProperty(window, 'ResizeObserver', originalResizeObserver)
      else Reflect.deleteProperty(window, 'ResizeObserver')
    }
  })

  it('offers tap-sized width commands for wide History tables on touch pointers', async () => {
    const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    const originalResizeObserver = Object.getOwnPropertyDescriptor(window, 'ResizeObserver')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((media: string) => ({
        matches: media === '(any-pointer: coarse)',
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      })),
    })
    const view = await renderRemote()
    try {
      await selectRoute(view.container, 'history')
      const resizeMenuButton = await screen.findByRole('button', {
        name: copy.resizeColumnActions.replace('{column}', copy.file),
      })
      fireEvent.keyDown(resizeMenuButton, { key: 'Enter' })
      fireEvent.click(await screen.findByRole('menuitem', { name: copy.wider }))
      expect(
        JSON.parse(localStorage.getItem('onesync.remote.history-column-widths') ?? '{}').file,
      ).toBeGreaterThan(160)
    } finally {
      view.unmount()
      if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia)
      else Reflect.deleteProperty(window, 'matchMedia')
      if (originalResizeObserver)
        Object.defineProperty(window, 'ResizeObserver', originalResizeObserver)
      else Reflect.deleteProperty(window, 'ResizeObserver')
    }
  })

  it('retains a confirmed password change when session refresh fails and retries only the read', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'account')
    const form = view.container.querySelector<HTMLFormElement>('.remote-account-password-form')!
    for (const [name, value] of Object.entries({
      currentPassword: 'CurrentPassword123!',
      newPassword: 'NewPassword123!',
      confirmPassword: 'NewPassword123!',
    })) {
      fireEvent.change(form.querySelector('input[name="' + name + '"]')!, { target: { value } })
    }
    forcedFailure = { path: '/api/v1/session', method: 'GET', status: 503, error: 'request_failed' }
    fireEvent.submit(form)
    const retry = await screen.findByRole('button', { name: 'Refresh session' })
    expect(screen.getByText(copy.accountPasswordChanged)).toBeTruthy()
    expect(view.container.querySelector('input[name="currentPassword"]')).toBeNull()
    forcedFailure = null
    fireEvent.click(retry)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Refresh session' })).toBeNull(),
    )
    expect(
      requests.filter((r) => r.path === '/api/v1/account/password' && r.method === 'PUT'),
    ).toHaveLength(1)
  })

  it('explains when the host is temporarily too busy to change the password', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'account')
    const form = view.container.querySelector('.remote-account-password-form')!
    for (const [name, value] of Object.entries({
      currentPassword: 'CurrentPassword123!',
      newPassword: 'NewPassword123!',
      confirmPassword: 'NewPassword123!',
    })) {
      fireEvent.change(form.querySelector('input[name="' + name + '"]')!, { target: { value } })
    }
    forcedFailure = {
      path: '/api/v1/account/password',
      method: 'PUT',
      status: 429,
      error: 'account_password_change_busy',
    }
    fireEvent.submit(form)
    expect(
      await screen.findByText('The host is busy verifying passwords. Wait a moment and try again.'),
    ).toBeTruthy()
  })

  it('reads the current registration setting on entering Accounts', async () => {
    const view = await renderRemote()
    bootstrap.selfRegistrationEnabled = false
    await selectRoute(view.container, 'accounts')
    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: copy.selfRegistration }).getAttribute('aria-checked'),
      ).toBe('false'),
    )
  })

  it('reads back registration after the write response is lost', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'accounts')
    await waitFor(() => expect(screen.getAllByText('test-reader').length).toBeGreaterThan(0))
    const fixture = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/accounts/settings/registration') && init?.method === 'PUT') {
        await fixture(input, init)
        throw new Error('response lost')
      }
      return fixture(input, init)
    })
    fireEvent.click(screen.getByRole('switch', { name: copy.selfRegistration }))
    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: copy.selfRegistration }).getAttribute('aria-checked'),
      ).toBe('false'),
    )
  })

  it('covers account filters, registration, create/update/reset/revoke/delete, and password changes', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'accounts')
    await waitFor(() => expect(screen.getAllByText('test-reader').length).toBeGreaterThan(0))
    expect(
      view.container.querySelector(
        '.remote-accounts-page .remote-pagination-row .remote-pagination-summary__full',
      )?.textContent,
    ).toBe('Showing 1–2 of 2')
    expect(
      view.container.querySelector('.remote-accounts-page .remote-page__body .remote-list-summary'),
    ).toBeNull()
    const accountPageSize = screen.getByRole('combobox', { name: copy.rowsPerPage })
    expect(accountPageSize.getAttribute('aria-label')).toBe(copy.rowsPerPage)
    expect(
      view.container.querySelector(
        '.remote-accounts-page .remote-page-size [data-slot=field-label]',
      ),
    ).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: copy.selfRegistration }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path === '/api/v1/accounts/settings/registration' && request.method === 'PUT',
        ),
      ).toBe(true),
    )
    const accountSearch = screen.getByRole('searchbox', { name: copy.accountSearch })
    expect(view.container.querySelector('.remote-account-toolbar')?.contains(accountSearch)).toBe(
      true,
    )
    expect(
      view.container.querySelector('#remote-accounts-filter-form input[type="search"]'),
    ).toBeNull()
    fireEvent.change(accountSearch, { target: { value: 'test-reader' } })
    await waitFor(() => expect(screen.getAllByText('test-reader').length).toBeGreaterThan(0))
    expect(requests.some((request) => request.path.includes('query=test-reader'))).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: copy.filterButton }))
    fireEvent.click(await screen.findByRole('combobox', { name: copy.filterRole }))
    fireEvent.click(await screen.findByRole('option', { name: copy.standardUser }))
    fireEvent.click(screen.getByRole('button', { name: copy.applyFilters }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path.includes('query=test-reader') &&
            request.path.includes('role=standard_user'),
        ),
      ).toBe(true),
    )

    focusAndClick(screen.getByRole('button', { name: copy.createUser }))
    const createDialog = await screen.findByRole('dialog', { name: copy.createUser })
    const createForm = createDialog.querySelector('form')!
    expect(
      createDialog.querySelector<HTMLInputElement>('input[name="username"]')?.placeholder,
    ).toBe(copy.usernamePlaceholder)
    expect(
      createDialog.querySelector<HTMLInputElement>('input[name="password"]')?.placeholder,
    ).toBe(copy.temporaryPasswordPlaceholder)
    expect(
      createDialog.querySelector<HTMLInputElement>('input[name="confirmPassword"]')?.placeholder,
    ).toBe(copy.confirmPasswordPlaceholder)
    fireEvent.change(createDialog.querySelector<HTMLInputElement>('input[name="username"]')!, {
      target: { value: 'new-reader' },
    })
    fireEvent.change(createDialog.querySelector<HTMLInputElement>('input[name="password"]')!, {
      target: { value: 'CorrectPassword123!' },
    })
    fireEvent.change(
      createDialog.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!,
      { target: { value: 'WrongPassword123!' } },
    )
    fireEvent.submit(createForm)
    expect(await within(createDialog).findByText(copy.accountInvalid)).toBeTruthy()
    expect(
      requests.some((request) => request.path === '/api/v1/accounts' && request.method === 'POST'),
    ).toBe(false)
    fireEvent.change(
      createDialog.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!,
      { target: { value: 'CorrectPassword123!' } },
    )
    fireEvent.submit(createForm)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(createDialog.isConnected).toBe(false))
    expect(accounts.some((account) => account.username === 'new-reader')).toBe(true)

    const accountSearchAfterCreate = await screen.findByRole('searchbox', {
      name: copy.accountSearch,
    })
    fireEvent.change(accountSearchAfterCreate, { target: { value: '' } })
    const newReaderRow = await waitFor(() => {
      const row = [...view.container.querySelectorAll('.remote-account-table tbody tr')].find(
        (candidate) => candidate.textContent?.includes('new-reader'),
      )
      expect(row).toBeTruthy()
      return row
    })
    const manageButton = newReaderRow?.querySelector('button')
    expect(manageButton).toBeTruthy()
    if (!manageButton) throw new Error('The new account row did not expose its Manage action.')
    focusAndClick(manageButton)
    const manageDialog = await screen.findByRole('dialog', { name: 'new-reader' })
    expect(
      manageDialog.querySelector<HTMLInputElement>('input[name="password"]')?.placeholder,
    ).toBe(copy.temporaryPasswordPlaceholder)
    expect(
      manageDialog.querySelector<HTMLInputElement>('input[name="confirmPassword"]')?.placeholder,
    ).toBe(copy.confirmPasswordPlaceholder)
    fireEvent.click(manageDialog.querySelector<HTMLButtonElement>('[data-slot=select-trigger]')!)
    fireEvent.click(await screen.findByRole('option', { name: copy.administrator }))
    fireEvent.click(within(manageDialog).getByRole('switch', { name: copy.accountStatus }))
    fireEvent.click(within(manageDialog).getByRole('button', { name: copy.saveChanges }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) => request.method === 'PATCH' && request.path === '/api/v1/accounts/account-3',
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'new-reader' })).toBeNull())
    await waitFor(() => expect(manageDialog.isConnected).toBe(false))

    const findAccountManageButton = (username: string) =>
      [...view.container.querySelectorAll('.remote-account-table tbody tr')]
        .find((row) => row.textContent?.includes(username))
        ?.querySelector('button')
    const readerManage = findAccountManageButton('test-reader')
    expect(readerManage).toBeTruthy()
    focusAndClick(readerManage!)
    const readerDialog = await screen.findByRole('dialog', { name: 'test-reader' })
    await waitFor(() => expect(readerDialog.getAttribute('aria-hidden')).not.toBe('true'))
    expect(
      readerDialog.querySelector<HTMLInputElement>('input[name="password"]')?.placeholder,
    ).toBe(copy.temporaryPasswordPlaceholder)
    expect(
      readerDialog.querySelector<HTMLInputElement>('input[name="confirmPassword"]')?.placeholder,
    ).toBe(copy.confirmPasswordPlaceholder)
    fireEvent.change(readerDialog.querySelector<HTMLInputElement>('input[name="password"]')!, {
      target: { value: 'AnotherPassword123!' },
    })
    fireEvent.change(
      readerDialog.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!,
      { target: { value: 'AnotherPassword123!' } },
    )
    fireEvent.click(await within(readerDialog).findByRole('button', { name: copy.resetPassword }))
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path === '/api/v1/accounts/reader-1/password' && request.method === 'POST',
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'test-reader' })).toBeNull())
    await waitFor(() => expect(readerDialog.isConnected).toBe(false))

    focusAndClick(findAccountManageButton('test-reader')!)
    const revokeDialog = await screen.findByRole('dialog', { name: 'test-reader' })
    await waitFor(() => expect(revokeDialog.getAttribute('aria-hidden')).not.toBe('true'))
    const revokeSessionsButton = await within(revokeDialog).findByRole('button', {
      name: copy.revokeSessions,
    })
    await waitFor(() => expect((revokeSessionsButton as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(revokeSessionsButton)
    await waitFor(() =>
      expect(
        requests.some((request) => request.path === '/api/v1/accounts/reader-1/sessions/revoke'),
      ).toBe(true),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'test-reader' })).toBeNull())

    focusAndClick(findAccountManageButton('test-reader')!)
    const deleteManageDialog = await screen.findByRole('dialog', { name: 'test-reader' })
    const deleteAction = within(deleteManageDialog).getByRole('button', {
      name: copy.deleteAccount,
    })
    await waitFor(() => expect((deleteAction as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(deleteAction)
    const deleteDialog = await screen.findByRole('alertdialog', { name: copy.deleteAccount })
    expect(
      document.getElementById(deleteDialog.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(copy.confirmDelete)
    const confirm = within(deleteDialog).getByRole('button', { name: copy.confirmed })
    expect(confirm.getAttribute('data-variant')).toBe('destructive')
    expect(
      requests.some((request) => request.method === 'DELETE' && request.path.endsWith('/reader-1')),
    ).toBe(false)
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(
        requests.some(
          (request) => request.path === '/api/v1/accounts/reader-1' && request.method === 'DELETE',
        ),
      ).toBe(true),
    )

    await selectRoute(view.container, 'account')
    await screen.findByRole('heading', { name: copy.myAccount })
    const passwordForm = view.container.querySelector('.remote-account-password-form')!
    expect(
      passwordForm.querySelector<HTMLInputElement>('input[name="currentPassword"]')?.placeholder,
    ).toBe(copy.currentPasswordPlaceholder)
    expect(
      passwordForm.querySelector<HTMLInputElement>('input[name="newPassword"]')?.placeholder,
    ).toBe(copy.newPasswordPlaceholder)
    expect(
      passwordForm.querySelector<HTMLInputElement>('input[name="confirmPassword"]')?.placeholder,
    ).toBe(copy.confirmPasswordPlaceholder)
    expect(screen.queryByText(copy.passwordHelp)).toBeNull()
    expect(passwordForm.querySelectorAll('[data-slot=field-error]')).toHaveLength(0)
    fireEvent.change(
      passwordForm.querySelector<HTMLInputElement>('input[name="currentPassword"]')!,
      { target: { value: 'wrong' } },
    )
    const newPasswordInput = passwordForm.querySelector<HTMLInputElement>(
      'input[name="newPassword"]',
    )!
    fireEvent.change(newPasswordInput, { target: { value: 'Short' } })
    fireEvent.blur(newPasswordInput)
    expect(await screen.findByText(copy.passwordHelp)).toBeTruthy()
    expect(newPasswordInput.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(
      passwordForm.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!,
      { target: { value: 'Short' } },
    )
    fireEvent.submit(passwordForm)
    expect(await screen.findByText(copy.accountInvalid)).toBeTruthy()
    expect(requests.some((request) => request.path === '/api/v1/account/password')).toBe(false)

    rejectCurrentPassword = true
    fireEvent.change(newPasswordInput, { target: { value: 'ValidPassword123!' } })
    expect(screen.queryByText(copy.passwordHelp)).toBeNull()
    fireEvent.change(
      passwordForm.querySelector<HTMLInputElement>('input[name="confirmPassword"]')!,
      { target: { value: 'ValidPassword123!' } },
    )
    fireEvent.submit(passwordForm)
    expect(await screen.findByText(copy.currentPasswordInvalid)).toBeTruthy()
    rejectCurrentPassword = false
    fireEvent.submit(passwordForm)
    expect(await screen.findByText(copy.accountPasswordChanged)).toBeTruthy()
    expect(
      requests.filter(
        (request) => request.path === '/api/v1/account/password' && request.method === 'PUT',
      ),
    ).toHaveLength(2)
  })

  it.each([
    [401, 'authentication_required'],
    [403, 'password_change_required'],
  ] as const)(
    'removes History details and releases focus on download status %i',
    async (status, error) => {
      const matchMedia = vi.mocked(window.matchMedia).getMockImplementation()!
      vi.mocked(window.matchMedia).mockImplementation((media) => ({
        ...matchMedia(media),
        matches: media === '(max-width: 760px)',
      }))
      const view = await renderRemote()
      await selectRoute(view.container, 'history')
      fireEvent.click(view.container.querySelector('.remote-history-row--touch')!)
      const details = await screen.findByRole('dialog', { name: copy.historyDetails })
      forcedFailure = {
        path: '/api/v1/history/history-1/download',
        method: 'GET',
        status,
        error,
      }
      await act(async () =>
        fireEvent.click(within(details).getByRole('button', { name: copy.download })),
      )
      expect(details.isConnected).toBe(false)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(view.container.querySelector('.remote-history-page')).toBeNull()
      if (status === 401) {
        const username = await screen.findByRole('textbox', { name: copy.username })
        username.focus()
        expect(document.activeElement).toBe(username)
      } else {
        expect(await screen.findByRole('heading', { name: copy.forcePasswordChange })).toBeTruthy()
        expect(view.container.querySelector('[data-route="history"]')).toBeNull()
      }
    },
  )

  it('announces a pending download by name and allows cancellation without saving', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'history')
    const trigger = screen.getAllByRole('button', { name: `${copy.download}: report-01.txt` })[0]
    let signal: AbortSignal | null | undefined
    let finish!: (response: Response) => void
    fetchMock.mockImplementationOnce((_url, options) => {
      signal = options?.signal
      return new Promise<Response>((resolve) => {
        finish = resolve
      })
    })
    fireEvent.click(trigger)
    expect((trigger as HTMLButtonElement).disabled).toBe(true)
    expect(await screen.findByText('Downloading: report-01.txt')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }))
    expect(signal?.aborted).toBe(true)
    expect((trigger as HTMLButtonElement).disabled).toBe(false)
    await act(async () => finish(new Response(new Blob(['fixture']))))
    expect(URL.createObjectURL).not.toHaveBeenCalled()
    expect(screen.queryByText(copy.downloadFailed)).toBeNull()
  })

  it('shows the published calendar date in About, regardless of browser time zone', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'about')
    expect(await screen.findByText(/November 17, 2026/)).toBeTruthy()
  })

  it('does not announce the entire periodically refreshed page', async () => {
    const view = await renderRemote()
    expect(view.container.querySelector('#remote-content')?.getAttribute('aria-live')).toBeNull()
  })

  it('starts a restricted session on the password form without reading protected data', async () => {
    identity = { role: 'administrator', username: 'audit-admin', mustChangePassword: true }
    const view = render(<RemoteApp cspNonce="test-nonce" />)
    await waitFor(() => expect(view.container.querySelector('.remote-shell')).toBeTruthy())
    expect(requests.map(({ path }) => path)).toEqual(['/api/bootstrap', '/api/v1/session'])
    expect(screen.getByRole('heading', { name: copy.forcePasswordChange })).toBeTruthy()
    expect(view.container.querySelector('[data-route="accounts"]')).toBeNull()
  })

  it.each([200, 401])(
    'discards a stale %i download and cached History after another account signs in',
    async (status) => {
      const view = await renderRemote()
      await selectRoute(view.container, 'history')
      const download = screen.getAllByRole('button', { name: `${copy.download}: report-01.txt` })[0]
      let receive!: (response: Response) => void
      fetchMock.mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            receive = resolve
          }),
      )
      fireEvent.click(download)
      fireEvent.click(screen.getByRole('button', { name: copy.signOut }))
      const username = await screen.findByRole('textbox', { name: copy.username })
      historyItems = []
      forcedFailure = {
        path: '/api/v1/history',
        method: 'GET',
        status: 503,
        error: 'request_failed',
      }
      fireEvent.change(username, { target: { value: 'other-admin' } })
      fireEvent.change(view.container.querySelector('input[name="password"]')!, {
        target: { value: 'correct-password' },
      })
      fireEvent.click(screen.getByRole('button', { name: copy.signIn }))
      await screen.findByRole('heading', { name: copy.overview })
      await act(async () =>
        receive(
          status === 200
            ? new Response(new Blob(['previous session']))
            : jsonResponse({ error: 'authentication_required' }, 401),
        ),
      )
      expect(URL.createObjectURL).not.toHaveBeenCalled()
      expect(screen.queryByRole('tab', { name: copy.accountSignInShort })).toBeNull()
      expect(view.container.textContent).not.toContain('report-01.txt')
    },
  )

  it('keeps the Accounts search focused and applies only the latest query', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'accounts')
    const search = screen.getByRole('searchbox', { name: copy.accountSearch })
    search.focus()
    let receive!: (response: Response) => void
    let signal: AbortSignal | null | undefined
    fetchMock.mockImplementationOnce((_, init) => {
      signal = init?.signal
      return new Promise<Response>((resolve) => {
        receive = resolve
      })
    })
    fireEvent.change(search, { target: { value: 't' } })
    expect(document.activeElement === search).toBe(true)
    fireEvent.change(search, { target: { value: 'test' } })
    expect(signal?.aborted).toBe(true)
    await waitFor(() =>
      expect(view.container.querySelector('.remote-account-data')?.textContent).toContain(
        'test-reader',
      ),
    )
    expect(view.container.querySelector('.remote-account-data')?.textContent).not.toContain(
      'audit-admin',
    )
    await act(async () => receive(jsonResponse({ error: 'authentication_required' }, 401)))
    expect(document.activeElement === search).toBe(true)
    expect(view.container.querySelector('.remote-account-data')?.textContent).toContain(
      'test-reader',
    )
    expect(requests.some(({ path }) => path.includes('query=test'))).toBe(true)
  })

  it('reports download failures and returns to sign-in when the session expires', async () => {
    const view = await renderRemote()
    await selectRoute(view.container, 'history')
    await waitFor(() => expect(screen.getAllByText('report-01.txt').length).toBeGreaterThan(0))

    downloadStatus = 500
    fireEvent.click(screen.getAllByRole('button', { name: `${copy.download}: report-01.txt` })[0])
    expect(await screen.findByText(copy.downloadFailed)).toBeTruthy()

    downloadStatus = 401
    fireEvent.click(screen.getAllByRole('button', { name: `${copy.download}: report-01.txt` })[0])
    expect(await screen.findByRole('tab', { name: copy.accountSignInShort })).toBeTruthy()
    expect(await screen.findByText(copy.authError)).toBeTruthy()
  })
})
