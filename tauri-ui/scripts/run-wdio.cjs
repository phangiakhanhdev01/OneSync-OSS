const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const workspaceRoot = path.resolve(__dirname, '..')
process.env.VITE_WDIO_TEST = 'true'
const nativeUtilsPatchPath = path.join(__dirname, 'patch-wdio-native-utils.cjs')

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: workspaceRoot,
    stdio: 'inherit',
    ...options,
  })

  if (result.error) throw result.error
  return result.status ?? 1
}

function runNpm(args) {
  const npmCliPath =
    process.env.npm_execpath ??
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  return run(process.execPath, [npmCliPath, ...args])
}

if (run(process.execPath, [nativeUtilsPatchPath]) !== 0) process.exit(1)

if (
  runNpm([
    'run',
    'tauri',
    '--',
    'build',
    '--debug',
    '--no-bundle',
    '--features',
    'wdio-test',
    '--config',
    'src-tauri/tauri.wdio.conf.json',
  ]) !== 0
)
  process.exit(1)

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'onesync-wdio-'))
const portableDirectory = path.join(tempRoot, 'portable')
const sourceDirectory = path.join(tempRoot, 'source')
const destinationDirectory = path.join(tempRoot, 'destination')
const webviewDataDirectory = path.join(tempRoot, 'webview-data')
const expectedFile = path.join(destinationDirectory, 'wdio-proof.txt')
const cliPath = path.join(workspaceRoot, 'node_modules', '@wdio', 'cli', 'bin', 'wdio.js')

try {
  for (const directory of [
    portableDirectory,
    sourceDirectory,
    destinationDirectory,
    webviewDataDirectory,
  ]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  fs.writeFileSync(path.join(sourceDirectory, 'wdio-proof.txt'), 'WDIO desktop sync fixture')

  if (!fs.existsSync(cliPath)) throw new Error(`WebdriverIO CLI was not found: ${cliPath}`)
  const result = run(process.execPath, [cliPath, 'run', 'wdio.conf.cjs'], {
    env: {
      ...process.env,
      ONESYNC_TEST_PORTABLE_EXECUTABLE_DIR: portableDirectory,
      ONESYNC_WDIO_SOURCE_DIRECTORY: sourceDirectory,
      ONESYNC_WDIO_DESTINATION_DIRECTORY: destinationDirectory,
      ONESYNC_WDIO_EXPECTED_FILE: expectedFile,
      ONESYNC_WDIO_WEBVIEW_DATA_DIR: webviewDataDirectory,
    },
  })

  process.exitCode = result
} finally {
  const tempRootPath = path.resolve(tempRoot)
  const systemTempPath = `${path.resolve(os.tmpdir())}${path.sep}`
  if (!tempRootPath.toLowerCase().startsWith(systemTempPath.toLowerCase())) {
    console.error(`Refusing to remove a WDIO fixture outside the temp directory: ${tempRootPath}`)
    process.exitCode = 1
  } else {
    fs.rmSync(tempRootPath, { recursive: true, force: true })
  }
}
