import { describe, expect, it } from 'vitest'
import { desktopDefaultWorkspaceEnvironment } from '../src/paths.ts'

describe('desktop default workspace environment', () => {
  it('places the workspace directory beside a packaged Windows installation inside the secure space', () => {
    expect(desktopDefaultWorkspaceEnvironment(true, 'win32', 'D:\\Apps\\HiBuddy\\HiBuddy.exe', true))
      .toEqual({ DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: 'D:\\Apps\\HiBuddy-workspace' })
  })

  it('keeps a non-system drive and Unicode installation directories', () => {
    expect(desktopDefaultWorkspaceEnvironment(true, 'win32', 'E:\\Apps\\HiBuddy\\HiBuddy.exe', true))
      .toEqual({ DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: 'E:\\Apps\\HiBuddy-workspace' })
    expect(desktopDefaultWorkspaceEnvironment(true, 'win32', 'D:\\Program Files\\海信伙伴\\HiBuddy.exe', true))
      .toEqual({ DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: 'D:\\Program Files\\海信伙伴-workspace' })
  })

  it('omits the directory on packaged Windows outside the secure space', () => {
    expect(desktopDefaultWorkspaceEnvironment(true, 'win32', 'D:\\Apps\\HiBuddy\\HiBuddy.exe', false)).toEqual({})
  })

  it('omits the directory for an unpackaged development run', () => {
    expect(desktopDefaultWorkspaceEnvironment(false, 'win32', 'D:\\Apps\\HiBuddy\\HiBuddy.exe', true)).toEqual({})
  })

  it.each(['darwin', 'linux'] as const)('omits the directory on %s even when packaged inside the secure space', (platform) => {
    expect(desktopDefaultWorkspaceEnvironment(true, platform, '/Applications/HiBuddy.app/Contents/MacOS/HiBuddy', true)).toEqual({})
  })
})
