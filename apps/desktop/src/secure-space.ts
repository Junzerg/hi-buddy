/**
 * DataCloak secure-space (DACS) detection for the packaged Windows Desktop.
 *
 * Detection contract shared with apps/desktop/installer/space.nsh
 * (InstallerResolveSecureSpace) and apps/desktop/scripts/installer-space-logic.mjs:
 * - Gate 1: %PROGRAMDATA%\DCubeAgent\Config\diskpath_setting.txt exists (existence only).
 * - Gate 2: a fixed drive (kernel32 GetDriveTypeW == 3) reports a volume label ending with
 *   "本地空间" (U+672C U+5730 U+7A7A U+95F4), read with GetVolumeInformationW and compared
 *   without trimming.
 * - Drive identity reads stay in-process through kernel32; never use WMI/CIM, whose
 *   unsandboxed service reports the host view inside the space (confirmed in-space 2026-12-23).
 * - Fail closed: when the agent setting exists but detection cannot run (missing PROGRAMDATA,
 *   inaccessible setting path, koffi/kernel32 load or call failure, no readable fixed drive),
 *   the probe resolves true so the default workspace stays on the managed drive.
 */

import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'

/** Relative path of the DACS agent setting under %PROGRAMDATA% (space.nsh:58-59). */
export const SECURE_SPACE_SETTING_PATH = 'DCubeAgent\\Config\\diskpath_setting.txt'
/** Fixed-drive volume-label suffix identifying the secure space (space.nsh:74, as code points). */
export const SECURE_SPACE_LABEL_SUFFIX = '\u672c\u5730\u7a7a\u95f4'

const DRIVE_TYPE_FIXED = 3
const FIRST_DRIVE_LETTER = 0x43
const LAST_DRIVE_LETTER = 0x5a
const VOLUME_LABEL_CAPACITY = 33
const PROGRAM_DATA_DIRECTORY = 'ProgramData'

/** Minimal kernel32 drive bindings used by the probe. */
export interface SecureSpaceDriveApi {
  getDriveTypeW(root: string): number
  getVolumeInformationW(root: string, label: Buffer): number
}

/** Inputs and test seams for the secure-space probe. */
export interface SecureSpaceProbeOptions {
  readonly packaged: boolean
  readonly platform: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly statPath?: (path: string) => Promise<unknown>
  readonly loadDriveApi?: () => Promise<SecureSpaceDriveApi>
  readonly warn?: (message: string, error?: unknown) => void
}

type ProbeFailureStage = 'kernel32-load' | 'kernel32-call'

class SecureSpaceProbeError extends Error {
  constructor(readonly stage: ProbeFailureStage, readonly detail: unknown) {
    super(`secure-space ${stage} failed`)
    this.name = 'SecureSpaceProbeError'
  }
}

/**
 * Resolve whether the packaged Windows Desktop runs inside the DataCloak secure space.
 * Never rejects: every failure is reported through `warn` and fails closed to true.
 * @param options - packaged/platform gates, environment, and test seams.
 * @returns true when the default workspace should use the install-directory sibling.
 */
export async function probeSecureSpace(options: SecureSpaceProbeOptions): Promise<boolean> {
  const warn = options.warn ?? ((message: string, error?: unknown): void => {
    console.warn(`desktop secure space: ${message}`, error)
  })
  try {
    if (!options.packaged || options.platform !== 'win32') return false
    const programData = resolveProgramData(options.env ?? process.env)
    if (programData === undefined) {
      report(warn, 'cannot resolve %PROGRAMDATA%; assuming inside the secure space')
      return true
    }
    const settingPath = win32.join(programData, SECURE_SPACE_SETTING_PATH)
    try {
      await (options.statPath ?? stat)(settingPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') return false
      report(warn, `cannot access ${settingPath}; assuming inside the secure space`, error)
      return true
    }
    let probe: FixedDriveProbe
    try {
      probe = await readFixedDriveLabels(options.loadDriveApi ?? loadKernel32DriveApi)
    } catch (error) {
      if (error instanceof SecureSpaceProbeError && error.stage === 'kernel32-load') {
        report(warn, 'failed to load koffi or kernel32; assuming inside the secure space', error.detail)
      } else {
        const detail = error instanceof SecureSpaceProbeError ? error.detail : error
        report(warn, 'failed to query kernel32 drive labels; assuming inside the secure space', detail)
      }
      return true
    }
    if (probe.readableFixedDrives === 0) {
      report(warn, 'no readable fixed drive found; assuming inside the secure space')
      return true
    }
    return probe.labels.some(matchesSecureSpaceLabel)
  } catch (error) {
    report(warn, 'probe failed unexpectedly; assuming inside the secure space', error)
    return true
  }
}

interface FixedDriveProbe {
  readonly labels: readonly string[]
  readonly readableFixedDrives: number
}

function resolveProgramData(env: NodeJS.ProcessEnv): string | undefined {
  const systemDrive = env.SystemDrive
  const candidates = [
    env.PROGRAMDATA,
    systemDrive === undefined || systemDrive.length === 0 ? undefined : `${systemDrive}\\${PROGRAM_DATA_DIRECTORY}`,
  ]
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate.length > 0 && win32.isAbsolute(candidate)) return candidate
  }
  return undefined
}

async function readFixedDriveLabels(loadDriveApi: () => Promise<SecureSpaceDriveApi>): Promise<FixedDriveProbe> {
  let api: SecureSpaceDriveApi
  try {
    api = await loadDriveApi()
  } catch (error) {
    throw new SecureSpaceProbeError('kernel32-load', error)
  }
  const labels: string[] = []
  let readableFixedDrives = 0
  try {
    for (let code = FIRST_DRIVE_LETTER; code <= LAST_DRIVE_LETTER; code += 1) {
      const root = `${String.fromCharCode(code)}:\\`
      if (api.getDriveTypeW(root) !== DRIVE_TYPE_FIXED) continue
      const label = Buffer.alloc(VOLUME_LABEL_CAPACITY * 2)
      if (api.getVolumeInformationW(root, label) === 0) continue
      readableFixedDrives += 1
      labels.push(decodeVolumeLabel(label))
    }
  } catch (error) {
    throw new SecureSpaceProbeError('kernel32-call', error)
  }
  return { labels, readableFixedDrives }
}

function decodeVolumeLabel(buffer: Buffer): string {
  let length = 0
  while (length < VOLUME_LABEL_CAPACITY && buffer.readUInt16LE(length * 2) !== 0) length += 1
  return buffer.toString('utf16le', 0, length * 2)
}

function matchesSecureSpaceLabel(label: string): boolean {
  return label.length >= SECURE_SPACE_LABEL_SUFFIX.length && label.endsWith(SECURE_SPACE_LABEL_SUFFIX)
}

async function loadKernel32DriveApi(): Promise<SecureSpaceDriveApi> {
  const { default: koffi } = await import('koffi')
  const kernel32 = koffi.load('kernel32.dll')
  const getDriveTypeW = kernel32.func('uint __stdcall GetDriveTypeW(const char16_t *root)') as (root: string) => number
  const getVolumeInformationW = kernel32.func(
    'int __stdcall GetVolumeInformationW(const char16_t *root, _Out_ uint16_t *label, uint32_t labelSize, void *serial, void *maxComponent, void *flags, void *fileSystemName, uint32_t fileSystemNameSize)',
  ) as (
    root: string, label: Buffer, labelSize: number, serial: unknown, maxComponent: unknown,
    flags: unknown, fileSystemName: unknown, fileSystemNameSize: number,
  ) => number
  return {
    getDriveTypeW: root => getDriveTypeW(root),
    getVolumeInformationW: (root, label) =>
      getVolumeInformationW(root, label, label.length / 2, null, null, null, null, 0),
  }
}

function report(warn: (message: string, error?: unknown) => void, message: string, error?: unknown): void {
  try {
    warn(message, error)
  } catch {
    // Warning output cannot fail or reject the probe.
  }
}
