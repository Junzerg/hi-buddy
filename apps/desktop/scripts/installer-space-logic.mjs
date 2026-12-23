/** Compiles a harness against the real installer space logic and exercises it with synthetic inputs.
 *
 *  The harness `!include`s `installer/path.nsh` and `installer/space.nsh`, so everything here tests
 *  the code the real installer runs. What it can cover: candidate-list normalization, the install-block
 *  decision matrix, the preflight chain (including the stale-registration bypass regression), and the
 *  managed-drive default rewrite including /D= handling (the harness pre-sets the space-state variables,
 *  which the real environment normally fills). What it cannot cover on a host machine: real volume
 *  labels, the WMI query itself, and end-to-end silent rejection inside a secure space — those stay on
 *  the in-space manual checklist. Conversely, on a secure-space host (diskpath_setting.txt present
 *  and a fixed drive label ends with the space suffix) the resolve and preflight stages are skipped
 *  by default; DSH_INSTALLER_SPACE_TEST_MODE=force runs them for in-space diagnostics. When the
 *  agent file is present but the label probe fails or returns nothing, the same stages are skipped
 *  conservatively as "space detection unavailable" — such a host may be inside the space with the
 *  probe unable to see it. The space strings are extracted from space.nsh so the expectations
 *  follow the shipped texts, and the registry key is derived from the unique output directory so
 *  concurrent runs cannot interfere.
 */
import { execFile } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'

const execute = promisify(execFile)

function parseState(text) {
  const state = {}
  for (const line of text.split(/\r?\n/)) {
    const match = /^(\w+)=\[(.*)\]$/u.exec(line)
    if (match) state[match[1]] = match[2]
  }
  return state
}

async function nsisResourcesPluginDir(nsisDir) {
  // The cache unpacks to <cache>/nsis-resources-<version>/<unpacked>/plugins/x86-unicode, and
  // <unpacked> is sometimes nested directly under <cache> instead of the version directory.
  // Every version directory is probed so a stale sibling cannot break the lookup.
  const cacheRoot = dirname(dirname(nsisDir))
  const resourceNames = (await readdir(cacheRoot)).filter(name => name.startsWith('nsis-resources-'))
  const candidates = []
  for (const resourceName of resourceNames) {
    const versionDir = join(cacheRoot, resourceName)
    let nested = []
    try {
      nested = (await readdir(versionDir))
        .filter(name => name.startsWith('nsis-resources-')).map(name => join(versionDir, name))
    } catch {
      // A stale sibling that is a file or unreadable cannot break the lookup; the probe
      // loop below still tries versionDir itself and moves on when it is not a plugin root.
    }
    candidates.push(versionDir, ...nested)
  }
  for (const candidate of candidates) {
    const pluginDir = join(candidate, 'plugins', 'x86-unicode')
    if (await readFile(join(pluginDir, 'StdUtils.dll')).then(() => true, () => false)) return pluginDir
  }
  throw new Error(`StdUtils.dll not found in the electron-builder nsis-resources cache: ${candidates.join(', ')}`)
}

export async function runInstallerSpaceLogicTests({ appRoot, output, compiler, childOptions, run }) {
  const require = createRequire(import.meta.url)
  const templatesDir = join(dirname(require.resolve('app-builder-lib/package.json')), 'templates', 'nsis')
  const nsisDir = compiler.env?.NSISDIR ?? dirname(dirname(compiler.path))
  const pluginDir = await nsisResourcesPluginDir(nsisDir)

  // Mirror the installer's two detection gates (DCubeAgent diskpath_setting.txt present AND a
  // fixed drive whose volume label ends with the space suffix): a host with the agent installed
  // but no active space must keep running the full suite, while a genuine in-space host cannot
  // trust the environment-dependent fixtures — `resolve` runs real detection (the machine then
  // reports being inside the space), and `preflight` hits the real writability/disk-space probes,
  // which behave differently when the checkout sits on a captured drive. Those stages are skipped
  // with an explicit reason by default; DSH_INSTALLER_SPACE_TEST_MODE=force overrides for in-space
  // diagnostic runs. Labels come back base64-encoded so console codepages cannot garble the
  // Chinese suffix. The file check uses stat so an existing but unreadable file still counts,
  // matching the installer's FileExists gate. The label probe uses System.IO.DriveInfo rather
  // than Get-Volume because Get-Volume answers through CIM, and the unsandboxed WMI service
  // reports the host view where the space suffix is invisible (confirmed in-space 2026-12-23);
  // DriveInfo reads labels via in-process kernel32, the same view the installer probes. An empty
  // probe result on an agent-bearing host counts as "space detection unavailable" and skips the
  // same stages instead of running them.
  const diskpathSetting = join(process.env.PROGRAMDATA ?? '', 'DCubeAgent', 'Config', 'diskpath_setting.txt')
  const spaceSuffix = '本地空间'
  const [settingExists, labelProbe] = await Promise.all([
    // stat, not readFile: an existing but unreadable file must still count, matching the
    // installer's FileExists gate.
    stat(diskpathSetting).then(() => true, () => false),
    execute('powershell.exe', ['-NoProfile', '-Command',
      "$ErrorActionPreference='SilentlyContinue';([IO.DriveInfo]::GetDrives() | " +
      "Where-Object {$_.DriveType -eq 'Fixed' -and $_.IsReady} | " +
      'ForEach-Object {[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("$($_.Name.Substring(0,1)):$($_.VolumeLabel)"))}) -join \',\''],
      childOptions).then(result => result.stdout.trim(), () => ''),
  ])
  // Three states: "outside" runs the full suite, "inside" (a label matched) and "unknown"
  // (the agent file is present but the probe failed or returned nothing — this host may be
  // inside the space with the probe unable to see it) skip the environment-dependent stages.
  const labelMatched = labelProbe.split(',').filter(Boolean).some(entry => {
    const separator = Buffer.from(entry, 'base64').toString('utf8').indexOf(':')
    if (separator < 0) return false
    const label = Buffer.from(entry, 'base64').toString('utf8').slice(separator + 1)
    return label.length >= 4 && label.endsWith(spaceSuffix)
  })
  const spaceState = !settingExists ? 'outside'
    : labelProbe === '' ? 'unknown'
    : labelMatched ? 'inside' : 'outside'
  const forced = process.env.DSH_INSTALLER_SPACE_TEST_MODE === 'force'

  const testDir = join(output, 'space-logic')
  await mkdir(testDir, { recursive: true })
  const source = join(testDir, 'space-logic.nsi')
  const harness = join(testDir, 'space-logic-test.exe')
  const stateFile = join(testDir, 'state.txt')
  const registrySubkey = `Software\\DSHSpaceLogicTest-${basename(output)}`
  const spaceString = (source, name) => {
    const match = new RegExp(`^LangString ${name} \\$\\{LANG_ENGLISH\\} "(.*)"$`, 'mu').exec(source)
    if (!match) throw new Error(`Missing LangString ${name} (LANG_ENGLISH) in installer/space.nsh`)
    return match[1]
  }
  const spaceSource = await readFile(join(appRoot, 'installer', 'space.nsh'), 'utf8')
  const spaceSetMessage = spaceString(spaceSource, 'INSTALLER_PATH_IN_SPACE_SET')
  const spaceDriveMessage = spaceString(spaceSource, 'INSTALLER_PATH_IN_SPACE_DRIVE')
  const spaceTailMessage = spaceString(spaceSource, 'INSTALLER_PATH_IN_SPACE_DRIVE_TAIL')
  // The harness itself defaults to English, so the English strings are the runtime expectations.
  const driveMissMessage = (letter) => `${spaceDriveMessage} ${letter}${spaceTailMessage}`
  // The predefined executable filename doubles as the file the genuine-update fixture creates.
  const appExecutable = 'SpaceLogicTest.exe'
  // The defines come before multiUser.nsh so its /ifndef guards keep APP_GUID out of the harness.
  await writeFile(source, `Unicode true
RequestExecutionLevel user
ManifestDPIAware true
!addincludedir "${templatesDir}"
!addincludedir "${join(templatesDir, 'include')}"
!addplugindir /x86-unicode "${pluginDir}"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "StdUtils.nsh"
; Without a MUI language load the harness has no LANG_* constants, so the
; language-guarded LangStrings would compile to nothing; 1033 is the harness's
; active language, matching the English expectations extracted from space.nsh.
!define LANG_ENGLISH 1033
!define INSTALL_REGISTRY_KEY "${registrySubkey}"
!define APP_FILENAME "SpaceLogicTest"
!define APP_EXECUTABLE_FILENAME "${appExecutable}"
!define LEGACY_APP_EXECUTABLE_FILENAME "LegacySpaceLogicTest.exe"
!define APP_64_UNPACKED_SIZE 1024
!include "${templatesDir}\\multiUser.nsh"
!include "${join(appRoot, 'installer', 'path.nsh')}"
!include "${join(appRoot, 'installer', 'space.nsh')}"
LangString INSTALLER_PATH_INVALID \${LANG_ENGLISH} "invalid"
LangString INSTALLER_PATH_OWNERSHIP \${LANG_ENGLISH} "ownership"
LangString INSTALLER_PATH_WRITABLE \${LANG_ENGLISH} "writable"
LangString INSTALLER_DISK_SPACE \${LANG_ENGLISH} "disk-space"
OutFile "${harness}"
SilentInstall silent
Var TestStage
Var TestStateFile
Section
  InitPluginsDir
  ReadEnvStr $TestStage DSH_TEST_STAGE
  ReadEnvStr $TestStateFile DSH_TEST_STATE_FILE
  ReadEnvStr $InstallerInSpace DSH_TEST_IN_SPACE
  ReadEnvStr $InstallerSpaceDrive DSH_TEST_SPACE_DRIVE
  ReadEnvStr $InstallerPath DSH_TEST_PATH
  ReadEnvStr $0 DSH_TEST_INPUT
  \${If} $TestStage == "normalize"
    Call InstallerNormalizeManagedDrives
  \${ElseIf} $TestStage == "check"
    Call InstallerCheckManagedSpaceInstall
  \${ElseIf} $TestStage == "select"
    Call InstallerSelectManagedDrive
  \${ElseIf} $TestStage == "preflight"
    Call InstallerPreflight
  \${ElseIf} $TestStage == "resolve"
    Call InstallerResolveSecureSpace
  \${EndIf}
  FileOpen $1 $TestStateFile w
  FileWrite $1 "error=[$InstallerError]$\\r$\\npath=[$InstallerPath]$\\r$\\nspace=[$InstallerSpaceDrive]$\\r$\\nin=[$InstallerInSpace]$\\r$\\ninput=[$0]$\\r$\\n"
  FileClose $1
SectionEnd
`, 'utf8')
  await execute(compiler.path, ['/V2', source], { ...childOptions, env: { ...childOptions.env, ...compiler.env } })
  if (!run) return undefined

  // A real registered installation for the genuine-update preflight scenario; its drive letter
  // doubles as the synthetic managed-drive candidate so the letter comparison passes. The
  // scenario needs InstallerValidatePath to accept the fixture path, which demands a drive-letter
  // path on a local fixed drive; a UNC checkout would otherwise fail the scenario with a
  // misleading "invalid" path verdict instead of this explanation.
  if (!/^[A-Za-z]:\\/u.test(testDir)) {
    throw new Error(`Space-logic fixture scenarios require the repository checkout on a local fixed drive (drive-letter path), saw ${testDir}`)
  }
  const fixtureRegistered = join(testDir, 'fixture', 'registered')
  const fixtureDrive = testDir.slice(0, 2)
  await mkdir(join(fixtureRegistered), { recursive: true })
  await writeFile(join(fixtureRegistered, appExecutable), 'fixture')

  const scenarios = [
    // Candidate-list normalization: valid "X:" chains pass, malformed shapes become "".
    { name: 'normalize keeps a single pair', stage: 'normalize', input: 'O:', expect: { input: 'O:' } },
    { name: 'normalize keeps a chain', stage: 'normalize', input: 'O:Q:P:', expect: { input: 'O:Q:P:' } },
    { name: 'normalize keeps an empty result', stage: 'normalize', input: '', expect: { input: '' } },
    { name: 'normalize rejects a missing colon', stage: 'normalize', input: 'OQ', expect: { input: '' } },
    { name: 'normalize rejects an odd length', stage: 'normalize', input: 'O:Q', expect: { input: '' } },
    { name: 'normalize rejects a broken pair', stage: 'normalize', input: 'O:xx', expect: { input: '' } },
    // Install-block decision matrix over the cached space state.
    { name: 'check ignores hosts outside the space', stage: 'check', inSpace: '', spaceDrive: 'O:', path: 'C:\\app', expect: { error: '' } },
    { name: 'check blocks unidentified managed drives', stage: 'check', inSpace: '1', spaceDrive: '', path: 'O:\\app', expect: { error: spaceSetMessage } },
    { name: 'check names the managed drive on a miss', stage: 'check', inSpace: '1', spaceDrive: 'O:', path: 'C:\\app', expect: { error: driveMissMessage('O') } },
    { name: 'check allows the managed drive', stage: 'check', inSpace: '1', spaceDrive: 'O:', path: 'O:\\app', expect: { error: '' } },
    { name: 'check allows any listed managed drive', stage: 'check', inSpace: '1', spaceDrive: 'O:P:', path: 'P:\\app', expect: { error: '' } },
    { name: 'check blocks misses against multiple candidates', stage: 'check', inSpace: '1', spaceDrive: 'O:P:', path: 'C:\\app', expect: { error: spaceSetMessage } },
    { name: 'check matches drive letters case-insensitively', stage: 'check', inSpace: '1', spaceDrive: 'o:', path: 'O:\\app', expect: { error: '' } },
    // Default rewrite: explicit /D= always wins; registrations on the managed drive keep
    // their path, registrations anywhere else are untrusted and still get rewritten.
    { name: 'select defaults fresh installs onto the managed drive', stage: 'select', inSpace: '1', spaceDrive: 'O:',
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { path: 'O:\\Programs\\SpaceLogicTest' } },
    { name: 'select honors an explicit /D=', stage: 'select', inSpace: '1', spaceDrive: 'O:', arguments: ['/D=D:\\Custom\\App'],
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest' } },
    { name: 'select honors a lowercase /d=', stage: 'select', inSpace: '1', spaceDrive: 'O:', arguments: ['/d=D:\\Custom\\App'],
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest' } },
    { name: 'select honors /D= among other arguments', stage: 'select', inSpace: '1', spaceDrive: 'O:', arguments: ['/S', '/D=D:\\Custom\\App'],
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest' } },
    { name: 'select keeps registrations on the managed drive', stage: 'select', inSpace: '1', spaceDrive: 'O:', registry: 'O:\\Programs\\SpaceLogicTest',
      path: 'C:\\default', expect: { path: 'C:\\default' } },
    { name: 'select rewrites registrations off the managed drive', stage: 'select', inSpace: '1', spaceDrive: 'O:',
      registry: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest',
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { path: 'O:\\Programs\\SpaceLogicTest' } },
    { name: 'select leaves hosts outside the space alone', stage: 'select', inSpace: '', spaceDrive: 'O:',
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest' } },
    { name: 'select leaves unidentified managed drives alone', stage: 'select', inSpace: '1', spaceDrive: '',
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest' } },
    // The full preflight chain, including the stale-registration bypass regression: a
    // registration off the managed drive is blocked even when the target matches it,
    // while a genuine registered update on the managed drive passes.
    { name: 'preflight blocks a stale registration off the managed drive', stage: 'preflight', inSpace: '1', spaceDrive: 'O:',
      registry: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest',
      path: 'C:\\Users\\u\\AppData\\Local\\Programs\\SpaceLogicTest', expect: { error: driveMissMessage('O') } },
    { name: 'preflight passes a genuine registered update on the managed drive', stage: 'preflight',
      inSpace: '1', spaceDrive: fixtureDrive, registry: fixtureRegistered, path: fixtureRegistered, expect: { error: '' } },
    { name: 'preflight passes a genuine registered update outside the space', stage: 'preflight',
      inSpace: '', registry: fixtureRegistered, path: fixtureRegistered, expect: { error: '' } },
    // Detection on a host machine without the space stays inert. On a secure-space host
    // this scenario (and every preflight one) is skipped by default; see the spaceState note.
    { name: 'resolve stays inert outside the space', stage: 'resolve', expect: { in: '', space: '', error: '' } },
  ]

  try {
    let passed = 0
    const skipped = []
    for (const scenario of scenarios) {
      if (spaceState !== 'outside' && !forced && (scenario.stage === 'resolve' || scenario.stage === 'preflight')) {
        skipped.push(`${scenario.name} (${spaceState === 'inside' ? 'secure-space host' : 'space detection unavailable'})`)
        continue
      }
      await execute('reg.exe', ['delete', `HKCU\\${registrySubkey}`, '/f'], childOptions).catch(() => {})
      if (scenario.registry) {
        await execute('reg.exe', ['add', `HKCU\\${registrySubkey}`, '/v', 'InstallLocation', '/t', 'REG_SZ', '/d', scenario.registry, '/f'], childOptions)
      }
      await rm(stateFile, { force: true })
      await execute(harness, scenario.arguments ?? [], { ...childOptions, env: {
        ...childOptions.env,
        DSH_TEST_STAGE: scenario.stage,
        DSH_TEST_STATE_FILE: stateFile,
        DSH_TEST_IN_SPACE: scenario.inSpace ?? '',
        DSH_TEST_SPACE_DRIVE: scenario.spaceDrive ?? '',
        DSH_TEST_PATH: scenario.path ?? '',
        DSH_TEST_INPUT: scenario.input ?? '',
      } })
      const observed = parseState(await readFile(stateFile, 'utf8'))
      // Only `error` is asserted for every scenario; the check stage legitimately
      // clobbers the $0-$3 input echo, so unlisted fields stay unasserted.
      const expected = { error: '', path: scenario.path ?? '', space: scenario.spaceDrive ?? '', in: scenario.inSpace ?? '', ...scenario.expect }
      for (const field of Object.keys(expected)) {
        if (field === 'input' && !(field in scenario.expect)) continue
        if (observed[field] !== expected[field]) {
          throw new Error(`Space-logic scenario "${scenario.name}" expected ${field}=${JSON.stringify(expected[field])} but saw ${JSON.stringify(observed[field])} (full state: ${JSON.stringify(observed)})`)
        }
      }
      passed += 1
    }
    const skippedNote = skipped.length > 0
      ? `; skipped (set DSH_INSTALLER_SPACE_TEST_MODE=force to run anyway): ${skipped.join(', ')}`
      : ''
    return `Space-logic scenarios passed: ${passed}${skippedNote}`
  } finally {
    await execute('reg.exe', ['delete', `HKCU\\${registrySubkey}`, '/f'], childOptions).catch(() => {})
    await rm(join(testDir, 'fixture'), { recursive: true, force: true })
  }
}
