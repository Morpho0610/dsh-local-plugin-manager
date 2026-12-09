/**
 * Browser-managed preferences for 本地插件管理器.
 *
 * They live in `<DSH_HOME>/integrations/dsh-local-plugin-manager/settings.json`
 * rather than in the row config, because the panel toggles them at runtime and a
 * saved document applies without reloading the plugin. The Host owns the file:
 * the browser only sends a validated patch through the RPC route.
 * @module dsh-local-plugin-manager/prefs
 */
import { readFileSync, renameSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** Defaults for every preference. */
export const DEFAULT_PREFS = Object.freeze({ autoUpdate: false, checkIntervalMinutes: 360, useProxy: false, proxyUrl: 'http://192.168.5.105:7890' })

/** Allowed periodic checks, in minutes; 0 disables the timer. */
export const INTERVAL_CHOICES = Object.freeze([360, 720, 1440])

/** Minimum interval that actually schedules anything. */
export const MIN_INTERVAL_MINUTES = 5

/** Harness home, matching the host's own resolution. */
function homeDir() {
  const env = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return env !== '' ? env : join(homedir(), '.dsh')
}

/** Absolute path of the preferences document. */
export function prefsFile() {
  return join(homeDir(), 'integrations', 'dsh-local-plugin-manager', 'settings.json')
}

/** In-memory cache keyed by file identity, so periodic reads cost one stat. */
const cache = { mtimeMs: -1, size: -1, value: undefined }

/** Keep only http(s) proxy URLs; anything else falls back to the default. */
export function normalizeProxyUrl(raw) {
  if (typeof raw !== 'string') return DEFAULT_PREFS.proxyUrl
  const value = raw.trim()
  if (value === '') return DEFAULT_PREFS.proxyUrl
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return DEFAULT_PREFS.proxyUrl
  try {
    new URL(value)
    return value.replace(/\/$/, '')
  } catch {
    return DEFAULT_PREFS.proxyUrl
  }
}

/** Merge one raw document over the defaults, dropping unknown or invalid fields. */
function normalize(raw) {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const autoUpdate = typeof source.autoUpdate === 'boolean' ? source.autoUpdate : DEFAULT_PREFS.autoUpdate
  const interval = Number.isFinite(source.checkIntervalMinutes) ? Math.trunc(source.checkIntervalMinutes) : DEFAULT_PREFS.checkIntervalMinutes
  const allowed = INTERVAL_CHOICES.includes(interval) ? interval : DEFAULT_PREFS.checkIntervalMinutes
  const useProxy = typeof source.useProxy === 'boolean' ? source.useProxy : DEFAULT_PREFS.useProxy
  const proxyUrl = normalizeProxyUrl(source.proxyUrl)
  return { autoUpdate, checkIntervalMinutes: allowed, useProxy, proxyUrl }
}

/**
 * Read the preferences, falling back to defaults for a missing or broken file.
 * @returns {{ autoUpdate: boolean, checkIntervalMinutes: number }}
 */
export function readPrefs() {
  const path = prefsFile()
  try {
    const info = statSync(path)
    if (cache.value !== undefined && cache.mtimeMs === info.mtimeMs && cache.size === info.size) return cache.value
    const value = normalize(JSON.parse(readFileSync(path, 'utf8')))
    cache.mtimeMs = info.mtimeMs
    cache.size = info.size
    cache.value = value
    return value
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

/**
 * Validate one browser patch and merge it over the current preferences.
 * @param {{ autoUpdate?: boolean, checkIntervalMinutes?: number }} patch - requested changes.
 * @returns {{ autoUpdate: boolean, checkIntervalMinutes: number }}
 * @throws {Error} when a supplied field is out of range.
 */
export function mergePrefs(patch) {
  const current = readPrefs()
  const body = patch !== null && typeof patch === 'object' && !Array.isArray(patch) ? patch : {}
  const next = { ...current }
  if (Object.hasOwn(body, 'autoUpdate')) {
    if (typeof body.autoUpdate !== 'boolean') throw new Error('autoUpdate 必须是布尔值')
    next.autoUpdate = body.autoUpdate
  }
  if (Object.hasOwn(body, 'useProxy')) {
    if (typeof body.useProxy !== 'boolean') throw new Error('useProxy 必须是布尔值')
    next.useProxy = body.useProxy
  }
  if (Object.hasOwn(body, 'proxyUrl')) {
    const raw = typeof body.proxyUrl === 'string' ? body.proxyUrl.trim() : ''
    if (!/^https?:\/\/[^\s]+$/i.test(raw)) throw new Error('代理地址必须是 http(s):// 开头的 URL')
    try { new URL(raw) } catch { throw new Error('代理地址不是合法 URL') }
    next.proxyUrl = raw.replace(/\/$/, '')
  }
  if (Object.hasOwn(body, 'checkIntervalMinutes')) {
    const interval = body.checkIntervalMinutes
    if (!Number.isFinite(interval) || !INTERVAL_CHOICES.includes(Math.trunc(interval))) {
      throw new Error(`检查周期必须是 6、12、24 小时之一`)
    }
    next.checkIntervalMinutes = Math.trunc(interval)
  }
  return next
}

/**
 * Persist preferences atomically and update the cache.
 * @param {{ autoUpdate: boolean, checkIntervalMinutes: number }} value - complete document.
 * @returns {void}
 */
export function writePrefs(value) {
  const path = prefsFile()
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, `${JSON.stringify(normalize(value), null, 2)}\n`, 'utf8')
  renameSync(temp, path)
  cache.value = normalize(value)
  try {
    const info = statSync(path)
    cache.mtimeMs = info.mtimeMs
    cache.size = info.size
  } catch {
    cache.mtimeMs = -1
    cache.size = -1
  }
}
