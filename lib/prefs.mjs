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
export const DEFAULT_PREFS = Object.freeze({
  autoUpdate: false,
  checkIntervalMinutes: 360,
  useProxy: false,
  proxyProtocol: 'http',
  proxyHost: '127.0.0.1',
  proxyPort: 7890,
})

/** Proxy protocols the panel offers. */
export const PROXY_PROTOCOLS = Object.freeze(['http', 'https', 'socks5'])

/** Hostname or IPv4/IPv6 literal, without a scheme or path. */
const HOST_PATTERN = /^[A-Za-z0-9_.:-]+$/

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

/** Accept an empty host or a hostname / IPv4 / IPv6 literal, rejecting schemes and paths. */
export function isValidProxyHost(value) {
  const host = typeof value === 'string' ? value.trim() : ''
  if (host === '') return true
  if (!HOST_PATTERN.test(host)) return false
  if (host.includes(':')) return true
  if (/^[0-9.]+$/.test(host)) {
    const parts = host.split('.')
    return parts.length === 4 && parts.every(part => part !== '' && Number(part) <= 255)
  }
  return true
}

/** Normalize a typed host: empty stays empty, anything invalid becomes the loopback default. */
export function normalizeProxyHost(value) {
  const host = typeof value === 'string' ? value.trim() : ''
  return isValidProxyHost(host) ? host : DEFAULT_PREFS.proxyHost
}

/** Normalize a typed port: empty or malformed becomes null, meaning the default 7890 applies. */
export function normalizeProxyPort(value) {
  if (value === null || value === '') return null
  const port = typeof value === 'number' ? value : Number.parseInt(String(value).trim(), 10)
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
}

/** Split a legacy `proxyUrl` into protocol/host/port, or null when unusable. */
export function parseProxyUrl(raw) {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw.trim())
    const protocol = url.protocol.replace(/:$/, '').toLowerCase()
    const port = Number.parseInt(url.port, 10)
    if (!PROXY_PROTOCOLS.includes(protocol)) return null
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    return { proxyProtocol: protocol, proxyHost: url.hostname, proxyPort: port }
  } catch {
    return null
  }
}

/** Compose the proxy URL git and pnpm receive. */
export function proxyUrlOf(prefs) {
  const protocol = PROXY_PROTOCOLS.includes(prefs?.proxyProtocol) ? prefs.proxyProtocol : DEFAULT_PREFS.proxyProtocol
  const host = typeof prefs?.proxyHost === 'string' && prefs.proxyHost !== '' ? prefs.proxyHost : DEFAULT_PREFS.proxyHost
  const port = Number.isInteger(prefs?.proxyPort) && prefs.proxyPort > 0 ? prefs.proxyPort : DEFAULT_PREFS.proxyPort
  return `${protocol}://${host}:${port}`
}

/** Merge one raw document over the defaults, dropping unknown or invalid fields. */
function normalize(raw) {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const autoUpdate = typeof source.autoUpdate === 'boolean' ? source.autoUpdate : DEFAULT_PREFS.autoUpdate
  const interval = Number.isFinite(source.checkIntervalMinutes) ? Math.trunc(source.checkIntervalMinutes) : DEFAULT_PREFS.checkIntervalMinutes
  const allowed = INTERVAL_CHOICES.includes(interval) ? interval : DEFAULT_PREFS.checkIntervalMinutes
  const useProxy = typeof source.useProxy === 'boolean' ? source.useProxy : DEFAULT_PREFS.useProxy
  const legacy = source.proxyHost === undefined ? parseProxyUrl(source.proxyUrl) : null
  const proxyProtocol = PROXY_PROTOCOLS.includes(source.proxyProtocol)
    ? source.proxyProtocol
    : legacy?.proxyProtocol ?? DEFAULT_PREFS.proxyProtocol
  const proxyHost = typeof source.proxyHost === 'string' ? normalizeProxyHost(source.proxyHost) : legacy?.proxyHost ?? DEFAULT_PREFS.proxyHost
  const rawPort = source.proxyPort === null ? null : Number.isFinite(source.proxyPort) ? Math.trunc(source.proxyPort) : legacy?.proxyPort
  const proxyPort = rawPort === null ? null : Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : null
  return { autoUpdate, checkIntervalMinutes: allowed, useProxy, proxyProtocol, proxyHost, proxyPort }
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
  if (Object.hasOwn(body, 'proxyProtocol')) {
    if (!PROXY_PROTOCOLS.includes(body.proxyProtocol)) throw new Error(`代理协议必须是 ${PROXY_PROTOCOLS.join(' / ')} 之一`)
    next.proxyProtocol = body.proxyProtocol
  }
  if (Object.hasOwn(body, 'proxyHost')) {
    if (typeof body.proxyHost !== 'string') throw new Error('代理服务器必须是字符串')
    next.proxyHost = normalizeProxyHost(body.proxyHost)
  }
  if (Object.hasOwn(body, 'proxyPort')) {
    next.proxyPort = normalizeProxyPort(body.proxyPort)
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
