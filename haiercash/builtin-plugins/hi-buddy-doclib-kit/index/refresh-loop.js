/**
 * Background refresh: a cheap check on a fixed cadence.
 *
 * The index is refreshed by write intents, but files can change without one
 * (another process, a `git pull`, a shell command). This loop is the safety
 * net: it asks `tick` to re-verify the corpus, and `tick` decides whether
 * anything actually changed before the index is rewritten.
 *
 * Scheduling is a timeout chain, not an interval: a slow check delays the next
 * one instead of stacking up. Failures back off exponentially so an unreadable
 * root does not retry every few seconds, and the timer is unref'd so a pending
 * check never keeps the host process alive.
 */

const FIRST_DELAY_CAP_MS = 15_000
const MAX_BACKOFF_MS = 10 * 60_000
const MIN_INTERVAL_MS = 1000

export function createRefreshLoop({
  intervalSeconds = 300,
  deepIntervalSeconds = 1800,
  tick,
  logger,
  timers,
  now = () => Date.now(),
} = {}) {
  const interval = Number(intervalSeconds)
  const enabled = Number.isFinite(interval) && interval > 0
  const intervalMs = enabled ? Math.max(MIN_INTERVAL_MS, Math.floor(interval * 1000)) : 0
  const deepSetting = Number(deepIntervalSeconds)
  const deepMs = enabled && Number.isFinite(deepSetting) && deepSetting > 0
    ? Math.floor(deepSetting * 1000)
    : 0
  const clock = timers && typeof timers.setTimeout === 'function'
    ? timers
    : { setTimeout, clearTimeout }

  let timer = null
  let current = null
  let stopped = false
  let started = false
  let delay = 0
  let lastDeepAt = 0
  let lastCheckedAt = 0
  let lastChangedAt = 0
  let lastReason = ''
  let lastError = null
  let runs = 0
  let skipped = 0

  function clearTimer() {
    if (timer === null) return
    clock.clearTimeout(timer)
    timer = null
  }

  function schedule(ms) {
    if (stopped || !enabled) return
    clearTimer()
    timer = clock.setTimeout(() => {
      timer = null
      launch()
    }, ms)
    timer?.unref?.()
  }

  /** Run one check, keeping `current` observable so callers can await it. */
  function launch(options) {
    const promise = run(options)
    current = promise
    promise.then(() => {
      if (current === promise) current = null
    }, () => {
      if (current === promise) current = null
    })
    return promise
  }

  async function run({ forceDeep = false } = {}) {
    if (stopped || !enabled) return null
    const startedAt = now()
    const deep = forceDeep || (deepMs > 0 && startedAt - lastDeepAt >= deepMs)
    try {
      const result = await tick({ deep })
      runs += 1
      lastCheckedAt = now()
      lastError = null
      lastReason = typeof result?.reason === 'string' ? result.reason : ''
      if (result?.changed) lastChangedAt = lastCheckedAt
      if (deep || result?.sessionScan) lastDeepAt = lastCheckedAt
      // A slow pass must not become a near-continuous background load: give it
      // at least as much idle time as it consumed, capped like a failure.
      const elapsed = lastCheckedAt - startedAt
      delay = 0
      schedule(Math.max(intervalMs, Math.min(elapsed * 2, Math.max(MAX_BACKOFF_MS, intervalMs))))
      return result
    } catch (error) {
      runs += 1
      lastCheckedAt = now()
      lastError = error
      const ceiling = Math.max(MAX_BACKOFF_MS, intervalMs)
      delay = delay ? Math.min(delay * 2, ceiling) : Math.min(intervalMs * 2, ceiling)
      // A teardown abort is expected; do not report it as a failed check.
      if (!stopped) {
        logger?.warn?.(`doclib: refresh failed, retrying in ${Math.round(delay / 1000)}s: ${String(error?.message || error)}`)
      }
      schedule(delay)
      return null
    }
  }

  /** Check now instead of waiting for the next tick; no-op while one is running. */
  function kick({ deep = false } = {}) {
    if (stopped || !enabled || current) {
      if (current) skipped += 1
      return false
    }
    clearTimer()
    launch({ forceDeep: deep })
    return true
  }

  function start() {
    if (stopped || !enabled || started) return
    started = true
    lastDeepAt = now()
    // The first check is early: a startup build may have failed, and waiting a
    // full interval to retry would leave the library empty for minutes.
    schedule(Math.min(FIRST_DELAY_CAP_MS, intervalMs))
  }

  function stop() {
    stopped = true
    clearTimer()
  }

  return {
    start,
    stop,
    kick,
    current: () => current,
    stats() {
      return {
        enabled,
        intervalSeconds: Math.round(intervalMs / 1000),
        deepRefreshSeconds: deepMs > 0 ? Math.round(deepMs / 1000) : 0,
        running: Boolean(current),
        runs,
        skipped,
        lastCheckedAt: lastCheckedAt || null,
        lastChangedAt: lastChangedAt || null,
        lastReason: lastReason || '',
        lastError: lastError ? String(lastError?.message || lastError) : null,
      }
    },
  }
}
