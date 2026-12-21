// @vitest-environment node
import { describe, expect, it } from 'vitest'
import audit from '../../scripts/security-audit.cjs'

describe('dependency security gate', () => {
  it('rejects incomplete npm reports and counts propagated advisories only once', () => {
    const lock = { packages: { 'node_modules/dep': { version: '1.0.0' } } }
    function scan(total, vulnerabilities) {
      const report = { metadata: { vulnerabilities: { total } }, vulnerabilities }
      return audit.npmFindings(report, lock, '.', 'runtime')
    }
    const parent = { name: 'parent', via: ['dep'] }
    const dep = {
      name: 'dep',
      nodes: ['node_modules/dep'],
      via: [{ source: 42, severity: 'high' }],
    }
    expect(scan(0, {})).toEqual([])
    expect(() => scan(1, {})).toThrow(/npm/)
    expect(() => scan(1, { parent })).toThrow(/npm/)
    expect(() => scan(1, { parent: { ...parent, via: ['parent'] } })).toThrow(/npm/)
    expect(() => scan(1, { dep: { ...dep, via: [] } })).toThrow(/npm/)
    expect(() => scan(1, { dep: { ...dep, via: undefined } })).toThrow(/npm/)
    expect(scan(2, { parent, dep })).toEqual([
      { id: '42', severity: 'high', package: '.:dep', version: '1.0.0', scope: 'runtime' },
    ])
  })

  it('rejects missing versions before assigning dependency scopes', () => {
    const dep = {
      name: 'dep',
      nodes: ['node_modules/dep', 'node_modules/parent/node_modules/dep'],
      via: [{ source: 42, severity: 'high' }],
    }
    const report = { metadata: { vulnerabilities: { total: 1 } }, vulnerabilities: { dep } }
    const lock = { packages: { 'node_modules/dep': { version: '1.0.0' } } }
    expect(() => audit.npmFindings(report, lock, '.', 'runtime')).toThrow(/npm/)

    const list = [{ advisory: { id: 'RUSTSEC-A' }, package: { name: 'crate' } }]
    expect(() =>
      audit.rustFindings({ vulnerabilities: { list } }, { runs: [] }, 'crate v1.0.0'),
    ).toThrow(/cargo audit/)
  })

  it('rejects an empty Cargo list when the report claims vulnerabilities', () => {
    function scan(count, found) {
      const report = { vulnerabilities: { count, found, list: [] } }
      return audit.rustFindings(report, { runs: [] }, 'crate v1.0.0')
    }
    expect(scan(0, false)).toEqual([])
    expect(() => scan(1, true)).toThrow(/cargo audit/)
    expect(() => scan(0, true)).toThrow(/cargo audit/)
  })

  it('blocks new high and critical findings but not an existing finding or dev tooling', () => {
    const low = { id: 'low', package: 'a', version: '1', severity: 'low', scope: 'runtime' }
    const high = { ...low, id: 'high', severity: 'high' }
    const dev = { ...high, id: 'dev', scope: 'development' }
    const critical = { ...high, id: 'critical', severity: 'critical' }
    expect(audit.newBlockingFindings([low, high, dev, critical], [high])).toEqual([critical])
    expect(audit.newBlockingFindings([{ ...high, version: '2' }], [high])).toHaveLength(1)
  })

  it('uses reported RustSec severity and the Windows runtime dependency graph', () => {
    const sarif = {
      runs: [
        {
          tool: {
            driver: { rules: [{ id: 'RUSTSEC-A', properties: { 'security-severity': '8.1' } }] },
          },
        },
      ],
    }
    const rust = {
      vulnerabilities: {
        list: [{ advisory: { id: 'RUSTSEC-A' }, package: { name: 'crate', version: '1.0.0' } }],
      },
    }
    const findings = audit.rustFindings(rust, sarif, 'crate v1.0.0\nother v1.0.0')
    expect(findings).toEqual([
      {
        id: 'RUSTSEC-A',
        package: 'cargo:crate',
        version: '1.0.0',
        severity: 'high',
        scope: 'runtime',
      },
    ])
    expect(audit.rustFindings(rust, sarif, 'other v1.0.0')[0].scope).toBe(
      'development-or-other-target',
    )
  })

  it('treats invalid RustSec scores as unrated while preserving a real zero score', () => {
    const rust = {
      vulnerabilities: {
        list: [{ advisory: { id: 'RUSTSEC-A' }, package: { name: 'crate', version: '1.0.0' } }],
      },
    }
    function blocking(score) {
      const rule = { id: 'RUSTSEC-A', properties: { 'security-severity': score } }
      const sarif = { runs: [{ tool: { driver: { rules: [rule] } } }] }
      const findings = audit.rustFindings(rust, sarif, 'crate v1.0.0')
      return audit.releaseBlockingFindings(findings)
    }
    for (const score of ['', ' ', false, [], -1, '11', 'unknown']) {
      expect(blocking(score)).toMatchObject([{ severity: 'unrated' }])
    }
    expect(blocking(0)).toEqual([])
    expect(blocking('0.0')).toEqual([])
  })
})
