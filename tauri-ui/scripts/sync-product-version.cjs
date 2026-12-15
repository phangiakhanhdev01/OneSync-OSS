const fs = require('node:fs')
const path = require('node:path')

const appDirectory = path.resolve(__dirname, '..')
const repositoryDirectory = path.resolve(appDirectory, '..')
const product = JSON.parse(fs.readFileSync(path.join(repositoryDirectory, 'package.json'), 'utf8'))
const version = product.version

if (
  typeof version !== 'string' ||
  !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)
) {
  throw new Error('The root package.json does not contain a valid OneSync product version.')
}

const updates = [
  {
    filePath: path.join(appDirectory, 'src-tauri', 'tauri.conf.json'),
    pattern: /("version"\s*:\s*")[^"]+(")/,
    label: 'Tauri configuration',
  },
  {
    filePath: path.join(appDirectory, 'src-tauri', 'Cargo.toml'),
    pattern: /(^\[package\][\s\S]*?^version\s*=\s*")[^"]+(")/m,
    label: 'Tauri Rust package',
  },
  {
    filePath: path.join(appDirectory, 'src-tauri', 'Cargo.lock'),
    pattern: /(\[\[package\]\]\r?\nname = "app"\r?\nversion = ")[^"]+(")/,
    label: 'Tauri Cargo lock entry',
  },
]

let needsUpdate = false
for (const update of updates) {
  const source = fs.readFileSync(update.filePath, 'utf8')
  if (!update.pattern.test(source)) {
    throw new Error(`Could not find the ${update.label} version field.`)
  }
  const next = source.replace(update.pattern, `$1${version}$2`)
  if (next === source) continue
  needsUpdate = true
  if (process.argv.includes('--check')) {
    process.stderr.write(`${update.label} version is not synchronized to ${version}.\n`)
    continue
  }
  fs.writeFileSync(update.filePath, next)
}

if (process.argv.includes('--check') && needsUpdate) {
  process.exitCode = 1
} else {
  process.stdout.write(`Tauri product metadata uses OneSync ${version}.\n`)
}
