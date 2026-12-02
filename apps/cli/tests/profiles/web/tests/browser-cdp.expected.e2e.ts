import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FiberState } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { webGet, withDefaultWeb } from './default-web-process.ts'

it('keeps the Agent browser out of ordinary Web', async (test) => {
  await withDefaultWeb(test, async ({ request }) => {
    const roster = await request('roster')
    const entries = roster.entries.filter(entry => entry.name.startsWith('dsh-browser-cdp'))
    expect(entries.map(entry => entry.name).sort()).toEqual(['dsh-browser-cdp', 'dsh-browser-cdp/skill'])
    expect(entries.every(entry => entry.state === undefined)).toBe(true)
    expect(roster.client.entries.some(entry => entry.id === 'dsh-browser-cdp')).toBe(false)
  })
})

it('loads the Agent browser and its authenticated watch API when enabled', async (test) => {
  await withDefaultWeb(test, async ({ url, request }) => {
    const roster = await request('roster')
    expect(roster.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'dsh-browser-cdp', state: FiberState.ACTIVE }),
      expect.objectContaining({ name: 'dsh-browser-cdp/skill', state: FiberState.ACTIVE }),
    ]))
    expect(roster.client.entries.some(entry => entry.id === 'dsh-browser-cdp')).toBe(true)

    const endpoint = new URL('/api/bcdp/hello', url)
    expect((await webGet(endpoint, test.signal)).status).toBe(401)
    const auth = await webGet(url, test.signal)
    const cookie = auth.headers['set-cookie']?.[0]?.split(';', 1)[0]
    if (cookie === undefined) throw new Error('the Web startup response did not issue an authentication cookie')
    const response = await webGet(endpoint, test.signal, { cookie })
    expect(response.status).toBe(200)
  }, {
    patches: [fileURLToPath(new URL('./fixtures/browser-cdp.patch.yml', import.meta.url))],
    env: root => ({ EGO_LINUX_STATE_DIR: join(root, 'agent-browser') }),
  })
})
