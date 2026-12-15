// @vitest-environment node

import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'vitest'
import path from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (file) => readFileSync(path.join(root, file), 'utf8')

test('desktop and LAN use the Radix Rhea preset without Fluent source or runtime dependencies', () => {
  assert.ok(readdirSync(root).includes('components.json'), 'shadcn preset is initialized')
  const config = JSON.parse(read('components.json'))
  assert.equal(config.style, 'radix-rhea')
  assert.equal(config.iconLibrary, 'lucide')
  assert.match(read(config.tailwind.css), /Inter Variable/)
  const { dependencies } = JSON.parse(read('package.json'))
  assert.ok(!Object.keys(dependencies).some((name) => name.startsWith('@fluentui/')))
  for (const entry of ['src/main.tsx', 'src/remote/main.tsx']) {
    assert.match(read(entry), /index\.css/)
  }
  for (const file of readdirSync(path.join(root, 'src'), { recursive: true })) {
    if (/\.(tsx?|css)$/.test(file))
      assert.doesNotMatch(read(path.join('src', file)), /@fluentui\/|\.fui-/, file)
  }
})

test('app styles use Tailwind utilities and preset semantic colors in both renderers', () => {
  const files = [
    'src/App.css',
    'src/remote/remote.css',
    'src/layout-tokens.css',
    'src/components/PasswordInput.css',
    'src/components/TableActionPanel.css',
    'src/components/primitives/primitives.css',
  ]
  for (const file of files) {
    const css = read(file)
    assert.match(css, /@apply\s/, file)
    assert.doesNotMatch(
      css,
      /(?:^|[;{])\s*(?:background(?:-color)?|color|font-size|border-radius|display|gap|box-shadow)\s*:/m,
      file,
    )
    assert.doesNotMatch(
      css,
      /var\(--(?:surface-(?:canvas|raised|recessed)|line-subtle|text-secondary)\)/,
      file,
    )
  }
})

test('product styles use the shared Tailwind type and radius scales without Fluent aliases', () => {
  for (const file of [
    'src/App.css',
    'src/remote/remote.css',
    'src/components/primitives/primitives.css',
    'src/components/TableActionPanel.css',
  ]) {
    const css = read(file)
    assert.doesNotMatch(css, /--(?:colorNeutralStroke2|lineHeightBase100)\b/, file)
    assert.doesNotMatch(css, /\[(?:font-size:-?[\d.]|border-radius:[\d.]+px)/, file)
  }
  assert.doesNotMatch(
    read('src/remote/remote.css').match(/:root\s*\{[^}]+\}/)[0],
    /\btext-(?:xs|sm|base|lg|xl|caption)\b/,
  )
  assert.doesNotMatch(read('index.html'), /name=["']theme-color["'][^>]+#[a-f\d]+/i)
})

test('layout uses Tailwind spacing without a second product spacing scale', () => {
  for (const entry of readdirSync(path.join(root, 'src'), { recursive: true })) {
    if (
      !/\.(?:tsx|css)$/.test(entry) ||
      entry.split(path.sep).slice(0, 2).join('/') === 'components/ui'
    )
      continue
    const source = read(path.join('src', entry))
    assert.ok(!source.includes('--layout-space-'), entry)
    assert.doesNotMatch(source, /\b(?:gap(?:-[xy])?|p[xysetbrl]?)-\[\d+px\]/, entry)
  }
  const shared = read('src/components/primitives/primitives.css')
  assert.doesNotMatch(shared, /\[data-slot=field-label\]\s*\{/)
})
