import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('npm includes the DSH entry point, patch, and localized catalog metadata', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: root }))
  const paths = new Set(pack.files.map(file => file.path))
  assert.equal(pack.name, manifest.name)
  for (const file of [manifest.exports['.'], manifest.dsh.bundle.patch, './locale/zh.json', './locale/en.json']) {
    assert.ok(paths.has(file.slice(2)), `Missing from npm package: ${file}`)
  }
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /^\s+name: dsh-deck-phone$/m)

  for (const [language, title] of [['zh', '手机控制'], ['en', 'Phone control']]) {
    const locale = JSON.parse(readFileSync(new URL(`../locale/${language}.json`, import.meta.url), 'utf8'))
    assert.equal(locale.meta.title, title)
    assert.ok(locale.meta.description)
  }
})
