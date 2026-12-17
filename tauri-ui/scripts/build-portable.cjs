const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { cleanCargoTargetProfile, prepareCargoTargetDirectory } = require('./cargo-target-cache.cjs')
const { generateThirdPartyNotices } = require('./generate-third-party-notices.cjs')

const PORTABLE_MARKER_FILE = 'OneSyncPortable.flag'

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function stagePortableArtifact({
  sourceExecutable,
  licenseFile,
  thirdPartyNoticesFile,
  outputDirectory,
  version,
  buildId,
  architecture = 'x64',
}) {
  if (!fs.statSync(sourceExecutable).isFile()) {
    throw new Error('Portable source executable is not a file.')
  }
  if (!fs.statSync(licenseFile).isFile()) {
    throw new Error('Portable MIT license source is not a file.')
  }
  if (!fs.statSync(thirdPartyNoticesFile).isFile()) {
    throw new Error('Portable third-party notices source is not a file.')
  }
  if (!/^[0-9A-Za-z.+-]+$/.test(version) || !/^[0-9A-Za-z.+-]+$/.test(buildId)) {
    throw new Error('Portable version or build identifier is invalid.')
  }

  fs.mkdirSync(outputDirectory, { recursive: true })
  const buildDirectory = path.join(outputDirectory, buildId)
  fs.mkdirSync(buildDirectory, { recursive: false })
  const executableName = `OneSync-${version}-win-${architecture}-portable.exe`
  const executablePath = path.join(buildDirectory, executableName)
  const markerPath = path.join(buildDirectory, PORTABLE_MARKER_FILE)
  const stagedLicensePath = path.join(buildDirectory, 'LICENSE')
  const stagedNoticesPath = path.join(buildDirectory, 'THIRD-PARTY-NOTICES.md')
  fs.copyFileSync(sourceExecutable, executablePath, fs.constants.COPYFILE_EXCL)
  fs.writeFileSync(markerPath, 'portable\n', { flag: 'wx' })
  fs.copyFileSync(licenseFile, stagedLicensePath, fs.constants.COPYFILE_EXCL)
  fs.copyFileSync(thirdPartyNoticesFile, stagedNoticesPath, fs.constants.COPYFILE_EXCL)

  const artifacts = [executablePath, markerPath, stagedLicensePath, stagedNoticesPath].map(
    (filePath) => ({
      name: path.basename(filePath),
      size: fs.statSync(filePath).size,
      sha256: sha256File(filePath),
    }),
  )
  const manifestPath = path.join(buildDirectory, 'manifest.json')
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify({ version, buildId, architecture, artifacts }, null, 2)}\n`,
    { flag: 'wx' },
  )
  return {
    buildDirectory,
    executablePath,
    markerPath,
    licensePath: stagedLicensePath,
    thirdPartyNoticesPath: stagedNoticesPath,
    manifestPath,
    artifacts,
  }
}

function sourceExecutablePath(stagingDirectory, mainBinaryName = 'app') {
  if (!/^[A-Za-z0-9_-]+$/.test(mainBinaryName)) {
    throw new Error('Tauri main binary name is invalid.')
  }
  return path.join(stagingDirectory, 'release', `${mainBinaryName}.exe`)
}

function buildPortable() {
  if (process.platform !== 'win32') {
    throw new Error('The OneSync Portable executable can only be built on Windows.')
  }

  const appDirectory = path.resolve(__dirname, '..')
  const cliEntry = require.resolve('@tauri-apps/cli')
  const cliPath = path.join(path.dirname(cliEntry), 'tauri.js')
  const repositoryDirectory = path.resolve(appDirectory, '..')
  const notice = generateThirdPartyNotices({ repositoryDirectory })
  process.stdout.write(
    `Third-party notices generated for ${notice.cargoPackages} Cargo and ${notice.npmPackages} npm packages.\n`,
  )
  const buildId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
  const stagingDirectory = path.join(
    repositoryDirectory,
    'dist',
    '.staging',
    `tauri-portable-${buildId}`,
  )
  prepareCargoTargetDirectory(stagingDirectory)
  const portableConfig = path.join(appDirectory, 'src-tauri', 'tauri.portable.conf.json')
  const build = spawnSync(
    process.execPath,
    [cliPath, 'build', '--no-bundle', '--config', portableConfig],
    {
      cwd: appDirectory,
      stdio: 'inherit',
      env: {
        ...process.env,
        CARGO_TARGET_DIR: stagingDirectory,
        ONESYNC_PACKAGE_MODE: 'portable',
      },
    },
  )
  if (build.error) throw build.error
  if (build.status !== 0) {
    throw new Error(`Tauri Portable compilation failed with exit code ${build.status}.`)
  }

  const config = JSON.parse(
    fs.readFileSync(path.join(appDirectory, 'src-tauri', 'tauri.conf.json'), 'utf8'),
  )
  const binaryName = config.mainBinaryName || 'app'
  const sourceExecutable = sourceExecutablePath(stagingDirectory, binaryName)
  const outputDirectory = path.join(repositoryDirectory, 'dist', 'releases')
  const artifact = stagePortableArtifact({
    sourceExecutable,
    licenseFile: path.join(repositoryDirectory, 'LICENSE'),
    thirdPartyNoticesFile: notice.outputPath,
    outputDirectory,
    version: config.version,
    buildId,
  })

  process.stdout.write(`Portable artifact: ${artifact.executablePath}\n`)
  process.stdout.write(`Portable marker: ${artifact.markerPath}\n`)
  process.stdout.write(`Manifest: ${artifact.manifestPath}\n`)

  const cleanup = cleanCargoTargetProfile({
    targetDirectory: stagingDirectory,
    manifestPath: path.join(appDirectory, 'src-tauri', 'Cargo.toml'),
  })
  if (!cleanup.ok) {
    process.stderr.write(`Portable staging cleanup was skipped: ${cleanup.message}\n`)
  }
}

if (require.main === module) {
  try {
    buildPortable()
  } catch (error) {
    process.stderr.write(`Portable build failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = { sourceExecutablePath, stagePortableArtifact }
