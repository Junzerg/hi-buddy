#!/usr/bin/env node
/**
 * Acceptance harness for the parts of P1 that cannot be seen in the panel:
 *
 *   1. a scanned document's absolute path is real (the `[object Object]` bug);
 *   2. a rebuild re-reads only the changed file;
 *   3. a session write and a folder scan of the same file are one document;
 *   4. three sessions writing one file produce one row with three sessionIds;
 *   5. rebuilding never rewrites `context.jsonl`, and index persistence refuses
 *      to target it;
 *   6. search returns that one row, with the `sessionIds` count attached.
 *
 * Runs the production modules against a temporary corpus; no harness needed.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildRuntimeView } from '../index/aggregate.js'
import { createRefreshLoop } from '../index/refresh-loop.js'
import { absOfPathKey, comparablePath, pathKeyOf } from '../shared/pathKey.js'
import { resolveDocumentRef } from '../index/lookup.js'
import { createIndexStore, migrateLegacyIndex } from '../store/index-store.js'
import { indexCorpus, openLibrary, prepareSearch } from './lib/library.mjs'

const results = []
async function check(name, run) {
  try {
    await run()
    results.push({ name, ok: true })
    console.log(`✓ ${name}`)
  } catch (error) {
    results.push({ name, ok: false })
    console.log(`✗ ${name}\n  ${error?.message || error}`)
  }
}

/** Deterministic timer seam: tests decide when a scheduled check fires. */
function fakeTimers() {
  let nextId = 0
  const queue = new Map()
  return {
    setTimeout(fn, ms) {
      const id = ++nextId
      queue.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) {
      queue.delete(id)
    },
    delays() {
      return [...queue.values()].map((timer) => timer.ms)
    },
    take() {
      const first = queue.entries().next()
      if (first.done) return null
      const [, timer] = first.value
      queue.delete(first.value[0])
      return timer
    },
  }
}

async function makeRoot(files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'doclib-check-'))
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, text, 'utf8')
  }
  return root
}

async function main() {
  const root = await makeRoot({
    'a.md': '# Alpha\n\n第一个文档的内容 alpha-token。\n',
    'sub/b.md': '# Beta\n\n第二个文档 beta-token。\n',
    'noise/notes.txt': 'notes 文本 gamma-token\n',
  })
  const indexPath = path.join(root, '.doclib-index.json')
  const contextPath = path.join(root, '.doclib', 'context.jsonl')

  await check('扫描文档的绝对路径是真实路径', async () => {
    const library = openLibrary({ root, indexPath, contextPath })
    const { index } = await library.build({ sessionSource: null })
    const docs = Object.values(index.docs)
    assert.equal(docs.length, 3, 'expected three documents')
    for (const doc of docs) {
      assert.ok(doc.pathKey.startsWith('folder:'), `unexpected pathKey ${doc.pathKey}`)
      const abs = absOfPathKey(doc.pathKey, { rootPath: root })
      await fs.stat(abs)
      assert.ok(!abs.includes('[object'), 'absolute path must not be a handle string')
      assert.ok(doc.contentHash.startsWith('sha256:'), 'content hash recorded')
      assert.ok(doc.fingerprint.includes(':'), 'fingerprint recorded')
    }
  })

  await check('重建只重读被改动的文件', async () => {
    let reads = []
    const library = openLibrary({
      root,
      indexPath,
      contextPath,
      onReadText: (abs) => reads.push(comparablePath(abs)),
    })
    const first = await library.build({ sessionSource: null })
    assert.equal(first.stats.reread, 3, 'first build reads everything')

    reads = []
    const second = await library.build({ sessionSource: null, previous: first.index })
    assert.equal(reads.length, 0, `unchanged corpus must not be read again, read ${reads.join(', ')}`)
    assert.equal(second.stats.reused, 3)

    await fs.writeFile(path.join(root, 'a.md'), '# Alpha\n\n改写后的内容 delta-token。\n', 'utf8')
    reads = []
    const dirty = new Set([comparablePath(path.join(root, 'a.md'))])
    const third = await library.build({ sessionSource: null, previous: second.index, dirtyPaths: dirty })
    assert.deepEqual(reads, [comparablePath(path.join(root, 'a.md'))], `only a.md should be read, got ${reads.join(', ')}`)
    assert.equal(third.stats.reused, 2)
  })

  await check('会话写入与目录扫描命中同一条记录', async () => {
    const library = openLibrary({ root, indexPath, contextPath })
    const abs = path.join(root, 'a.md')
    const sessionSource = {
      async collect() {
        return {
          mode: 'sessions',
          truncated: false,
          workspaces: [{ id: 'w1', title: '工作区', path: root }],
          sessions: [{
            id: 's1', title: '会话', createdAt: 1, updatedAt: 10, live: false, error: null, workspaceId: 'w1',
          }],
          docs: [{
            pathKey: 'wb:w1/a.md',
            abs,
            rel: 'a.md',
            name: 'a.md',
            ext: '.md',
            typeClass: 'doc',
            kind: 'generated',
            sessionId: 's1',
            updatedAt: 10,
          }],
        }
      },
    }
    const { index } = await library.build({ sessionSource })
    const keys = Object.keys(index.docs)
    assert.deepEqual(
      keys.filter((key) => key.endsWith('/a.md')),
      ['wb:w1/a.md'],
      `folder scan must not duplicate a session document, got ${keys.join(', ')}`,
    )
    assert.ok(keys.includes('wb:w1/sub/b.md'), 'workspace attribution applies to folder hits too')
    assert.equal(index.mode, 'sessions')
  })

  await check('同一文件三个会话 → 一条记录、三个出处', async () => {
    const shared = path.join(root, 'shared.md')
    await fs.writeFile(shared, '# Shared\n\n多个会话写入的文档。\n', 'utf8')
    const library = openLibrary({ root, indexPath, contextPath })
    const sessions = [
      { id: 's1', title: '一', updatedAt: 30, workspaceId: 'w1' },
      { id: 's2', title: '二', updatedAt: 20, workspaceId: 'w1' },
      { id: 's3', title: '三', updatedAt: 10, workspaceId: 'w1' },
    ]
    const sessionSource = {
      async collect() {
        return {
          mode: 'sessions',
          truncated: false,
          workspaces: [{ id: 'w1', title: '工作区', path: root }],
          sessions: sessions.map((session) => ({ ...session, createdAt: 1, live: false, error: null })),
          docs: sessions.map((session) => ({
            pathKey: 'wb:w1/shared.md',
            abs: shared,
            rel: 'shared.md',
            name: 'shared.md',
            ext: '.md',
            typeClass: 'doc',
            kind: 'generated',
            sessionId: session.id,
            updatedAt: session.updatedAt,
          })),
        }
      },
    }
    const { index } = await library.build({ sessionSource, includeFolder: false })
    const doc = index.docs['wb:w1/shared.md']
    assert.ok(doc, 'one document survives')
    assert.deepEqual(doc.sessionIds, ['s1', 's2', 's3'], 'sessionIds ordered newest first')
    const view = buildRuntimeView(index, { rootPath: root })
    const listed = view.workspaces.flatMap((workspace) => workspace.sessions.flatMap((session) => session.documents))
    assert.equal(listed.filter((entry) => entry.key === 'wb:w1/shared.md').length, 1, 'rendered exactly once')
    assert.equal(view.byPathKey.get('wb:w1/shared.md').sessionCount, 3)

    const corpus = await indexCorpus(index, library.chunkStore, { rootPath: root })
    const search = prepareSearch(corpus)
    const hits = search('多个会话写入', 5).results.filter((hit) => hit.rel === 'shared.md')
    assert.equal(hits.length, 1, 'search returns one row per document')
    assert.equal(hits[0].sessionCount, 3)
    assert.equal(search('多个会话写入', 5).results[0].key, 'wb:w1/shared.md')
  })

  await check('重建不触碰 context.jsonl，索引写目标受守卫', async () => {
    const library = openLibrary({ root, indexPath, contextPath })
    await library.contextStore.appendMany([
      { type: 'captured', pathKey: 'folder:a.md', sessionId: '', actor: 'system' },
      { type: 'read', pathKey: 'folder:a.md', sessionId: 's1', actor: 'agent', detail: { offset: 0 } },
    ])
    const before = await library.contextStore.digest()
    assert.ok(before, 'context file exists')

    const previous = await library.load()
    const rebuilt = await library.build({ sessionSource: null, previous: previous.index })
    await library.indexStore.write(rebuilt.index)
    const after = await library.contextStore.digest()
    assert.equal(after, before, 'context bytes must not change across a rebuild')

    const guarded = createIndexStore({
      fs: library.fs,
      indexPath: contextPath,
      policy: { mode: 'workspace-write', workspaceRoot: root },
      contextPath,
      rootPath: root,
      logger: { info() {}, warn() {} },
    })
    await assert.rejects(() => guarded.write(rebuilt.index), /context\.jsonl/, 'index write must refuse the context path')

    const events = await library.contextStore.documentContext('folder:a.md')
    assert.equal(events.length, 2)
    assert.deepEqual(events.map((event) => event.type), ['captured', 'read'])
  })

  await check('doc_read 可按路径解析未归档文档', async () => {
    const library = openLibrary({ root, indexPath, contextPath })
    const { index } = await library.build({ sessionSource: null })
    const view = buildRuntimeView(index, { rootPath: root })
    const common = { byPathKey: view.byPathKey, documents: view.documents, rootPath: root, cwd: root }

    const byAbsolute = resolveDocumentRef({ path: path.join(root, 'a.md'), ...common })
    assert.equal(byAbsolute?.key, 'folder:a.md', 'absolute path resolves to the scanned document')

    const byRelative = resolveDocumentRef({ path: 'a.md', ...common })
    assert.equal(byRelative?.key, 'folder:a.md', 'workspace-relative path resolves too')

    const byKey = resolveDocumentRef({ key: 'folder:a.md', ...common })
    assert.equal(byKey?.key, 'folder:a.md')
  })

  await check('v2 假 path 在迁移时被修复', async () => {
    const migrated = migrateLegacyIndex({
      version: 2,
      mode: 'sessions',
      generatedAt: 1,
      workspaces: [{
        id: 'folder',
        title: '本地文档目录',
        path: root,
        sessions: [{
          id: 'folder',
          title: '未归档文档',
          documents: [{
            key: 'abc123',
            name: 'a.md',
            kind: 'folder',
            rel: 'a.md',
            path: '[object Object]',
            searchable: true,
            chunks: [{ line: 1, text: 'alpha' }],
          }],
        }],
      }],
    }, { rootPath: root })
    assert.ok(migrated, 'v2 index migrates')
    const doc = migrated.docs['folder:a.md']
    assert.ok(doc, 'location key replaces the hash key')
    assert.equal(doc.contentHash, '', 'migrated records are marked unread')
    assert.equal(doc.searchable, true)
  })

  await check('上传文档写入索引再读回仍保留文件名', async () => {
    const library = openLibrary({ root, indexPath, contextPath })
    const sessionSource = {
      async collect() {
        return {
          mode: 'sessions',
          truncated: false,
          workspaces: [{ id: 'w1', title: '工作区', path: root }],
          sessions: [{
            id: 's1', title: '会话', createdAt: 1, updatedAt: 2, live: false, error: null, workspaceId: 'w1',
          }],
          docs: [{
            pathKey: 'attachment:att1',
            kind: 'image',
            name: 'pic.png',
            ext: '.png',
            typeClass: 'data',
            size: 1234,
            updatedAt: 2,
            sessionId: 's1',
            attachment: { attachmentId: 'att1', name: 'pic.png', mediaType: 'image/png', bytes: 1234 },
          }],
        }
      },
    }
    const { index } = await library.build({ sessionSource, includeFolder: false })
    await library.indexStore.write(index)
    const reloaded = await library.load()
    const doc = reloaded.index.docs['attachment:att1']
    assert.ok(doc, 'attachment survives the round trip')
    assert.equal(doc.name, 'pic.png', 'file name is recovered from the attachment descriptor')
    assert.equal(doc.ext, '.png')
  })

  await check('引用图只保留库内已知路径', async () => {
    const refRoot = await makeRoot({
      'guide.md': '# Guide\n\nSee [deploy](deploy.sh) and `docs/missing.md`.\n',
      'deploy.sh': '#!/bin/sh\necho hi\n',
    })
    const library = openLibrary({
      root: refRoot,
      indexPath: path.join(refRoot, '.doclib-index.json'),
      contextPath: path.join(refRoot, '.doclib', 'context.jsonl'),
    })
    const { index } = await library.build({ sessionSource: null })
    const guide = Object.values(index.docs).find((doc) => doc.name === 'guide.md')
    assert.deepEqual(guide.refs, ['deploy.sh'], `unexpected refs ${JSON.stringify(guide.refs)}`)
  })

  await check('刷新无变化时不重读、不报告变更', async () => {
    let reads = []
    const library = openLibrary({
      root,
      indexPath,
      contextPath,
      onReadText: (abs) => reads.push(comparablePath(abs)),
    })
    const first = await library.build({ sessionSource: null })
    reads = []
    const refreshed = await library.build({ sessionSource: null, previous: first.index, reuseSessions: true })
    assert.deepEqual(refreshed.stats.changed, [], 'unchanged corpus reports no changed documents')
    assert.equal(refreshed.stats.added.length, 0)
    assert.equal(refreshed.stats.removed.length, 0)
    assert.equal(refreshed.stats.reread, 0, 'nothing is re-read')
    assert.deepEqual(reads, [], 'no file is opened')
  })

  await check('刷新只重读改动的文件', async () => {
    let reads = []
    const library = openLibrary({
      root,
      indexPath,
      contextPath,
      onReadText: (abs) => reads.push(comparablePath(abs)),
    })
    const first = await library.build({ sessionSource: null })
    await fs.writeFile(path.join(root, 'sub/b.md'), '# Beta\n\n改写后的 beta-token v2。\n', 'utf8')
    reads = []
    const refreshed = await library.build({ sessionSource: null, previous: first.index, reuseSessions: true })
    assert.deepEqual(reads, [comparablePath(path.join(root, 'sub/b.md'))], 'only the changed file is read')
    assert.deepEqual(refreshed.stats.changed, ['folder:sub/b.md'])
  })

  await check('刷新移除已删除的文件', async () => {
    const delRoot = await makeRoot({ 'keep.md': 'keep token\n', 'gone.md': 'gone token\n' })
    const library = openLibrary({
      root: delRoot,
      indexPath: path.join(delRoot, '.doclib-index.json'),
      contextPath: path.join(delRoot, '.doclib', 'context.jsonl'),
    })
    const first = await library.build({ sessionSource: null })
    await fs.rm(path.join(delRoot, 'gone.md'))
    const refreshed = await library.build({ sessionSource: null, previous: first.index, reuseSessions: true })
    assert.deepEqual(refreshed.stats.removed, ['folder:gone.md'])
    assert.equal(refreshed.index.docs['folder:gone.md'], undefined)
    assert.ok(refreshed.index.docs['folder:keep.md'], 'the surviving document is still indexed')
  })

  await check('刷新保留仅由会话产生的文档', async () => {
    const sessionRoot = await makeRoot({ 'inside.md': '# inside\n\nshared token\n' })
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'doclib-outside-'))
    const outsidePath = path.join(outsideDir, 'outside.md')
    await fs.writeFile(outsidePath, '# outside\n\n会话产物 session-token\n', 'utf8')
    const outsideKey = pathKeyOf({ kind: 'generated', absPath: outsidePath })

    const library = openLibrary({
      root: sessionRoot,
      indexPath: path.join(sessionRoot, '.doclib-index.json'),
      contextPath: path.join(sessionRoot, '.doclib', 'context.jsonl'),
    })
    const sessionSource = {
      async collect() {
        return {
          mode: 'sessions',
          truncated: false,
          workspaces: [{ id: 'w1', title: '工作区', path: sessionRoot }],
          sessions: [{
            id: 's1', title: '会话', createdAt: 1, updatedAt: 5, live: false, error: null, workspaceId: 'w1',
          }],
          docs: [
            {
              pathKey: 'wb:w1/inside.md',
              abs: path.join(sessionRoot, 'inside.md'),
              rel: 'inside.md',
              name: 'inside.md',
              ext: '.md',
              typeClass: 'doc',
              kind: 'generated',
              sessionId: 's1',
              updatedAt: 5,
            },
            {
              pathKey: outsideKey,
              abs: outsidePath,
              rel: '',
              name: 'outside.md',
              ext: '.md',
              typeClass: 'doc',
              kind: 'generated',
              sessionId: 's1',
              updatedAt: 5,
            },
          ],
        }
      },
    }

    const first = await library.build({ sessionSource })
    assert.ok(first.index.docs[outsideKey], 'the session-only document is indexed')

    const refreshed = await library.build({ sessionSource: null, previous: first.index, reuseSessions: true })
    assert.ok(refreshed.index.docs[outsideKey], 'a refresh keeps documents only a session knows about')
    assert.ok(refreshed.index.docs['wb:w1/inside.md'], 'workspace documents survive too')
    assert.deepEqual(refreshed.stats.changed, [], 'nothing changed')
  })

  await check('读取途中变大的文件只留元数据', async () => {
    const growRoot = await makeRoot({ 'grow.md': '# small\n' })
    let grown = false
    const library = openLibrary({
      root: growRoot,
      indexPath: path.join(growRoot, '.doclib-index.json'),
      contextPath: path.join(growRoot, '.doclib', 'context.jsonl'),
      onReadText: (abs) => {
        if (grown || !abs.endsWith('grow.md')) return
        grown = true
        writeFileSync(abs, `# big\n${'x'.repeat(400 * 1024)}`)
      },
    })
    const { index, stats } = await library.build({ sessionSource: null })
    assert.ok(grown, 'the file grew after its stat')
    const doc = index.docs['folder:grow.md']
    assert.ok(doc, 'the document is still listed')
    assert.equal(doc.oversized, true, 'growth past the limit is detected')
    assert.equal(doc.searchable, false)
    assert.equal(doc.chunkCount, 0)
    assert.equal(doc.contentHash, '', 'nothing was chunked or hashed')
    assert.ok(doc.size > 400 * 1024)
    assert.equal(stats.shards, 0, 'no shard was written')
  })

  await check('构建可被中止', async () => {
    const abortRoot = await makeRoot({ 'a.md': '# A\n\nabort-token\n' })
    const library = openLibrary({
      root: abortRoot,
      indexPath: path.join(abortRoot, '.doclib-index.json'),
      contextPath: path.join(abortRoot, '.doclib', 'context.jsonl'),
    })
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(() => library.build({ sessionSource: null, signal: controller.signal }))
  })

  await check('刷新循环：慢任务自动拉开下一轮间隔', async () => {
    const timers = fakeTimers()
    let now = 0
    const loop = createRefreshLoop({
      intervalSeconds: 60,
      timers,
      now: () => now,
      tick: async () => {
        now += 400_000
        return { changed: false }
      },
    })
    loop.start()
    assert.deepEqual(timers.delays(), [15000])
    timers.take().fn()
    await loop.current()
    assert.deepEqual(timers.delays(), [600000], 'a slow pass waits at least as long, capped at 10 min')
    loop.stop()
  })

  await check('刷新循环：首次提前、失败退避、成功后复位', async () => {
    const timers = fakeTimers()
    const calls = []
    let fail = true
    const loop = createRefreshLoop({
      intervalSeconds: 300,
      deepIntervalSeconds: 1800,
      timers,
      logger: { warn() {}, info() {} },
      tick: async ({ deep }) => {
        calls.push({ deep })
        if (fail) throw new Error('boom')
        return { changed: false, reason: 'unchanged' }
      },
    })
    loop.start()
    assert.deepEqual(timers.delays(), [15000], 'the first check is early')

    timers.take().fn()
    await loop.current()
    assert.ok(loop.stats().lastError, 'the failure is recorded')
    assert.deepEqual(timers.delays(), [600000], 'a failure doubles the interval')

    fail = false
    timers.take().fn()
    await loop.current()
    assert.equal(loop.stats().lastError, null)
    assert.deepEqual(timers.delays(), [300000], 'a success restores the cadence')

    loop.stop()
    assert.deepEqual(timers.delays(), [], 'stop cancels the pending check')
    assert.equal(calls.length, 2)
  })

  await check('刷新循环：deep 到期触发会话深扫', async () => {
    const timers = fakeTimers()
    let now = 0
    const seen = []
    const loop = createRefreshLoop({
      intervalSeconds: 60,
      deepIntervalSeconds: 120,
      timers,
      now: () => now,
      tick: async ({ deep }) => {
        seen.push(deep)
        return { changed: false }
      },
    })
    loop.start()
    now = 60_000
    timers.take().fn()
    await loop.current()
    now = 130_000
    timers.take().fn()
    await loop.current()
    assert.deepEqual(seen, [false, true], 'only the due check is deep')
    loop.stop()
  })

  await check('刷新循环：单飞不重复执行', async () => {
    const timers = fakeTimers()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const loop = createRefreshLoop({
      intervalSeconds: 60,
      timers,
      tick: () => gate.then(() => ({ changed: true })),
    })
    loop.start()
    assert.equal(loop.kick(), true, 'the first kick starts a check')
    assert.equal(loop.kick(), false, 'a running check is not duplicated')
    release()
    await loop.current()
    loop.stop()
  })

  const failed = results.filter((entry) => !entry.ok)
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  if (failed.length) process.exitCode = 1
}

main().catch((error) => {
  console.error(error?.stack || String(error))
  process.exitCode = 1
})
