const { test } = require('node:test')
const assert = require('node:assert/strict')
const { setupTarget, hostedRunner } = require('./test-hosted-setup-upgrade.cjs')

test('runner guard rejects a local session or an unsupported runner', () => {
  for (const env of [
    {},
    { GITHUB_ACTIONS: 'true' },
    { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' },
  ]) {
    assert.equal(hostedRunner(env, 'win32'), false)
  }
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }
  assert.equal(hostedRunner(env, 'linux'), false)
  assert.equal(hostedRunner(env, 'win32'), true)
})

test('target validation refuses same or older builds, prereleases and non-version input', () => {
  for (const bad of ['', '1.0.5', '1.0.6', '1.0.7', '1.0.7-beta.1', '1.0.07', '1.0.7/../x']) {
    assert.throws(() => setupTarget('public', bad))
  }
  assert.equal(setupTarget('draft', '1.0.8'), '1.0.8')
  assert.equal(setupTarget('public', '1.1.0'), '1.1.0')
  assert.equal(setupTarget('baseline', ''), '1.0.7')
  assert.throws(() => setupTarget('baseline', '1.0.7'))
  assert.throws(() => setupTarget('unknown', '1.0.7'))
})

const { uninstallChoice } = require('./test-hosted-setup-upgrade.cjs')
test('only supported hosted run modes can request an uninstall', () => {
  assert.equal(uninstallChoice('baseline', 'keep'), 'keep')
  assert.equal(uninstallChoice('draft', 'delete'), 'delete')
  assert.equal(uninstallChoice('public', 'none'), 'none')
  assert.throws(() => uninstallChoice('public', 'delete'))
  assert.throws(() => uninstallChoice('draft', 'anything'))
})
