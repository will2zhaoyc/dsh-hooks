#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const errors = []

function read(relativePath) {
  try {
    return readFileSync(resolve(root, relativePath), 'utf8')
  } catch {
    errors.push(`missing ${relativePath}`)
    return ''
  }
}

function expect(condition, message) {
  if (!condition) errors.push(message)
}

function expectJson(relativePath) {
  try {
    return JSON.parse(read(relativePath))
  } catch (error) {
    errors.push(`${relativePath} is not valid JSON: ${error.message}`)
    return {}
  }
}

function expectContains(relativePath, needle, label) {
  const text = read(relativePath)
  expect(text.includes(needle), `${relativePath}: missing ${label ?? JSON.stringify(needle)}`)
}

let dirty = ''
try {
  dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim()
} catch (error) {
  errors.push(`cannot run git status: ${error.message}`)
}
if (dirty) errors.push(`working tree is not clean:\n${dirty}`)

const pkg = expectJson('package.json')
const version = pkg.version
expect(typeof version === 'string' && version.length > 0, 'package.json: missing version')

const lock = expectJson('package-lock.json')
expect(lock.version === version, `package-lock.json: version ${lock.version} != ${version}`)
expect(lock.packages?.['']?.version === version, `package-lock.json: root package version != ${version}`)

if (version) {
  const installSpec = `${pkg.name}@${version}`
  expectContains('README.md', `Current version: **${version}**`, 'current version')
  expectContains('README.md', `status-${version}-`, 'status badge')
  expectContains('README.md', installSpec, 'install version')
  expectContains('docs/zh.md', `当前版本：**${version}**`, 'current version')
  expectContains('docs/zh.md', installSpec, 'install version')
  expectContains('CHANGELOG.md', `## [${version}]`, 'changelog entry')
  expectContains('docs/TEST-MATRIX.md', `Version: \`${version}\``, 'version line')
  expectContains('docs/ISSUES.md', `Version: \`${version}\``, 'version line')
  expectContains('docs/VERIFICATION.md', `Version: \`${version}\``, 'version line')
}

for (const relativePath of [
  'README.md',
  'docs/zh.md',
  'docs/DETAIL.md',
  'docs/TEST-MATRIX.md',
  'docs/VERIFICATION.md',
  'docs/MARKETPLACE.md',
  'locale/en.json',
  'locale/zh.json',
]) {
  const text = read(relativePath)
  if (/in preparation|not yet published|准备中|尚未发布/i.test(text)) {
    errors.push(`${relativePath}: still contains an unpublished/preparation marker`)
  }
}

for (const required of [
  'assets/icon-180.png',
  'examples/toolchain/config.patch.yml',
  'examples/toolchain/release-guard.mjs',
  'scripts/check-release.mjs',
]) {
  expect(existsSync(resolve(root, required)), `missing required release file: ${required}`)
}

if (errors.length > 0) {
  console.error(`[release-check] ${version ?? 'unknown version'} failed:`)
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

console.log(`[release-check] ${version} OK`)
