import { describe, expect, it } from 'vitest'
import audit from '../../scripts/security-audit.cjs'

describe('dependency security gate', () => {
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
})
