const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const {
  fixtureId,
  withFixtureWatcher,
  notificationSmoke,
} = require('./test-package-notification-smoke.cjs')

const fixture = { name: 'Hosted update fixture', source: 'source', destination: 'dest' }
const record = { ...fixture, id: 'created-by-test' }

test('standalone invocation refuses arbitrary endpoints without a browser dependency', () => {
  const result = spawnSync(
    process.execPath,
    [require.resolve('./test-package-notification-smoke.cjs'), 'unused'],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /hosted Setup fixture/)
})

test('requires the unique fixture name and both freshly created paths', () => {
  assert.equal(fixtureId([record], fixture), record.id)
  for (const records of [
    [],
    [record, record],
    [{ ...record, source: 'other' }],
    [{ ...record, destination: 'other' }],
    [{ ...record, name: 'other' }],
    [{ ...record, id: '' }],
  ]) {
    assert.throws(() => fixtureId(records, fixture))
  }
})

test('cleanup stops only the owned profile on success or interrupted start', async () => {
  for (const fail of [false, true]) {
    const calls = []
    const run = withFixtureWatcher(
      record.id,
      async () => {
        calls.push('start')
        if (fail) throw new Error('start interrupted')
      },
      async () => {
        calls.push('work')
      },
      async (id) => {
        calls.push(['stop', id])
      },
    )
    if (fail) await assert.rejects(run, /interrupted/)
    else await run
    assert.deepEqual(
      calls,
      fail ? ['start', ['stop', record.id]] : ['start', 'work', ['stop', record.id]],
    )
  }
})

// Exercise the probe against a synthetic page and directory; no WebView,
// notification service, host settings or existing OneSync profile is used.
for (const failAfterCopy of [false, true]) {
  test(
    'notification probe restores page and setting; simulated copy failure = ' + failAfterCopy,
    async (t) => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onesync-notification-test-'))
      t.after(() => fs.rm(dir, { recursive: true, force: true }))
      let enabled = false
      class NativeNotification {}
      const window = { Notification: NativeNotification }
      const bridge = {
        invoke: async (name, args) => {
          if (name === 'get_settings') return { notificationsEnabled: enabled }
          assert.equal(name, 'query_history')
          assert.equal(args.filters.syncId, record.id)
          const files = await fs.readdir(dir)
          assert.equal(files.length, 1)
          assert.equal(
            await fs.readFile(path.join(dir, files[0]), 'utf8'),
            'OneSync notification fixture',
          )
          if (failAfterCopy) throw new Error('injected copy error')
          new window.Notification('Unrelated update', { body: 'Fixture is started' })
          new window.Notification('Copy', { body: 'Copied ' + files[0] })
          return { items: [{ filePath: files[0], messageKey: 'copiedFile' }] }
        },
      }
      window.__TAURI_INTERNALS__ = bridge
      const context = vm.createContext({ window, __TAURI_INTERNALS__: bridge })
      const evaluate = (fn, arg) => {
        context.arg = arg
        return vm.runInContext('(' + fn.toString() + ')(arg)', context)
      }
      const page = {
        evaluate,
        waitForFunction: async (fn) => assert.ok(await evaluate(fn)),
        on() {},
        off() {},
        getByRole: (role) =>
          role === 'navigation'
            ? { getByRole: () => ({ click() {} }) }
            : {
                click() {
                  enabled = !enabled
                },
              },
      }
      const probe = notificationSmoke(page, record.id, dir)
      if (failAfterCopy) await assert.rejects(probe, /injected copy error/)
      else assert.equal((await probe).notificationConstructorCalls, 1)
      assert.equal(enabled, false)
      assert.equal(window.Notification, NativeNotification)
      assert.equal('__onesyncNotificationProbe' in window, false)
    },
  )
}
