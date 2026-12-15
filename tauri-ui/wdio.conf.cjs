const path = require('node:path')
const fs = require('node:fs')

const appBinaryPath = path.resolve(__dirname, 'src-tauri/target/debug/OneSync.exe')
const failureScreenshotDirectory = path.resolve(__dirname, '../dist/test-results/tauri-wdio')
const webviewDataDirectory = process.env.ONESYNC_WDIO_WEBVIEW_DATA_DIR

exports.config = {
  runner: 'local',
  specs: ['./wdio/specs/**/*.wdio.cjs'],
  maxInstances: 1,
  logLevel: process.env.CI ? 'debug' : 'warn',
  bail: 1,
  waitforTimeout: 15000,
  connectionRetryTimeout: 90000,
  connectionRetryCount: 1,
  services: [
    [
      '@wdio/tauri-service',
      {
        appBinaryPath,
        driverProvider: 'external',
        autoInstallTauriDriver: true,
        autoDownloadEdgeDriver: true,
        captureBackendLogs: true,
        captureFrontendLogs: true,
        startTimeout: 120000,
        commandTimeout: 30000,
      },
    ],
  ],
  capabilities: [
    {
      browserName: 'tauri',
      'wdio:enforceWebDriverClassic': true,
      'tauri:options': {
        application: appBinaryPath,
        webviewOptions: {
          additionalBrowserArguments: ['--disable-gpu'],
          ...(webviewDataDirectory ? { userDataFolder: webviewDataDirectory } : {}),
        },
      },
    },
  ],
  framework: 'mocha',
  reporters: [
    'spec',
    [
      'junit',
      {
        outputDir: path.join(failureScreenshotDirectory, 'junit'),
        outputFileFormat: ({ cid }) => `wdio-${cid}.xml`,
      },
    ],
  ],
  mochaOpts: {
    ui: 'bdd',
    grep: process.env.ONESYNC_WDIO_GREP || undefined,
    timeout: 120000,
  },
  afterTest: async function (test, _context, { error }) {
    if (!error) return
    try {
      fs.mkdirSync(failureScreenshotDirectory, { recursive: true })
      const safeName = test.title.replace(/[^a-z0-9.-]+/gi, '-').slice(0, 80)
      await browser.saveScreenshot(
        path.join(failureScreenshotDirectory, `${Date.now()}-${safeName}.png`),
      )
    } catch {}
  },
}
