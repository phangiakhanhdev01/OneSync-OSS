// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import audit from '../../scripts/security-audit.cjs'

const name = 'software_update::tests::verifies_the_release_setup_artifact'
const finding = (id, severity, scope = 'runtime') => ({
  id,
  package: 'test:dep',
  version: '1',
  severity,
  scope,
})

describe('release-only dependency policy', () => {
  it('blocks existing and new runtime advisories without a PR baseline', () => {
    const serious = [
      finding('known', 'high'),
      finding('new', 'critical'),
      finding('unrated', 'unrated'),
    ]
    const other = [
      finding('mild', 'moderate'),
      finding('dev', 'critical', 'development'),
      finding('non-win', 'critical', 'development-or-other-target'),
    ]
    expect(audit.releaseBlockingFindings([...serious, ...other])).toEqual(serious)
    expect(audit.releaseBlockingFindings(other)).toEqual([])
  })

  it('fails closed on malformed npm, Cargo and Windows dependency graph inputs', () => {
    expect(() => audit.npmFindings({ error: {} }, {}, '.', 'runtime')).toThrow()
    expect(() => audit.rustFindings({}, {}, 'dep v1')).toThrow()
    expect(() => audit.rustFindings({ vulnerabilities: { list: [] } }, { runs: [] }, '')).toThrow()
  })
})

describe('signed Setup verifier', () => {
  async function check(lines, status = 0) {
    const { default: checker } = await import('../../scripts/verify-release-setup-test.cjs')
    return checker.requireSinglePass({ status, stdout: lines.join('\n'), stderr: '' })
  }

  const line = `test ${name} ... ok`
  const summary =
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 20 filtered out; finished in 0.02s'
  it('accepts the expected test and an exact one-pass summary', async () => {
    await expect(check([line, summary])).resolves.toBeUndefined()
  })
  it('rejects zero matches, ignored, other test, duplicate and nonzero exit', async () => {
    for (const output of [
      [],
      ['test result: ok. 0 passed; 0 failed; 0 ignored'],
      [line.replace(' ... ok', ' ... ignored'), summary],
      ['test unrelated ... ok', summary],
      [line, line, summary],
      [line, summary.replace('1 passed', '2 passed')],
    ]) {
      await expect(check(output)).rejects.toThrow()
    }
    await expect(check([line, summary], 1)).rejects.toThrow()
  })
})

it('makes the release audit a prerequisite for signing, without enabling signing on manual runs', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/release.yml', import.meta.url),
    'utf8',
  )
  const auditJob = workflow.split('\n  release-audit:')[1]?.split('\n  windows-artifacts:')[0] || ''
  expect(auditJob).toContain('node scripts/security-audit.cjs --release')
  expect(auditJob).not.toMatch(/secrets\.|contents: write|environment:/)
  const packaging = workflow.split('\n  windows-artifacts:')[1].split('\n  release-draft:')[0]
  expect(packaging).toContain('needs: [checks, release-audit]')
  expect(packaging).toContain("needs.release-audit.result == 'success'")
  expect(packaging).toContain(
    "github.event_name == 'workflow_dispatch' && github.ref_type == 'branch'",
  )
  expect(packaging).toContain('node scripts/verify-release-setup-test.cjs')
})
