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

// DSH 的插件兼容性门禁只认 engines.dsh 和 @deepseek-ai/dsh* peer 范围：范围没盖住当前
// 运行时，插件行会在启动预检里被强制 disable（插件页里表现为「启用不了」）。
// 0.1.2 的 `^0.2.2` 把 DSH 0.3.x 挡在外面，这里防止再退回只认 0.2 的范围。
test('peer 范围覆盖 DSH 0.2 与 0.3', () => {
  const range = manifest.peerDependencies['@deepseek-ai/dsh-mcp-client']
  assert.equal(range, '>=0.2.2-rc.5 <0.4.0')
})
