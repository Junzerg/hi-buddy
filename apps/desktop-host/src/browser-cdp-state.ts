import { join } from 'node:path'

/** The cast host appends this directory name unless the configured path already ends in it. */
export function browserCdpStateDirectory(profileDir: string): string {
  return join(profileDir, 'agent-browser', 'ego-lite-linux')
}
