const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { cleanCargoTargetProfile, prepareCargoTargetDirectory } = require('./cargo-target-cache.cjs')
const { generateThirdPartyNotices } = require('./generate-third-party-notices.cjs')

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function stageSetupArtifact({
  bundleDirectory,
  outputDirectory,
  version,
  buildId,
  architecture = 'x64',
  signed = false,
}) {
  const sources = fs.readdirSync(bundleDirectory).filter((name) => /-setup\.exe$/i.test(name))
  if (sources.length !== 1) throw new Error('Expected exactly one NSIS setup executable.')
  const [sourceName] = sources
  const signatureSource = path.join(bundleDirectory, sourceName + '.sig')
  if (
    signed &&
    (!fs.existsSync(signatureSource) || !fs.readFileSync(signatureSource, 'utf8').trim())
  ) {
    throw new Error('Missing NSIS updater signature.')
  }
  if (!/^[0-9A-Za-z.+-]+$/.test(version) || !/^[0-9A-Za-z.+-]+$/.test(buildId)) {
    throw new Error('Setup version or build identifier is invalid.')
  }

  const buildDirectory = path.join(outputDirectory, buildId)
  fs.mkdirSync(outputDirectory, { recursive: true })
  fs.mkdirSync(buildDirectory, { recursive: false })
  const artifactName = `OneSync-${version}-win-${architecture}-setup.exe`
  const artifactPath = path.join(buildDirectory, artifactName)
  fs.copyFileSync(path.join(bundleDirectory, sourceName), artifactPath, fs.constants.COPYFILE_EXCL)
  const artifacts = [
    {
      name: artifactName,
      size: fs.statSync(artifactPath).size,
      sha256: sha256File(artifactPath),
    },
  ]
  if (signed) {
    const signaturePath = artifactPath + '.sig'
    fs.copyFileSync(signatureSource, signaturePath, fs.constants.COPYFILE_EXCL)
    artifacts.push({
      name: artifactName + '.sig',
      size: fs.statSync(signaturePath).size,
      sha256: sha256File(signaturePath),
    })
  }
  const manifestPath = path.join(buildDirectory, 'manifest.json')
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify({ version, buildId, architecture, artifacts }, null, 2)}\n`,
    { flag: 'wx' },
  )
  return { buildDirectory, artifactPath, manifestPath, artifacts }
}

function buildSetup() {
  if (process.platform !== 'win32') {
    throw new Error('The OneSync NSIS setup can only be built on Windows.')
  }

  const appDirectory = path.resolve(__dirname, '..')
  const repositoryDirectory = path.resolve(appDirectory, '..')
  const config = JSON.parse(
    fs.readFileSync(path.join(appDirectory, 'src-tauri', 'tauri.conf.json'), 'utf8'),
  )
  const notice = generateThirdPartyNotices({ repositoryDirectory })
  process.stdout.write(
    `Third-party notices generated for ${notice.cargoPackages} Cargo and ${notice.npmPackages} npm packages.\n`,
  )
  const cliEntry = require.resolve('@tauri-apps/cli')
  const cliPath = path.join(path.dirname(cliEntry), 'tauri.js')
  const buildId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`
  const stagingDirectory = path.join(
    repositoryDirectory,
    'dist',
    '.staging',
    `tauri-setup-${buildId}`,
  )
  const signed = process.env.ONESYNC_OSS_UPDATE_PACKAGE === 'setup'
  const publicKey = process.env.ONESYNC_OSS_UPDATER_PUBLIC_KEY?.trim()
  const args = [cliPath, 'build', '--bundles', 'nsis']
  if (signed) {
    if (!publicKey || !process.env.TAURI_SIGNING_PRIVATE_KEY?.trim()) {
      throw new Error('Public Setup requires the OneSync updater public and private signing keys.')
    }
    args.push(
      '--config',
      JSON.stringify({
        bundle: { createUpdaterArtifacts: true },
        plugins: { updater: { pubkey: publicKey } },
      }),
    )
  }
  prepareCargoTargetDirectory(stagingDirectory)
  const build = spawnSync(process.execPath, args, {
    cwd: appDirectory,
    stdio: 'inherit',
    env: {
      ...process.env,
      CARGO_TARGET_DIR: stagingDirectory,
      ONESYNC_PACKAGE_MODE: 'setup',
    },
  })
  if (build.error) throw build.error
  if (build.status !== 0) {
    throw new Error(`Tauri NSIS setup build failed with exit code ${build.status}.`)
  }

  const bundleDirectory = path.join(stagingDirectory, 'release', 'bundle', 'nsis')
  const artifact = stageSetupArtifact({
    bundleDirectory,
    outputDirectory: path.join(repositoryDirectory, 'dist', 'releases'),
    version: config.version,
    buildId,
    signed,
  })
  process.stdout.write(`Setup artifact: ${artifact.artifactPath}\n`)
  process.stdout.write(`Manifest: ${artifact.manifestPath}\n`)

  const cleanup = cleanCargoTargetProfile({
    targetDirectory: stagingDirectory,
    manifestPath: path.join(appDirectory, 'src-tauri', 'Cargo.toml'),
  })
  if (!cleanup.ok) {
    process.stderr.write(`Setup staging cleanup was skipped: ${cleanup.message}\n`)
  }
}

if (require.main === module) {
  try {
    buildSetup()
  } catch (error) {
    process.stderr.write(`Setup build failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = { stageSetupArtifact }
