#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const env = { ...process.env }
// The desktop shell injects these for tool commands, but unit tests exercise
// defaults and must not depend on whichever shell launched them.
delete env.DSH_PROFILE
delete env.DSH_HOME

const files = [
  'test/hooks.test.mjs',
  'test/events.test.mjs',
  'test/audit.test.mjs',
  'test/client.test.mjs',
  'examples/toolchain/test/toolchain.test.mjs',
]
const result = spawnSync(process.execPath, ['--test', ...files], {
  cwd: root,
  env,
  stdio: 'inherit',
})
if (result.error) throw result.error
process.exit(result.status ?? 1)
