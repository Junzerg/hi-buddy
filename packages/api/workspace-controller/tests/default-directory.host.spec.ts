import { describe, expect, it, vi } from 'vitest'
import type { NativeCommandRunner } from '@deepseek-ai/dsh-native-command'
import { defaultWorkspaceDirectory, validateDocumentsDirectory } from '../src/default-directory.ts'

describe('system Documents directory', () => {
  it.each([
    ['darwin', '/Users/a/文档/\n', '/Users/a/文档/HiBuddy/default-workspace', 'osascript'],
    ['win32', 'D:\\Redirected Documents\r\n', 'D:\\Redirected Documents\\HiBuddy\\default-workspace', 'powershell.exe'],
    ['linux', '/home/a/My Documents\n', '/home/a/My Documents/HiBuddy/default-workspace', 'xdg-user-dir'],
  ] as const)('uses the %s account directory and preserves spaces and Unicode', async (platform, stdout, path, command) => {
    const run = vi.fn<NativeCommandRunner>(async () => ({ stdout, stderr: '' }))
    const signal = new AbortController().signal
    await expect(defaultWorkspaceDirectory(undefined, signal, { platform, run, env: {} })).resolves.toBe(path)
    expect(run).toHaveBeenCalledWith(command, expect.any(Array), signal, 'hidden')
  })

  it('uses the configured directory without a system lookup', async () => {
    const run = vi.fn<NativeCommandRunner>()
    await expect(defaultWorkspaceDirectory('/documents', new AbortController().signal, { platform: 'linux', run }))
      .resolves.toBe('/documents/HiBuddy/default-workspace')
    expect(run).not.toHaveBeenCalled()
  })

  it('uses the Desktop-configured Windows directory without a system lookup', async () => {
    const run = vi.fn<NativeCommandRunner>()
    await expect(defaultWorkspaceDirectory(undefined, new AbortController().signal, {
      platform: 'win32',
      run,
      env: { DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: 'D:\\Apps\\HiBuddy-workspace' },
    })).resolves.toBe('D:\\Apps\\HiBuddy-workspace')
    expect(run).not.toHaveBeenCalled()
  })

  it('prefers the Desktop-configured directory over the configured Documents directory on Windows', async () => {
    const run = vi.fn<NativeCommandRunner>()
    await expect(defaultWorkspaceDirectory('D:\\Redirected Documents', new AbortController().signal, {
      platform: 'win32',
      run,
      env: { DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: 'D:\\Apps\\HiBuddy-workspace' },
    })).resolves.toBe('D:\\Apps\\HiBuddy-workspace')
    expect(run).not.toHaveBeenCalled()
  })

  it('keeps the configured Documents directory on Windows when the Desktop setting is absent', async () => {
    const run = vi.fn<NativeCommandRunner>()
    await expect(defaultWorkspaceDirectory('D:\\Redirected Documents', new AbortController().signal, { platform: 'win32', run, env: {} }))
      .resolves.toBe('D:\\Redirected Documents\\HiBuddy\\default-workspace')
    expect(run).not.toHaveBeenCalled()
  })

  it.each(['', 'relative', 'C:relative'])('rejects an unusable Desktop-configured directory %j without a system lookup', async (directory) => {
    const run = vi.fn<NativeCommandRunner>()
    await expect(defaultWorkspaceDirectory('D:\\Redirected Documents', new AbortController().signal, {
      platform: 'win32',
      run,
      env: { DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: directory },
    })).rejects.toThrow('fully qualified')
    expect(run).not.toHaveBeenCalled()
  })

  it('ignores the Desktop-configured directory outside Windows', async () => {
    const run = vi.fn<NativeCommandRunner>(async () => ({ stdout: '/home/a/My Documents\n', stderr: '' }))
    const signal = new AbortController().signal
    await expect(defaultWorkspaceDirectory(undefined, signal, {
      platform: 'linux',
      run,
      env: { DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: 'D:\\Apps\\HiBuddy-workspace' },
    })).resolves.toBe('/home/a/My Documents/HiBuddy/default-workspace')
    expect(run).toHaveBeenCalledWith('xdg-user-dir', expect.any(Array), signal, 'hidden')
  })

  it.each(['', '\r\n', '/home/a\n'])('rejects an unavailable XDG directory %j', async (stdout) => {
    const run: NativeCommandRunner = async () => ({ stdout, stderr: '' })
    await expect(defaultWorkspaceDirectory(undefined, new AbortController().signal, { platform: 'linux', home: '/home/a', run }))
      .rejects.toThrow('unavailable')
  })

  it('propagates lookup failure and cancellation', async () => {
    const run: NativeCommandRunner = async () => { throw new Error('lookup denied') }
    await expect(defaultWorkspaceDirectory(undefined, new AbortController().signal, { platform: 'darwin', run }))
      .rejects.toThrow('lookup denied')
    await expect(defaultWorkspaceDirectory('/documents', AbortSignal.abort(), { platform: 'linux' }))
      .rejects.toThrow()
    await expect(defaultWorkspaceDirectory(undefined, new AbortController().signal, { platform: 'freebsd' }))
      .rejects.toThrow('unavailable')
  })

  it.each(['relative', 'C:relative', '\\rooted'])('rejects a Windows path without a fully qualified root: %s', (path) => {
    expect(() => validateDocumentsDirectory(path, 'win32')).toThrow('fully qualified')
  })

  it('accepts redirected UNC Documents directories', () => {
    expect(validateDocumentsDirectory('\\\\server\\share\\Documents', 'win32')).toBe('\\\\server\\share\\Documents')
    expect(() => validateDocumentsDirectory('relative', 'linux')).toThrow('fully qualified')
  })
})
