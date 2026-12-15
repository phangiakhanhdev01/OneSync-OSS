import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import versionTool from '../../scripts/version.js'

it('bumps a stable version and initializes empty Markdown release notes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'onesync-version-'))
  try {
    await mkdir(join(root, 'config'))
    const json = (file, data) => writeFile(join(root, file), JSON.stringify(data))
    await json('package.json', { version: '1.0.6' })
    await json('package-lock.json', { version: '1.0.6', packages: { '': { version: '1.0.6' } } })
    await json('config/release-notes.json', { developer: 'OneSync', releases: [] })
    await writeFile(join(root, 'RELEASE_NOTES.md'), '')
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
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
