import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FiberState } from '@deepseek-ai/cordis'
import { expect, it } from 'vitest'
import { browserCdpStateDirectory } from '../../../../../desktop-host/src/browser-cdp-state.ts'
import { webGet, withDefaultWeb } from './default-web-process.ts'

const browserPatch = fileURLToPath(new URL('./fixtures/browser-cdp.patch.yml', import.meta.url))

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
    patches: [browserPatch],
    env: root => ({ EGO_LINUX_STATE_DIR: browserCdpStateDirectory(root) }),
  })
})

it('reuses the cast worker registered in the Desktop browser state directory', async (test) => {
  let spacesRequests = 0
  const worker = createServer((req, res) => {
    if (req.url === '/api/spaces') spacesRequests++
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(req.url === '/api/health' ? { workerOk: true } : { ok: true, spaces: [] }))
  })
  worker.listen(0, '127.0.0.1')
  try {
    await once(worker, 'listening')
    const address = worker.address()
    if (address === null || typeof address === 'string') throw new Error('cast worker did not bind to loopback')
    await withDefaultWeb(test, async ({ url }) => {
      const auth = await webGet(url, test.signal)
      const cookie = auth.headers['set-cookie']?.[0]?.split(';', 1)[0]
      if (cookie === undefined) throw new Error('the Web startup response did not issue an authentication cookie')
      const endpoint = new URL('/api/bcdp/spaces', url)
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await webGet(endpoint, test.signal, { cookie })
        expect(response.status).toBe(200)
        expect(JSON.parse(response.text)).toMatchObject({ ok: true, spaces: [] })
      }
      expect(spacesRequests).toBe(2)
    }, {
      patches: [browserPatch],
      env: root => ({ EGO_LINUX_STATE_DIR: browserCdpStateDirectory(root) }),
      prepare: async (root) => {
        const directory = browserCdpStateDirectory(root)
        // Fail before boot if the host would miss the fixture and start a real worker.
        expect(basename(directory)).toBe('ego-lite-linux')
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, 'dsh-browser-cdp.cast.json'), JSON.stringify({ port: address.port, pid: process.pid }))
      },
    })
  } finally {
    await new Promise<void>((resolve, reject) => {
      worker.close((error) => { if (error) reject(error); else resolve() })
    })
  }
})
