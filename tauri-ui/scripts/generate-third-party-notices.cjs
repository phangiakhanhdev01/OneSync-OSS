const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const WINDOWS_TARGET = 'x86_64-pc-windows-msvc'
const NOTICE_FILE = 'THIRD-PARTY-NOTICES.md'
const LICENSE_FILE_PATTERN =
  /^(?:LICENSE|LICENCE|COPYING|NOTICE|COPYRIGHT|UNLICENSE)(?:[._ -].*)?$/i

const LICENSE_OVERRIDES = {
  // Upstream license at the npm-published git revision 5d1794f8d515774487a78b579615a96f3d5e47cc.
  ['npm:@maskito/core@5.7.0']: ['npm-maskito-APACHE-2.0.txt'],
  ['npm:@maskito/kit@5.7.0']: ['npm-maskito-APACHE-2.0.txt'],
  ['npm:@maskito/react@5.7.0']: ['npm-maskito-APACHE-2.0.txt'],
  [`npm:embla-carousel@8.6.0`]: ['npm-embla-MIT.txt'],
  [`npm:embla-carousel-autoplay@8.6.0`]: ['npm-embla-MIT.txt'],
  [`npm:embla-carousel-fade@8.6.0`]: ['npm-embla-MIT.txt'],
  [`npm:@tauri-apps/plugin-dialog@2.9.0`]: ['npm-tauri-MIT.txt', 'npm-tauri-APACHE-2.0.txt'],
  [`npm:@tauri-apps/plugin-notification@2.8.1`]: ['npm-tauri-MIT.txt', 'npm-tauri-APACHE-2.0.txt'],
  [`cargo:asn1-rs-impl@0.2.0`]: ['cargo-asn1-rs-MIT.txt', 'cargo-asn1-rs-APACHE.txt'],
  [`cargo:webview2-com@0.39.1`]: ['cargo-webview2-MIT.txt'],
  [`cargo:webview2-com-sys@0.39.1`]: ['cargo-webview2-MIT.txt'],
  [`cargo:webview2-com-macros@0.8.1`]: ['cargo-webview2-MIT.txt'],
  [`cargo:selectors@0.41.0`]: ['cargo-selectors-MPL-2.0.txt'],
  [`cargo:alloc-stdlib@0.3.0`]: ['cargo-alloc-stdlib-BSD-3-Clause.txt'],
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function licenseExpression(value) {
  if (typeof value === 'string') return value
  if (value && typeof value.type === 'string') return value.type
  return ''
}

function repositoryUrl(value, fallback) {
  const candidate = typeof value === 'string' ? value : value?.url
  if (candidate) return candidate.replace(/^git\+/, '').replace(/\.git$/, '')
  return fallback
}

function redactAttributionContacts(entry) {
  // Treat bracket delimiters as contact syntax only around an email token.
  // All remaining text is escaped at the Markdown output boundary.
  const tokens = entry.match(/[<>]|\s+|[^\s<>]+/gu) ?? []
  for (let index = 0; index < tokens.length; index += 1) {
    if (!/^[^\s<>@]+@[^\s<>@]+$/u.test(tokens[index])) continue
    const left = index - (tokens[index - 1]?.trim() === '' ? 2 : 1)
    const right = index + (tokens[index + 1]?.trim() === '' ? 2 : 1)
    if (tokens[left] === '<' && tokens[right] === '>') {
      for (let part = left; part <= right; part += 1) tokens[part] = ''
      index = right
    } else {
      tokens[index] = ''
    }
  }
  return tokens.join('')
}

function attribution(value) {
  const entries = Array.isArray(value) ? value : [value]
  return entries
    .filter((entry) => typeof entry === 'string')
    .map((entry) =>
      redactAttributionContacts(entry)
        .replace(/\s*\([^)]*\)/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .join('; ')
}

function readLicenseDocuments({ directory, licenseFile, overrideNames, overridesDirectory }) {
  const documents = []
  const seen = new Set()

  const addDocument = (filePath, displayName) => {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return
    const content = fs
      .readFileSync(filePath, 'utf8')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[\t ]+$/g, ''))
      .join('\n')
      .trimEnd()
    if (!content) return
    const digest = crypto.createHash('sha256').update(content).digest('hex')
    const key = `${digest}:${displayName}`
    if (seen.has(key)) return
    seen.add(key)
    documents.push({ name: displayName, content: `${content}\n` })
  }

  if (licenseFile) addDocument(path.resolve(directory, licenseFile), path.basename(licenseFile))
  if (fs.existsSync(directory)) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && LICENSE_FILE_PATTERN.test(entry.name)) {
        addDocument(path.join(directory, entry.name), entry.name)
      }
    }
  }

  for (const overrideName of overrideNames) {
    addDocument(path.join(overridesDirectory, overrideName), overrideName)
  }

  return documents
}

function npmDependencies(repositoryDirectory, overridesDirectory) {
  const appDirectory = path.join(repositoryDirectory, 'tauri-ui')
  const lock = readJson(path.join(appDirectory, 'package-lock.json'))
  const packages = []

  for (const [lockPath, lockPackage] of Object.entries(lock.packages || {})) {
    if (!lockPath.startsWith('node_modules/') || lockPackage.dev === true) continue
    const packageDirectory = path.join(appDirectory, lockPath)
    const packageJsonPath = path.join(packageDirectory, 'package.json')
    if (!fs.existsSync(packageJsonPath)) {
      throw new Error(`Missing npm package manifest for ${lockPath}`)
    }
    const manifest = readJson(packageJsonPath)
    const name = manifest.name || lockPath.slice('node_modules/'.length)
    const version = lockPackage.version || manifest.version
    const license = licenseExpression(lockPackage.license || manifest.license)
    if (!license) throw new Error(`Missing npm license metadata for ${name}@${version}`)

    const overrides = LICENSE_OVERRIDES[`npm:${name}@${version}`] || []
    const documents = readLicenseDocuments({
      directory: packageDirectory,
      overrideNames: overrides,
      overridesDirectory,
    })
    if (!documents.some((doc) => !doc.name.toLowerCase().endsWith('.spdx'))) {
      throw new Error(`Missing npm license text for ${name}@${version} (${license})`)
    }

    packages.push({
      ecosystem: 'npm',
      name,
      version,
      license,
      repository: repositoryUrl(
        manifest.repository,
        `https://www.npmjs.com/package/${name}/v/${version}`,
      ),
      authors: attribution(
        typeof manifest.author === 'string' ? manifest.author : manifest.author?.name,
      ),
      documents,
    })
  }

  return packages.sort(
    (left, right) =>
      left.name.localeCompare(right.name) || left.version.localeCompare(right.version),
  )
}

function cargoMetadata(repositoryDirectory) {
  const result = spawnSync(
    'cargo',
    [
      'metadata',
      '--format-version',
      '1',
      '--locked',
      '--filter-platform',
      WINDOWS_TARGET,
      '--manifest-path',
      path.join(repositoryDirectory, 'tauri-ui', 'src-tauri', 'Cargo.toml'),
    ],
    {
      cwd: repositoryDirectory,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `cargo metadata failed: ${(result.stderr || '').trim() || `exit code ${result.status}`}`,
    )
  }
  return JSON.parse(result.stdout)
}

function cargoDependencies(repositoryDirectory, overridesDirectory) {
  const metadata = cargoMetadata(repositoryDirectory)
  const rootPackage = metadata.packages.find((item) => item.name === 'app' && item.source === null)
  if (!rootPackage) throw new Error('Could not locate the OneSync Rust package in cargo metadata.')
  const packagesById = new Map(metadata.packages.map((item) => [item.id, item]))
  const nodesById = new Map((metadata.resolve?.nodes || []).map((node) => [node.id, node]))
  const pending = [rootPackage.id]
  const visited = new Set()

  while (pending.length) {
    const id = pending.pop()
    if (visited.has(id)) continue
    visited.add(id)
    const node = nodesById.get(id)
    if (!node) continue
    for (const dependency of node.deps || []) {
      if ((dependency.dep_kinds || []).some((kind) => kind.kind === null))
        pending.push(dependency.pkg)
    }
  }

  const packages = []
  for (const id of visited) {
    const item = packagesById.get(id)
    if (!item || !item.source) continue
    const manifestPath = item.manifest_path
    const directory = path.dirname(manifestPath)
    const license = item.license || (item.license_file ? 'See declared license file' : '')
    if (!license) throw new Error(`Missing Cargo license metadata for ${item.name}@${item.version}`)

    const overrides = LICENSE_OVERRIDES[`cargo:${item.name}@${item.version}`] || []
    const documents = readLicenseDocuments({
      directory,
      licenseFile: item.license_file,
      overrideNames: overrides,
      overridesDirectory,
    })
    if (!documents.some((doc) => !doc.name.toLowerCase().endsWith('.spdx'))) {
      throw new Error(`Missing Cargo license text for ${item.name}@${item.version} (${license})`)
    }

    packages.push({
      ecosystem: 'Cargo',
      name: item.name,
      version: item.version,
      license,
      repository: repositoryUrl(
        item.repository,
        `https://crates.io/crates/${item.name}/${item.version}`,
      ),
      authors: attribution(item.authors || []),
      documents,
    })
  }

  return packages.sort(
    (left, right) =>
      left.name.localeCompare(right.name) || left.version.localeCompare(right.version),
  )
}

function singleLine(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ')
}

function markdownCell(value) {
  return singleLine(value).replace(/[&<>\\|`[\]*_~]/g, (character) => {
    if (character === '&') return '&amp;'
    if (character === '<') return '&lt;'
    if (character === '>') return '&gt;'
    return `&#${character.charCodeAt(0)};`
  })
}

function markdownCodeCell(value) {
  const text = singleLine(value)
  // Keep normal identifiers readable in the generated Markdown; escape exceptional
  // punctuation in a fixed inline code element instead of splicing into backticks.
  return /[&<>\\|`]/.test(text) ? `<code>${markdownCell(text)}</code>` : `\`${text}\``
}

function markdownSource(value) {
  const source = singleLine(value).replace(/^git@github\.com:/i, 'https://github.com/')
  try {
    const url = new URL(source)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
      return `<${url.href.replace(/[<>|\\`]/g, encodeURIComponent)}>`
    }
  } catch {
    // Non-URL metadata is rendered as text, never as a Markdown autolink.
  }
  return markdownCell(source)
}

function licenseFence(content) {
  let size = 4
  for (const run of content.matchAll(/`+/g)) size = Math.max(size, run[0].length + 1)
  return '`'.repeat(size)
}

function formatThirdPartyNotices(packages) {
  const lines = [
    '# Third-party notices',
    '',
    'This file is generated from the locked dependencies used by the Windows OneSync application. OneSync-owned code is licensed under the MIT License in `LICENSE`. Third-party components keep their own licenses; this notice does not relicense them.',
    '',
    `Cargo target: \`${WINDOWS_TARGET}\` (normal dependency edges). npm scope: production dependency closure from \`tauri-ui/package-lock.json\`.`,
    '',
    '## Dependency inventory',
    '',
    '### Cargo',
    '',
    '| Package | Version | Declared license | Attribution | Source |',
    '| --- | --- | --- | --- | --- |',
  ]

  for (const item of packages.filter((entry) => entry.ecosystem === 'Cargo')) {
    lines.push(
      `| ${markdownCodeCell(item.name)} | ${markdownCodeCell(item.version)} | ${markdownCodeCell(item.license)} | ${markdownCell(item.authors)} | ${markdownSource(item.repository)} |`,
    )
  }

  lines.push(
    '',
    '### npm production dependencies',
    '',
    '| Package | Version | Declared license | Attribution | Source |',
    '| --- | --- | --- | --- | --- |',
  )
  for (const item of packages.filter((entry) => entry.ecosystem === 'npm')) {
    lines.push(
      `| ${markdownCodeCell(item.name)} | ${markdownCodeCell(item.version)} | ${markdownCodeCell(item.license)} | ${markdownCell(item.authors)} | ${markdownSource(item.repository)} |`,
    )
  }

  const textGroups = new Map()
  for (const item of packages) {
    for (const document of item.documents) {
      const digest = crypto.createHash('sha256').update(document.content).digest('hex')
      let group = textGroups.get(digest)
      if (!group) {
        group = { name: document.name, content: document.content, packages: new Set() }
        textGroups.set(digest, group)
      }
      group.packages.add(`${item.ecosystem} ${item.name}@${item.version}`)
    }
  }

  lines.push('', '## License and notice texts', '', '<!-- markdownlint-disable MD010 -->', '')
  let index = 0
  for (const group of textGroups.values()) {
    index += 1
    const licenseText = group.content.trimEnd()
    const fence = licenseFence(licenseText)
    lines.push(
      `### Text ${index}: ${markdownCodeCell(group.name)}`,
      '',
      `Used by: ${[...group.packages].sort().map(markdownCodeCell).join(', ')}`,
      '',
      `${fence}text`,
      licenseText,
      fence,
      '',
    )
  }

  lines.push('<!-- markdownlint-enable MD010 -->')

  return `${lines.join('\n').trimEnd()}\n`
}

function generateThirdPartyNotices({
  repositoryDirectory = path.resolve(__dirname, '..', '..'),
} = {}) {
  const root = path.resolve(repositoryDirectory)
  const overridesDirectory = path.join(__dirname, 'license-overrides')
  const packages = [
    ...cargoDependencies(root, overridesDirectory),
    ...npmDependencies(root, overridesDirectory),
  ]
  const outputPath = path.join(root, NOTICE_FILE)
  fs.writeFileSync(outputPath, formatThirdPartyNotices(packages), 'utf8')
  return {
    outputPath,
    cargoPackages: packages.filter((item) => item.ecosystem === 'Cargo').length,
    npmPackages: packages.filter((item) => item.ecosystem === 'npm').length,
  }
}

if (require.main === module) {
  try {
    const result = generateThirdPartyNotices()
    process.stdout.write(`Third-party notices: ${result.outputPath}\n`)
    process.stdout.write(
      `Dependencies listed: ${result.cargoPackages} Cargo, ${result.npmPackages} npm\n`,
    )
  } catch (error) {
    process.stderr.write(`Third-party notice generation failed: ${error.message}\n`)
    process.exitCode = 1
  }
}

module.exports = { attribution, formatThirdPartyNotices, generateThirdPartyNotices }
