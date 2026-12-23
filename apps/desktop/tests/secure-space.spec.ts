import { describe, expect, it, vi } from 'vitest'
import {
  probeSecureSpace,
  SECURE_SPACE_LABEL_SUFFIX,
  SECURE_SPACE_SETTING_PATH,
  type SecureSpaceDriveApi,
  type SecureSpaceProbeOptions,
} from '../src/secure-space.ts'

const settingPath = `C:\\ProgramData\\${SECURE_SPACE_SETTING_PATH}`

interface DriveSpec {
  type?: number
  label?: string
  infoResult?: number
  typeError?: Error
  infoError?: Error
}

function driveApi(drives: Record<string, DriveSpec>): SecureSpaceDriveApi {
  return {
    getDriveTypeW(root) {
      const spec = drives[root]
      if (spec?.typeError !== undefined) throw spec.typeError
      return spec?.type ?? 1
    },
    getVolumeInformationW(root, label) {
      const spec = drives[root]
      if (spec?.infoError !== undefined) throw spec.infoError
      if (spec?.infoResult !== undefined) return spec.infoResult
      if (spec?.label === undefined) return 0
      label.fill(0)
      Buffer.from(spec.label, 'utf16le').copy(label, 0, 0, Math.min(spec.label.length, 32) * 2)
      return 1
    },
  }
}

function option(overrides: Partial<SecureSpaceProbeOptions> = {}): SecureSpaceProbeOptions {
  return {
    packaged: true,
    platform: 'win32',
    env: { PROGRAMDATA: 'C:\\ProgramData' },
    statPath: async () => ({}),
    warn: vi.fn(),
    ...overrides,
  }
}

describe('desktop secure-space probe', () => {
  it('keeps the installer detection constants', () => {
    expect(SECURE_SPACE_LABEL_SUFFIX).toBe('\u672c\u5730\u7a7a\u95f4')
    expect(SECURE_SPACE_SETTING_PATH).toBe('DCubeAgent\\Config\\diskpath_setting.txt')
  })

  it('returns false without touching the filesystem outside packaged Windows', async () => {
    const statPath = vi.fn()
    const loadDriveApi = vi.fn()
    await expect(probeSecureSpace(option({ packaged: false, statPath, loadDriveApi }))).resolves.toBe(false)
    await expect(probeSecureSpace(option({ platform: 'darwin', statPath, loadDriveApi }))).resolves.toBe(false)
    await expect(probeSecureSpace(option({ platform: 'linux', statPath, loadDriveApi }))).resolves.toBe(false)
    expect(statPath).not.toHaveBeenCalled()
    expect(loadDriveApi).not.toHaveBeenCalled()
  })

  it.each(['ENOENT', 'ENOTDIR'] as const)(
    'returns false and never loads koffi when the agent setting is absent (%s)', async (code) => {
      const missing = Object.assign(new Error('missing setting'), { code })
      const statPath = vi.fn(async () => { throw missing })
      const loadDriveApi = vi.fn()
      const warn = vi.fn()
      await expect(probeSecureSpace(option({ statPath, loadDriveApi, warn }))).resolves.toBe(false)
      expect(statPath).toHaveBeenCalledWith(settingPath)
      expect(loadDriveApi).not.toHaveBeenCalled()
      expect(warn).not.toHaveBeenCalled()
    },
  )

  it('fails closed when the agent setting path cannot be accessed', async () => {
    const denied = Object.assign(new Error('access denied'), { code: 'EACCES' })
    const warn = vi.fn()
    const loadDriveApi = vi.fn()
    await expect(probeSecureSpace(option({
      statPath: async () => { throw denied }, loadDriveApi, warn,
    }))).resolves.toBe(true)
    expect(loadDriveApi).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('assuming inside the secure space'), denied)
  })

  it('falls back to SystemDrive ProgramData when PROGRAMDATA is missing', async () => {
    const statPath = vi.fn(async () => ({}))
    await expect(probeSecureSpace(option({
      env: { SystemDrive: 'D:' },
      statPath,
      loadDriveApi: async () => driveApi({ 'C:\\': { type: 3, label: `Work${SECURE_SPACE_LABEL_SUFFIX}` } }),
    }))).resolves.toBe(true)
    expect(statPath).toHaveBeenCalledWith(`D:\\ProgramData\\${SECURE_SPACE_SETTING_PATH}`)
  })

  it('fails closed when neither PROGRAMDATA nor SystemDrive yields an absolute path', async () => {
    const statPath = vi.fn()
    const loadDriveApi = vi.fn()
    const warn = vi.fn()
    await expect(probeSecureSpace(option({ env: {}, statPath, loadDriveApi, warn }))).resolves.toBe(true)
    expect(statPath).not.toHaveBeenCalled()
    expect(loadDriveApi).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('assuming inside the secure space'), undefined)
  })

  it.each([
    ['Work' + SECURE_SPACE_LABEL_SUFFIX, true],
    [' ' + SECURE_SPACE_LABEL_SUFFIX, true],
    [SECURE_SPACE_LABEL_SUFFIX, true],
    ['Work', false],
    [SECURE_SPACE_LABEL_SUFFIX + ' ', false],
    ['本地', false],
  ] as const)('matches the space label suffix without trimming (%j)', async (label, expected) => {
    const warn = vi.fn()
    await expect(probeSecureSpace(option({
      warn,
      loadDriveApi: async () => driveApi({ 'C:\\': { type: 3, label } }),
    }))).resolves.toBe(expected)
    expect(warn).not.toHaveBeenCalled()
  })

  it('skips a fixed drive whose label query returns zero and checks the next fixed drive', async () => {
    const warn = vi.fn()
    await expect(probeSecureSpace(option({
      warn,
      loadDriveApi: async () => driveApi({
        'C:\\': { type: 3, infoResult: 0 },
        'D:\\': { type: 3, label: `Work${SECURE_SPACE_LABEL_SUFFIX}` },
      }),
    }))).resolves.toBe(true)
    expect(warn).not.toHaveBeenCalled()
    await expect(probeSecureSpace(option({
      warn,
      loadDriveApi: async () => driveApi({
        'C:\\': { type: 3, infoResult: 0 },
        'D:\\': { type: 3, label: 'Work' },
      }),
    }))).resolves.toBe(false)
    expect(warn).not.toHaveBeenCalled()
  })

  it('fails closed when no fixed drive yields a readable label', async () => {
    const unreadable = vi.fn()
    await expect(probeSecureSpace(option({
      warn: unreadable,
      loadDriveApi: async () => driveApi({ 'C:\\': { type: 3, infoResult: 0 } }),
    }))).resolves.toBe(true)
    expect(unreadable).toHaveBeenCalledOnce()

    const noFixed = vi.fn()
    await expect(probeSecureSpace(option({
      warn: noFixed,
      loadDriveApi: async () => driveApi({ 'C:\\': { type: 2 } }),
    }))).resolves.toBe(true)
    expect(noFixed).toHaveBeenCalledOnce()
  })

  it('fails closed when koffi or kernel32 cannot be loaded', async () => {
    const loadError = new Error('koffi unavailable')
    const warn = vi.fn()
    await expect(probeSecureSpace(option({
      warn,
      loadDriveApi: async () => { throw loadError },
    }))).resolves.toBe(true)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('koffi or kernel32'), loadError)
  })

  it('fails closed when a kernel32 drive call throws', async () => {
    const callError = new Error('GetVolumeInformationW failed')
    const warn = vi.fn()
    await expect(probeSecureSpace(option({
      warn,
      loadDriveApi: async () => driveApi({ 'C:\\': { type: 3, infoError: callError } }),
    }))).resolves.toBe(true)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('kernel32 drive labels'), callError)
  })

  it('never rejects, even when the warning sink throws', async () => {
    const throwingWarn = (): void => { throw new Error('warn failed') }
    const branches: SecureSpaceProbeOptions[] = [
      option({ env: {}, warn: throwingWarn }),
      option({ statPath: async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) }, warn: throwingWarn }),
      option({ loadDriveApi: async () => { throw new Error('load failed') }, warn: throwingWarn }),
      option({ loadDriveApi: async () => driveApi({ 'C:\\': { type: 3, infoResult: 0 } }), warn: throwingWarn }),
      option({ statPath: async () => { throw new Error('unexpected') }, warn: throwingWarn }),
    ]
    for (const branch of branches) {
      await expect(probeSecureSpace(branch)).resolves.toBeTypeOf('boolean')
    }
  })
})
