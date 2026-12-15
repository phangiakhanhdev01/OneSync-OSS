const fs = require('node:fs')
const path = require('node:path')

function packageRoot(entryPath) {
  return path.resolve(path.dirname(entryPath), '..', '..')
}

function requireExpectedVersion(root, name, expectedVersion) {
  const installedVersion = JSON.parse(
    fs.readFileSync(path.join(root, 'package.json'), 'utf8'),
  ).version
  if (installedVersion !== expectedVersion) {
    throw new Error(
      'Review the Windows WDIO compatibility patch for ' +
        name +
        ' ' +
        installedVersion +
        '; it currently targets ' +
        expectedVersion +
        '.',
    )
  }
}

const tauriServiceEntry = require.resolve('@wdio/tauri-service')
const tauriServiceRoot = packageRoot(tauriServiceEntry)
requireExpectedVersion(tauriServiceRoot, '@wdio/tauri-service', '2.0.0-next.2')

// Check the upstream extractor before writing any compatibility patches.
for (const relativePath of ['dist/cjs/index.js', 'dist/esm/index.js']) {
  const source = fs.readFileSync(path.join(tauriServiceRoot, relativePath), 'utf8')
  if (
    !source.includes('[System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $downloadDir)')
  ) {
    throw new Error(
      'Could not find the upstream PowerShell-compatible EdgeDriver extractor in ' + relativePath,
    )
  }
}

// The service resolves a nested version of native-utils; the plugin uses the
// hoisted version. Both still run the Unix-only disk-space diagnostic.
const tauriPluginRoot = path.resolve(__dirname, '..', 'node_modules', '@wdio', 'tauri-plugin')
requireExpectedVersion(tauriPluginRoot, '@wdio/tauri-plugin', '2.0.0-next.1')
const reviewedNativeUtils = [
  [require.resolve('@wdio/native-utils', { paths: [tauriPluginRoot] }), '3.0.0-next.1'],
  [
    require.resolve('@wdio/native-utils', { paths: [path.dirname(tauriServiceEntry)] }),
    '3.0.0-next.2',
  ],
]
const nativeUtilsRoots = reviewedNativeUtils.map(([entry, version]) => {
  const root = packageRoot(entry)
  requireExpectedVersion(root, '@wdio/native-utils', version)
  return root
})

const diagnosticFunction = (filesystemApi) => `function diagnoseDiskSpace() {
    const results = [];
    try {
        const { bsize, frsize, blocks, bfree, bavail } = ${filesystemApi}('.');
        const blockSize = frsize || bsize;
        const formatBytes = (bytes) => {
            const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
            let value = bytes;
            let unitIndex = 0;
            while (value >= 1024 && unitIndex < units.length - 1) {
                value /= 1024;
                unitIndex += 1;
            }
            return value.toFixed(unitIndex === 0 ? 0 : 1) + ' ' + units[unitIndex];
        };
        const usedBytes = Math.max(0, (blocks - bfree) * blockSize);
        const availableBytes = Math.max(0, bavail * blockSize);
        results.push({
            category: 'Disk Space',
            status: 'ok',
            message: formatBytes(usedBytes) + ' used, ' + formatBytes(availableBytes) + ' available',
        });
    }
    catch (error) {
        results.push({
            category: 'Disk Space',
            status: 'warn',
            message: 'Could not determine disk space: ' + (error instanceof Error ? error.message : String(error)),
        });
    }
    return results;
}`

function patchFile(packageRoot, relativePath, filesystemApi, addEsmImport = false) {
  const filePath = path.join(packageRoot, relativePath)
  let source = fs.readFileSync(filePath, 'utf8')
  const start = source.indexOf('function diagnoseDiskSpace() {')
  const end = source.indexOf('\nfunction formatDiagnosticResults', start)

  if (start < 0 || end < 0) {
    throw new Error(`Could not find the expected disk-space diagnostic in ${relativePath}`)
  }

  const existingFunction = source.slice(start, end)
  const updatedFunction = diagnosticFunction(filesystemApi)
  if (existingFunction === updatedFunction) return false
  const isOriginalDiagnostic = existingFunction.includes("execFileSync('df'")
  const isPreviousPatch =
    existingFunction.includes(`${filesystemApi}('.');`) &&
    existingFunction.includes('const formatBytes')
  if (!isOriginalDiagnostic && !isPreviousPatch) {
    throw new Error(`Unexpected disk-space diagnostic in ${relativePath}; refusing to overwrite it`)
  }

  source = source.slice(0, start) + updatedFunction + source.slice(end)

  if (addEsmImport && !source.includes("import { statfsSync } from 'node:fs';")) {
    const processImport = "import { execFileSync } from 'node:child_process';"
    if (!source.includes(processImport)) {
      throw new Error(`Could not add the filesystem import in ${relativePath}`)
    }
    source = source.replace(
      processImport,
      `${processImport}\nimport { statfsSync } from 'node:fs';`,
    )
  }

  fs.writeFileSync(filePath, source)
  return true
}

let patched = false
for (const root of nativeUtilsRoots) {
  const commonJs = patchFile(root, 'dist/cjs/index.js', 'node_fs.statfsSync')
  const esm = patchFile(root, 'dist/esm/index.js', 'statfsSync', true)
  patched = patched || commonJs || esm
}

if (patched) {
  console.log('[wdio] Applied the Windows-compatible disk-space diagnostic patch')
} else {
  console.log('[wdio] Disk-space diagnostic patch is already applied')
}
console.log('[wdio] Verified the upstream PowerShell-compatible EdgeDriver extractor')
