// @vitest-environment node
import { expect, it } from 'vitest'
import notices from './generate-third-party-notices.cjs'

const { attribution, formatThirdPartyNotices } = notices
const dependency = {
  ecosystem: 'npm',
  name: 'sample-package',
  version: '1.2.3',
  license: 'MIT',
  authors: 'Studio & Co',
  repository: 'https://example.org/sample',
  documents: [],
}

it('preserves normal version, license and source formatting', () => {
  expect(formatThirdPartyNotices([dependency])).toContain(
    '| `sample-package` | `1.2.3` | `MIT` | Studio &amp; Co | <https://example.org/sample> |',
  )
})

it('renders Markdown delimiters and angle brackets in attribution as plain text', () => {
  const output = formatThirdPartyNotices([
    { ...dependency, authors: String.raw`Studio\Tools | Team <Design> [Docs]` },
  ])

  expect(output).toContain('Studio&#92;Tools &#124; Team &lt;Design&gt; &#91;Docs&#93;')
})

it('preserves a literal code-fence line inside a license document', () => {
  const output = formatThirdPartyNotices([
    { ...dependency, documents: [{ name: 'LICENSE', content: 'License text\n````\nEnd.\n' }] },
  ])

  expect(output).toContain('\n`````text\nLicense text\n````\nEnd.\n`````\n')
})

it('redacts contact tokens without dropping angle-bracketed attribution text', () => {
  const authors = attribution([
    'Studio <Design> <  contact@example.org  >',
    'Docs team địa@example.net',
    '<billing@example.com>',
  ])

  expect(authors).toBe('Studio <Design>; Docs team')
  const output = formatThirdPartyNotices([{ ...dependency, authors }])
  expect(output).toContain('Studio &lt;Design&gt;; Docs team')
  expect(output).not.toContain('@example.')
})
