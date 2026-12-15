// @vitest-environment node

import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { sourceExecutablePath, stagePortableArtifact } = require('./build-portable.cjs')
const { stageSetupArtifact } = require('./build-setup.cjs')
const { cleanCargoTargetProfile, prepareCargoTargetDirectory } = require('./cargo-target-cache.cjs')
const temporaryDirectories = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('Portable artifact staging', () => {
  it('uses the configured OneSync main binary name', () => {
    expect(sourceExecutablePath('C:/stage', 'OneSync')).toBe(
      path.join('C:/stage', 'release', 'OneSync.exe'),
    )
  })

  it('rejects unsafe binary names before resolving a staged executable', () => {
    expect(() => sourceExecutablePath('C:/stage', '../app')).toThrow(
      'Tauri main binary name is invalid.',
    )
  })

  it('copies the executable, adds the Portable marker, and records checksums', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'onesync-tauri-portable-'))
    temporaryDirectories.push(root)
    const sourceDirectory = path.join(root, 'source')
    const outputDirectory = path.join(root, 'output')
    mkdirSync(sourceDirectory)
    const sourceExecutable = path.join(sourceDirectory, 'app.exe')
    const licenseFile = path.join(sourceDirectory, 'LICENSE')
    const thirdPartyNoticesFile = path.join(sourceDirectory, 'THIRD-PARTY-NOTICES.md')
    writeFileSync(sourceExecutable, Buffer.from('synthetic executable fixture'))
    writeFileSync(licenseFile, 'MIT License\nCopyright (c) 2026 One Inc\n')
    writeFileSync(thirdPartyNoticesFile, '# Third-party notices\n')

    const artifact = stagePortableArtifact({
      sourceExecutable,
      licenseFile,
      thirdPartyNoticesFile,
      outputDirectory,
      version: '0.1.0',
      buildId: 'fixture-build',
    })
    const manifest = JSON.parse(readFileSync(artifact.manifestPath, 'utf8'))

    expect(path.basename(artifact.executablePath)).toBe('OneSync-0.1.0-win-x64-portable.exe')
    expect(readFileSync(artifact.executablePath)).toEqual(readFileSync(sourceExecutable))
    expect(readFileSync(artifact.markerPath, 'utf8')).toBe('portable\n')
    expect(readFileSync(path.join(artifact.buildDirectory, 'LICENSE'), 'utf8')).toBe(
      readFileSync(licenseFile, 'utf8'),
    )
    expect(readFileSync(path.join(artifact.buildDirectory, 'THIRD-PARTY-NOTICES.md'), 'utf8')).toBe(
      readFileSync(thirdPartyNoticesFile, 'utf8'),
    )
    expect(manifest.artifacts).toHaveLength(4)
    expect(manifest.artifacts.map((item) => item.name)).toEqual([
      'OneSync-0.1.0-win-x64-portable.exe',
      'OneSyncPortable.flag',
      'LICENSE',
      'THIRD-PARTY-NOTICES.md',
    ])
    expect(manifest.artifacts.every((item) => /^[a-f0-9]{64}$/.test(item.sha256))).toBe(true)
  })

  it('stages an NSIS setup when the release output directory is missing', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'onesync-tauri-setup-'))
    temporaryDirectories.push(root)
    const bundleDirectory = path.join(root, 'nsis')
    const outputDirectory = path.join(root, 'dist', 'releases')
    mkdirSync(bundleDirectory)
    writeFileSync(
      path.join(bundleDirectory, 'OneSync_0.1.0_x64-setup.exe'),
      'synthetic setup fixture',
    )

    const artifact = stageSetupArtifact({
      bundleDirectory,
      outputDirectory,
      version: '0.1.0',
      buildId: 'fixture-setup',
    })
    const manifest = JSON.parse(readFileSync(artifact.manifestPath, 'utf8'))

    expect(path.basename(artifact.artifactPath)).toBe('OneSync-0.1.0-win-x64-setup.exe')
    expect(manifest.artifacts).toHaveLength(1)
    expect(existsSync(path.join(artifact.buildDirectory, 'OneSyncPortable.flag'))).toBe(false)
  })
})

describe('NSIS application branding', () => {
  it('uses the OneSync ICO for the installer and uninstaller instead of the NSIS default', () => {
    const config = JSON.parse(
      readFileSync(path.join(process.cwd(), 'src-tauri', 'tauri.conf.json'), 'utf8'),
    )
    const iconPath = path.join(process.cwd(), 'src-tauri', 'icons', 'icon.ico')

    expect(config.bundle.windows.nsis.installerIcon).toBe('icons/icon.ico')
    expect(config.bundle.windows.nsis.uninstallerIcon).toBe('icons/icon.ico')
    expect(existsSync(iconPath)).toBe(true)
  })
})

describe('license distribution', () => {
  it('configures Tauri to show and bundle both license notice files', () => {
    const config = JSON.parse(
      readFileSync(path.join(process.cwd(), 'src-tauri', 'tauri.conf.json'), 'utf8'),
    )

    expect(config.bundle.license).toBe('MIT')
    expect(config.bundle.licenseFile).toBe('../../LICENSE')
    expect(config.bundle.resources).toContain('../../LICENSE')
    expect(config.bundle.resources).toContain('../../THIRD-PARTY-NOTICES.md')
  })

  it('keeps locked production dependency license texts in the generated notices file', () => {
    const noticesPath = path.resolve(process.cwd(), '..', 'THIRD-PARTY-NOTICES.md')
    expect(existsSync(noticesPath)).toBe(true)
    if (!existsSync(noticesPath)) return

    const notices = readFileSync(noticesPath, 'utf8')
    const npmLock = JSON.parse(readFileSync(path.join(process.cwd(), 'package-lock.json'), 'utf8'))
    const cargoLock = readFileSync(path.join(process.cwd(), 'src-tauri', 'Cargo.lock'), 'utf8')
    const npmName = 'radix-ui'
    const npmVersion = npmLock.packages['node_modules/' + npmName]?.version
    expect(npmVersion).toBeTruthy()
    expect(notices).toContain(npmName + '@' + npmVersion)
    for (const name of ['tauri', 'selectors']) {
      const versions = cargoLock
        .split('[[package]]')
        .filter((entry) => entry.includes('name = "' + name + '"'))
        .map((entry) => entry.match(/^version = "([^"]+)"/m)?.[1])
      expect(versions).not.toHaveLength(0)
      expect(versions.some((version) => version && notices.includes(name + '@' + version))).toBe(
        true,
      )
    }
    expect(notices.includes('MIT License')).toBe(true)
    expect(notices.includes('Mozilla Public License Version 2.0')).toBe(true)
    expect(notices.includes('vitest@')).toBe(false)
  })
})

describe('WDIO Edge driver compatibility', () => {
  it('keeps both bundles on PowerShell 5.1 compatible zip extraction and patches both native-utils installs', () => {
    const patchScript = path.join(process.cwd(), 'scripts', 'patch-wdio-native-utils.cjs')
    const result = spawnSync(process.execPath, [patchScript], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    expect(result.status, result.stderr).toBe(0)

    const cjsPath = path.join(
      process.cwd(),
      'node_modules',
      '@wdio',
      'tauri-service',
      'dist',
      'cjs',
      'index.js',
    )
    const esmPath = path.join(
      process.cwd(),
      'node_modules',
      '@wdio',
      'tauri-service',
      'dist',
      'esm',
      'index.js',
    )
    const compatibleCall =
      '[System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $downloadDir)'
    const unsupportedCall = 'Expand-Archive -Path $zipPath -DestinationPath $downloadDir -Force'
    for (const sourcePath of [cjsPath, esmPath]) {
      const source = readFileSync(sourcePath, 'utf8')
      expect(source.includes(compatibleCall)).toBe(true)
      expect(source.includes(unsupportedCall)).toBe(false)
    }

    for (const install of [
      'node_modules/@wdio/native-utils',
      'node_modules/@wdio/tauri-service/node_modules/@wdio/native-utils',
    ]) {
      for (const bundle of ['cjs', 'esm']) {
        const source = readFileSync(
          path.join(process.cwd(), install, 'dist', bundle, 'index.js'),
          'utf8',
        )
        const diagnostic = source.match(
          /function diagnoseDiskSpace\(\) \{[\s\S]*?(?=\nfunction formatDiagnosticResults)/,
        )?.[0]
        expect(diagnostic).toContain("statfsSync('.')")
        expect(diagnostic).not.toContain("execFileSync('df'")
      }
    }
  })

  it('passes the documented low-resource WebView2 argument to the external driver', () => {
    const dataDirectory = path.join(tmpdir(), 'onesync-wdio-webview-profile')
    const configPath = path.resolve(process.cwd(), 'wdio.conf.cjs')
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `const c = require(${JSON.stringify(configPath)}).config; process.stdout.write(JSON.stringify(c.capabilities[0]['tauri:options'].webviewOptions))`,
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, ONESYNC_WDIO_WEBVIEW_DATA_DIR: dataDirectory },
      },
    )
    expect(result.status).toBe(0)
    const webviewOptions = JSON.parse(result.stdout)

    expect(webviewOptions.additionalBrowserArguments).toContain('--disable-gpu')
    expect(webviewOptions.userDataFolder).toBe(dataDirectory)
  })
})

describe('Cargo build staging', () => {
  it('marks the staging directory so Cargo can safely clean it later', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'onesync-cargo-target-'))
    temporaryDirectories.push(root)

    const markerPath = prepareCargoTargetDirectory(path.join(root, 'nested', 'target'))

    expect(readFileSync(markerPath, 'utf8')).toBe(
      [
        'Signature: 8a477f597d28d172789f06886806bc55',
        '# This file is a cache directory tag created by Cargo.',
        '# For information about cache directory tags see https://bford.info/cachedir/',
        '',
      ].join('\n'),
    )
  })

  it('cleans only the successful release profile and reports cleanup failures without throwing', () => {
    const calls = []
    const result = cleanCargoTargetProfile({
      targetDirectory: 'D:/stage/build-1',
      manifestPath: 'D:/project/tauri-ui/src-tauri/Cargo.toml',
      runCommand: (...args) => {
        calls.push(args)
        return { status: 0 }
      },
    })

    expect(result).toEqual({ ok: true, message: null })
    expect(calls[0][0]).toBe('cargo')
    expect(calls[0][1]).toEqual([
      'clean',
      '--manifest-path',
      'D:/project/tauri-ui/src-tauri/Cargo.toml',
      '--target-dir',
      'D:/stage/build-1',
      '--profile',
      'release',
    ])
    expect(
      cleanCargoTargetProfile({
        targetDirectory: 'D:/stage/build-1',
        manifestPath: 'D:/project/tauri-ui/src-tauri/Cargo.toml',
        runCommand: () => ({ status: 1 }),
      }),
    ).toEqual({ ok: false, message: 'cargo clean exited with status 1' })
  })
})
