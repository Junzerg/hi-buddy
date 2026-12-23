/** Runs the secure-space installer logic regression on a host machine; see installer-space-logic.mjs.
 *
 *  Kept separate from scripts/test-windows-installer.mjs so the upstream-maintained
 *  smoke harness carries no fork-specific wiring. Run via `pnpm run test:installer-space`,
 *  or add `--compile-only` to only compile the harness.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInstallerSpaceLogicTests } from './installer-space-logic.mjs'

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Installer space checks require Windows x64')
}
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const { getMakeNsisPath } = require('app-builder-lib/out/toolsets/windows.js')
const compiler = await getMakeNsisPath()
const outputRoot = join(appRoot, '.desktop-build', 'installer-tests')
await mkdir(outputRoot, { recursive: true })
const output = await mkdtemp(join(outputRoot, 'space-'))
try {
  const summary = await runInstallerSpaceLogicTests({ appRoot, output, compiler,
    childOptions: { env: process.env, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    run: !process.argv.includes('--compile-only') })
  if (summary) process.stdout.write(`${summary}\n`)
  await rm(output, { recursive: true, force: true })
} catch (error) {
  process.stdout.write(`Space-logic artifacts kept for inspection: ${output}\n`)
  throw error
}
