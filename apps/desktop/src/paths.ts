/** Filesystem ownership for the Electron-managed desktop installation. */

import { join, win32 } from 'node:path'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'

/** Stable desktop installation paths under the shared Harness home. */
export interface DesktopPaths {
  readonly profile: string
  readonly lock: string
}

/**
 * Resolve every Electron-owned path without changing the shared data roots.
 * @param dshHome - Harness home shared with npm-installed dsh.
 * @returns immutable desktop path set.
 */
export function resolveDesktopPaths(dshHome: string = resolveDshHome()): DesktopPaths {
  return {
    profile: join(dshHome, 'profiles', 'desktop'),
    lock: join(dshHome, 'profiles', 'desktop', 'lock'),
  }
}

/**
 * Environment for the default workspace directory the packaged Host resolves on Windows.
 * The directory sits beside the installation directory so reinstalling keeps it.
 * @param packaged - whether the app runs from an installed build.
 * @param platform - platform the app runs on.
 * @param executable - path of the running executable.
 * @returns the workspace directory variable, or an empty environment outside packaged Windows.
 */
export function desktopDefaultWorkspaceEnvironment(
  packaged: boolean, platform: NodeJS.Platform, executable: string,
): NodeJS.ProcessEnv {
  if (!packaged || platform !== 'win32') return {}
  const installDir = win32.dirname(executable)
  return {
    DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: win32.join(win32.dirname(installDir), `${win32.basename(installDir)}-workspace`),
  }
}
