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
 * Only a packaged Windows Desktop inside the DataCloak secure space uses this sibling of the
 * installation directory, so reinstalling keeps it; every other run falls back to the Host's
 * Documents default.
 * @param packaged - whether the app runs from an installed build.
 * @param platform - platform the app runs on.
 * @param executable - path of the running executable.
 * @param inSecureSpace - whether the app runs inside the DataCloak secure space.
 * @returns the workspace directory variable, or an empty environment outside that case.
 */
export function desktopDefaultWorkspaceEnvironment(
  packaged: boolean, platform: NodeJS.Platform, executable: string, inSecureSpace: boolean,
): NodeJS.ProcessEnv {
  if (!packaged || platform !== 'win32' || !inSecureSpace) return {}
  const installDir = win32.dirname(executable)
  return {
    DSH_DESKTOP_DEFAULT_WORKSPACE_DIRECTORY: win32.join(win32.dirname(installDir), `${win32.basename(installDir)}-workspace`),
  }
}
