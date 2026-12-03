import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DESKTOP_HOST_RUNTIME_FILES, DESKTOP_PACKAGES_DIR } from '../src/core-package-set.ts'
import {
  assertDesktopHostPackageFiles,
  prepareDesktopPackageSet,
  selectDesktopPackageClosure,
  type PackedDesktopPackage,
} from '../scripts/prepare-package-set.ts'

function packed(name: string, manifest: Record<string, unknown> = {}): PackedDesktopPackage {
  return { tarball: `${name}.tgz`, manifest: { name, version: '1.0.0', ...manifest } }
}

describe('desktop package-set selection', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('does not select a packaging target when imported as a library', async () => {
    vi.stubEnv('DSH_DESKTOP_TARGET_PLATFORM', 'linux')
    vi.stubEnv('DSH_DESKTOP_TARGET_ARCH', 'x64')
    vi.resetModules()
    await expect(import('../scripts/prepare-package-set.ts')).resolves.toHaveProperty('prepareDesktopPackageSet')
  })

  it('includes only the available internal production closure', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', {
        dependencies: { '@deepseek-ai/dsh-base': '^1.0.0', external: '^2.0.0' },
        optionalDependencies: { '@deepseek-ai/platform-package': '1.0.0', '@deepseek-ai/missing-platform': '1.0.0' },
      })],
      ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host', {
        dependencies: { '@deepseek-ai/dsh': '^1.0.0' },
      })],
      ['@deepseek-ai/dsh-base', packed('@deepseek-ai/dsh-base', {
        peerDependencies: { '@deepseek-ai/cordis': '^1.0.0' },
      })],
      ['@deepseek-ai/cordis', packed('@deepseek-ai/cordis')],
      ['@deepseek-ai/platform-package', packed('@deepseek-ai/platform-package')],
      ['@deepseek-ai/unused', packed('@deepseek-ai/unused')],
    ])
    expect(selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' }).map(entry => entry.manifest.name)).toEqual([
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh',
      '@deepseek-ai/dsh-base',
      '@deepseek-ai/dsh-desktop-host',
      '@deepseek-ai/platform-package',
    ])
  })

  it.each([
    '@deepseek-ai/dsh-base', '@deepseek-ai/cordis', '@deepseek-ai/node-addon-system',
  ])('rejects required prepared package %s absent from the packed release inputs', (dependency) => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', {
        dependencies: { [dependency]: '^1.0.0' },
      })],
      ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host', {
        dependencies: { '@deepseek-ai/dsh': '^1.0.0' },
      })],
    ])
    expect(() => selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' })).toThrow(/unpacked package/u)
    expect(() => selectDesktopPackageClosure(new Map([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh')],
    ]), { platform: 'win32', arch: 'x64' })).toThrow(/omit @deepseek-ai\/dsh-desktop-host/u)
  })

  it('leaves independently published Office packages to npm resolution', () => {
    const available = new Map<string, PackedDesktopPackage>([
      ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', {
        dependencies: {
          '@deepseek-ai/libreoffice-kit': '0.0.1',
          '@deepseek-ai/libreoffice-kit-wasm': '0.0.1',
        },
      })],
      ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host')],
    ])
    expect(selectDesktopPackageClosure(available, { platform: 'win32', arch: 'x64' }).map(entry => entry.manifest.name)).toEqual([
      '@deepseek-ai/dsh', '@deepseek-ai/dsh-desktop-host',
    ])
  })

  it('requires both Desktop Host and public CLI entries', () => {
    const files = [
      'package/lib/index.js',
      'package/lib/cli.js',
    ]
    expect(() => {
      assertDesktopHostPackageFiles(files)
    }).not.toThrow()
    expect(() => {
      assertDesktopHostPackageFiles(files.slice(1))
    }).toThrow(/lib\/index\.js/u)
    expect(() => { assertDesktopHostPackageFiles(files.slice(0, 1)) }).toThrow(/lib\/cli\.js/u)
  })
})

const macProvider = '@deepseek-ai/dsh-experimental-cua-macos'
const cuaBundle = '@deepseek-ai/dsh-cua-bundle'
const targetManifests = () => new Map<string, PackedDesktopPackage>([
  ['@deepseek-ai/dsh', packed('@deepseek-ai/dsh', { dependencies: { [cuaBundle]: '1.0.0' } })],
  ['@deepseek-ai/dsh-desktop-host', packed('@deepseek-ai/dsh-desktop-host')],
  [cuaBundle, packed(cuaBundle, {
    optionalDependencies: { [macProvider]: '1.0.0' }, dependencies: { '@deepseek-ai/dsh-cua': '1.0.0' },
  })],
  ['@deepseek-ai/dsh-cua', packed('@deepseek-ai/dsh-cua')],
  [macProvider, packed(macProvider, { os: ['darwin'] })],
])

it.each([
  ['darwin', 'arm64', true], ['darwin', 'x64', true], ['win32', 'x64', false],
] as const)('selects the CUA native tarball for target %s/%s independently of the host', (platform, arch, included) => {
  const selected = selectDesktopPackageClosure(targetManifests(), { platform, arch }).map(entry => entry.manifest.name)
  expect(selected.includes(macProvider)).toBe(included)
  expect(selected).toContain('@deepseek-ai/dsh-cua')
  expect(selected).toContain(cuaBundle)
})

it.each([
  [{ cpu: ['arm64'] }, false], [{ os: ['!win32'] }, false], [{ os: ['!linux'] }, true],
  [{ os: [] }, true], [{ os: ['any'] }, true], [{ os: ['any', '!win32'] }, false],
  [{ cpu: ['x64'] }, true],
])('honors optional package platform constraints %j', (constraints, included) => {
  const packages = targetManifests()
  packages.set(macProvider, packed(macProvider, constraints))
  expect(selectDesktopPackageClosure(packages, { platform: 'win32', arch: 'x64' })
    .some(entry => entry.manifest.name === macProvider)).toBe(included)
})

it.each([{ os: 'darwin' }, { cpu: [42] }])('rejects malformed platform constraints %j', (constraints) => {
  const packages = targetManifests()
  packages.set(macProvider, packed(macProvider, constraints))
  expect(() => selectDesktopPackageClosure(packages, { platform: 'win32', arch: 'x64' })).toThrow(/has invalid/u)
})

it('copies no macOS tarball into the Windows package set', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-platform-packages-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const inputs = join(root, 'inputs')
  mkdirSync(inputs)
  for (const [name, entry] of targetManifests()) {
    const stem = name.replace('@deepseek-ai/', '')
    const folder = join(root, stem, 'package')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify(entry.manifest))
    if (name === '@deepseek-ai/dsh-desktop-host') {
      for (const file of DESKTOP_HOST_RUNTIME_FILES) {
        mkdirSync(join(folder, file, '..'), { recursive: true })
        writeFileSync(join(folder, file), '')
      }
    }
    execFileSync('tar', ['-czf', join(inputs, `${stem}.tgz`), '-C', join(folder, '..'), 'package'])
  }
  const output = join(root, 'output')
  prepareDesktopPackageSet([inputs], output, { platform: 'win32', arch: 'x64' })
  expect(readdirSync(join(output, DESKTOP_PACKAGES_DIR))).not.toContain('dsh-experimental-cua-macos.tgz')
  prepareDesktopPackageSet([inputs], output, { platform: 'darwin', arch: 'arm64' })
  expect(readFileSync(join(output, DESKTOP_PACKAGES_DIR, 'dsh-experimental-cua-macos.tgz')))
    .toEqual(readFileSync(join(inputs, 'dsh-experimental-cua-macos.tgz')))
})

it('keeps built-in archive package names unique and matches the host dependency pins', () => {
  const directory = join(import.meta.dirname, '../../../haiercash/builtin-plugins')
  const archives = new Map<string, string>()
  for (const file of readdirSync(directory).filter(file => file.endsWith('.tgz'))) {
    const manifest = JSON.parse(execFileSync('tar', ['-xOzf', join(directory, file), 'package/package.json'], {
      encoding: 'utf8',
    })) as { name: string }
    expect(archives.has(manifest.name), `duplicate packed package ${manifest.name}`).toBe(false)
    archives.set(manifest.name, file)
  }
  const host = JSON.parse(readFileSync(join(import.meta.dirname, '../../../packages/bundle/web-app/package.json'), 'utf8')) as {
    dependencies: Record<string, string>
  }
  const pinned = Object.entries(host.dependencies).filter(([, specifier]) =>
    specifier.startsWith('file:../../../haiercash/builtin-plugins/'))
  expect(pinned).toHaveLength(4)
  for (const [name, specifier] of pinned) expect(archives.get(name)).toBe(basename(specifier))
})

it('ships the document-library workspace client in its built-in archive', () => {
  const directory = join(import.meta.dirname, '../../../haiercash/builtin-plugins')
  const source = join(directory, 'hi-buddy-doclib-kit')
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as { version: string }
  const archived = execFileSync('tar', [
    '-xOzf', join(directory, `local-dsh-plugin-doclib-${manifest.version}.tgz`), 'package/client.js',
  ])
  expect(archived).toEqual(readFileSync(join(source, 'client.js')))
})

it('makes the bundled Agent browser write to the desktop cast worker state directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-browser-cdp-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const archive = join(import.meta.dirname, '../../../haiercash/builtin-plugins/dsh-browser-cdp-1.21.5-hibuddy.1.tgz')
  const paths = execFileSync('tar', ['-xOzf', archive, 'package/runtime/ego-linux/src/paths.mjs'])
  const moduleUrl = `data:text/javascript;base64,${paths.toString('base64')}`
  const stateDir = join(root, 'agent-browser', 'ego-lite-linux')
  const browserFile = execFileSync(process.execPath, [
    '--input-type=module', '--eval', `import { BROWSER_STATE_FILE } from '${moduleUrl}'; console.log(BROWSER_STATE_FILE)`,
  ], { encoding: 'utf8', env: { ...process.env, EGO_LINUX_STATE_DIR: stateDir } })
  expect(browserFile.trim()).toBe(join(stateDir, 'browser.json'))
})

it.each([
  ['dsh-browser-cdp', '1.21.5-hibuddy.1'],
  ['hi-buddy-claude-kit', '0.1.0-alpha.20'],
  ['hi-buddy-session-pool-kit', '0.2.2'],
  ['hi-buddy-glossary-kit', '0.3.0-rc.2'],
  ['local-dsh-plugin-doclib', '0.1.1'],
])('ships %s and resolves its dependencies from the local package set', (name, version) => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-kit-packages-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const inputs = join(root, 'inputs')
  mkdirSync(inputs)
  const kitPath = join(import.meta.dirname, `../../../haiercash/builtin-plugins/${name}-${version}.tgz`)
  const kit = JSON.parse(execFileSync('tar', ['-xOzf', kitPath, 'package/package.json'], { encoding: 'utf8' })) as {
    name: string
    dependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
  }
  const manifests: Record<string, Record<string, unknown>> = {
    '@deepseek-ai/dsh': { dependencies: { [kit.name]: version } },
    '@deepseek-ai/dsh-desktop-host': {},
    ...Object.fromEntries(Object.keys({ ...kit.dependencies, ...kit.peerDependencies }).map(name => [name, {}])),
  }
  for (const [name, fields] of Object.entries(manifests)) {
    const stem = name.replace('@deepseek-ai/', '').replace(/^@/u, '').replace('/', '-')
    const folder = join(root, stem, 'package')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name, version: '0.2.2-rc.1', ...fields }))
    if (name === '@deepseek-ai/dsh-desktop-host') {
      for (const file of DESKTOP_HOST_RUNTIME_FILES) {
        mkdirSync(join(folder, file, '..'), { recursive: true })
        writeFileSync(join(folder, file), '')
      }
    }
    execFileSync('tar', ['-czf', join(inputs, `${stem}.tgz`), '-C', join(folder, '..'), 'package'])
  }
  const output = join(root, 'output')
  for (const target of [{ platform: 'win32', arch: 'x64' }, { platform: 'darwin', arch: 'arm64' }] as const) {
    prepareDesktopPackageSet([inputs], output, target)
    expect(readFileSync(join(output, DESKTOP_PACKAGES_DIR, `${name}-${version}.tgz`)))
      .toEqual(readFileSync(kitPath))
  }
})
