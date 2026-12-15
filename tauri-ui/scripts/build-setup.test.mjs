// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { stageSetupArtifact } = require('./build-setup.cjs')
const { stagePortableArtifact } = require('./build-portable.cjs')
const releaseScript = fileURLToPath(
  new URL('../../scripts/prepare-release-assets.ps1', import.meta.url),
)
const directories = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'onesync-signed-setup-'))
  directories.push(root)
  const bundleDirectory = path.join(root, 'bundle')
  mkdirSync(bundleDirectory)
  writeFileSync(path.join(bundleDirectory, 'OneSync_1.0.6_x64-setup.exe'), 'fixture setup bytes')
  return {
    bundleDirectory,
    outputDirectory: path.join(root, 'output'),
    version: '1.0.6',
    buildId: 'fixture',
  }
}

describe('updater Setup staging', () => {
  it('refuses to stage a signed release without the corresponding signature', () => {
    const input = fixture()
    expect(() => stageSetupArtifact({ ...input, signed: true })).toThrow(/signature/i)
    expect(existsSync(input.outputDirectory)).toBe(false)
  })

  it('preserves the exact paired signature and lists it in the hash manifest', () => {
    const input = fixture()
    writeFileSync(
      path.join(input.bundleDirectory, 'OneSync_1.0.6_x64-setup.exe.sig'),
      'signature fixture',
    )
    const staged = stageSetupArtifact({ ...input, signed: true })
    expect(readFileSync(staged.artifactPath + '.sig', 'utf8')).toBe('signature fixture')
    const manifest = JSON.parse(readFileSync(staged.manifestPath, 'utf8'))
    expect(manifest.artifacts.map(({ name }) => name)).toEqual([
      'OneSync-1.0.6-win-x64-setup.exe',
      'OneSync-1.0.6-win-x64-setup.exe.sig',
    ])
    expect(manifest.artifacts[1].sha256).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe.runIf(process.platform === 'win32')('GitHub draft updater feed', () => {
  function staged(version) {
    const input = { ...fixture(), version }
    const root = path.dirname(input.bundleDirectory)
    const exe = path.join(input.bundleDirectory, 'OneSync_1.0.6_x64-setup.exe')
    writeFileSync(exe + '.sig', 'fixture-signature')
    const setup = stageSetupArtifact({ ...input, signed: true })
    const license = path.join(root, 'LICENSE')
    const notices = path.join(root, 'THIRD-PARTY-NOTICES.md')
    writeFileSync(license, 'license fixture')
    writeFileSync(notices, 'third-party notices fixture')
    stagePortableArtifact({
      sourceExecutable: exe,
      licenseFile: license,
      thirdPartyNoticesFile: notices,
      outputDirectory: input.outputDirectory,
      version,
      buildId: 'portable',
    })
    return { source: input.outputDirectory, output: path.join(root, 'draft'), setup }
  }

  function assemble({ source, output }, version) {
    const run = spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        releaseScript,
        '-Source',
        source,
        '-Output',
        output,
        '-Version',
        version,
      ],
      { encoding: 'utf8' },
    )
    if (run.error) throw run.error
    return run
  }

  it('ships only the exact signed x64 Setup in the stable feed', () => {
    const input = staged('1.0.6')
    const run = assemble(input, '1.0.6')
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(readFileSync(path.join(input.output, 'latest.json'), 'utf8'))).toEqual({
      version: '1.0.6',
      platforms: {
        'windows-x86_64': {
          url: 'https://github.com/phangiakhanhdev01/OneSync-OSS/releases/download/v1.0.6/OneSync-1.0.6-win-x64-setup.exe',
          signature: 'fixture-signature',
        },
      },
    })
    const sha = readFileSync(path.join(input.output, 'SHA256SUMS.txt'), 'utf8')
    expect(sha).toContain('latest.json')
    expect(sha).toContain('OneSync-1.0.6-win-x64-setup.exe.sig')
  })

  it('does not emit a stable feed for a prerelease', () => {
    const input = staged('1.0.6-beta.2')
    const run = assemble(input, '1.0.6-beta.2')
    expect(run.status, run.stderr).toBe(0)
    expect(existsSync(path.join(input.output, 'latest.json'))).toBe(false)
  })

  it('refuses to build a draft if the staged signature changes', () => {
    const input = staged('1.0.6')
    writeFileSync(input.setup.artifactPath + '.sig', 'fixture-signaturE')
    expect(assemble(input, '1.0.6').stderr).toMatch(/SHA-256 mismatch/)
    expect(existsSync(input.output)).toBe(false)
  })
})
