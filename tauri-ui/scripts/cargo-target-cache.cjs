const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const CACHEDIR_TAG = [
  'Signature: 8a477f597d28d172789f06886806bc55',
  '# This file is a cache directory tag created by Cargo.',
  '# For information about cache directory tags see https://bford.info/cachedir/',
  '',
].join('\n')

function prepareCargoTargetDirectory(targetDirectory) {
  fs.mkdirSync(targetDirectory, { recursive: true })
  const tagPath = path.join(targetDirectory, 'CACHEDIR.TAG')

  try {
    const currentTag = fs.readFileSync(tagPath, 'utf8')
    if (currentTag !== CACHEDIR_TAG) {
      throw new Error(`Cargo target cache tag is invalid: ${tagPath}`)
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    fs.writeFileSync(tagPath, CACHEDIR_TAG, { flag: 'wx' })
  }

  return tagPath
}

function cleanCargoTargetProfile({
  targetDirectory,
  manifestPath,
  profile = 'release',
  cargoCommand = process.env.CARGO || 'cargo',
  runCommand = spawnSync,
}) {
  const args = [
    'clean',
    '--manifest-path',
    manifestPath,
    '--target-dir',
    targetDirectory,
    '--profile',
    profile,
  ]

  try {
    const result = runCommand(cargoCommand, args, { stdio: 'inherit' })
    if (result.error) return { ok: false, message: result.error.message }
    if (result.status !== 0)
      return { ok: false, message: `cargo clean exited with status ${result.status}` }
    return { ok: true, message: null }
  } catch (error) {
    return { ok: false, message: error.message }
  }
}

module.exports = { cleanCargoTargetProfile, prepareCargoTargetDirectory }
