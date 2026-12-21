// @vitest-environment node
import fs, { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import versionTool from '../../scripts/version.js'

async function withVersionFixture(test) {
  const root = await mkdtemp(join(tmpdir(), 'onesync-version-'))
  try {
    await mkdir(join(root, 'config'))
    const json = (file, data) => writeFile(join(root, file), JSON.stringify(data))
    await json('package.json', { version: '1.0.6' })
    await json('package-lock.json', { version: '1.0.6', packages: { '': { version: '1.0.6' } } })
    await json('config/release-notes.json', { developer: 'OneSync', releases: [] })
    await writeFile(join(root, 'RELEASE_NOTES.md'), '')
    await test(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

it('bumps a stable version and initializes empty Markdown release notes', async () => {
  await withVersionFixture(async (root) => {
    await expect(
      versionTool.bumpVersion(root, 'patch', 'Fixture note', new Date('2026-12-14T00:00:00Z')),
    ).resolves.toEqual({ version: '1.0.7', draft: false })
    const read = (file) => readFile(join(root, file), 'utf8')
    expect(JSON.parse(await read('package.json')).version).toBe('1.0.7')
    expect(JSON.parse(await read('package-lock.json')).packages[''].version).toBe('1.0.7')
    expect(JSON.parse(await read('config/release-notes.json')).releases[0].version).toBe('1.0.7')
    expect(await read('RELEASE_NOTES.md')).toBe(
      '# OneSync Release Notes\n\n## 1.0.7 - 2026-12-14\n\n### Update 1.0.7\n\n- Fixture note\n',
    )
  })
})

it('restores the package and lockfile if release metadata cannot be replaced', async () => {
  await withVersionFixture(async (root) => {
    const files = [
      'package.json',
      'package-lock.json',
      'config/release-notes.json',
      'RELEASE_NOTES.md',
    ]
    const contents = () => Promise.all(files.map((name) => readFile(join(root, name), 'utf8')))
    const before = await contents()
    const rename = fs.rename
    const blockedFile = join(root, 'config/release-notes.json')
    const blocked = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (destination === blockedFile) throw new Error('Release notes are read-only')
      return rename(source, destination)
    })
    try {
      await expect(versionTool.bumpVersion(root, 'patch')).rejects.toThrow(
        'Release notes are read-only',
      )
    } finally {
      blocked.mockRestore()
    }
    expect(await contents()).toEqual(before)
    await expect(versionTool.bumpVersion(root, 'patch')).resolves.toMatchObject({
      version: '1.0.7',
    })
  })
})

it('reports a failed rollback and still restores the remaining files', async () => {
  await withVersionFixture(async (root) => {
    const original = await readFile(join(root, 'package.json'), 'utf8')
    const rename = fs.rename
    let rollingBack = false
    const blocked = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (destination === join(root, 'config/release-notes.json')) {
        rollingBack = true
        throw new Error('Release notes are read-only')
      }
      if (rollingBack && destination === join(root, 'package-lock.json')) {
        throw new Error('File locked')
      }
      return rename(source, destination)
    })
    try {
      await expect(versionTool.bumpVersion(root, 'patch')).rejects.toThrow(
        /Release notes are read-only.*Could not restore package-lock\.json/,
      )
    } finally {
      blocked.mockRestore()
    }
    expect(await readFile(join(root, 'package.json'), 'utf8')).toBe(original)
  })
})
