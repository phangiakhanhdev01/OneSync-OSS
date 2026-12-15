const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

async function syncBrandAssets() {
  const appDirectory = path.resolve(__dirname, '..')
  const repositoryDirectory = path.resolve(appDirectory, '..')
  const { generateIcons: generateElectronIcons } = require(
    path.join(repositoryDirectory, 'scripts', 'generate-icons.js'),
  )
  const iconDirectory = path.join(appDirectory, 'src-tauri', 'icons')
  const uiAssetDirectory = path.join(appDirectory, 'src', 'assets')

  fs.mkdirSync(iconDirectory, { recursive: true })
  fs.mkdirSync(uiAssetDirectory, { recursive: true })
  fs.mkdirSync(path.join(appDirectory, 'public'), { recursive: true })
  await generateElectronIcons(iconDirectory)
  fs.copyFileSync(
    path.join(iconDirectory, 'onesync.png'),
    path.join(uiAssetDirectory, 'onesync.png'),
  )
  fs.copyFileSync(
    path.join(iconDirectory, 'onesync.png'),
    path.join(appDirectory, 'public', 'onesync.png'),
  )

  const cliEntry = require.resolve('@tauri-apps/cli')
  const cliPath = path.join(path.dirname(cliEntry), 'tauri.js')
  function generateIcons(inputPath, outputDirectory, pngSize) {
    const args = [cliPath, 'icon', inputPath, '--output', outputDirectory]
    if (pngSize) args.push('--png', String(pngSize))
    const result = spawnSync(process.execPath, args, {
      cwd: appDirectory,
      stdio: 'inherit',
    })
    if (result.error) throw result.error
    if (result.status !== 0) {
      throw new Error(`Tauri icon generation failed with exit code ${result.status}.`)
    }
  }

  generateIcons(path.join(iconDirectory, 'onesync.png'), iconDirectory)
  generateIcons(
    path.join(iconDirectory, 'onesync-tray.png'),
    path.join(iconDirectory, 'tray-idle'),
    16,
  )
  generateIcons(
    path.join(iconDirectory, 'onesync-tray-syncing.png'),
    path.join(iconDirectory, 'tray-syncing'),
    16,
  )

  process.stdout.write(
    'Tauri package and tray icons were generated from the shared OneSync brand artwork.\n',
  )
}

if (require.main === module) {
  syncBrandAssets().catch((error) => {
    process.stderr.write(`Unable to synchronize OneSync brand assets: ${error.message}\n`)
    process.exitCode = 1
  })
}

module.exports = { syncBrandAssets }
