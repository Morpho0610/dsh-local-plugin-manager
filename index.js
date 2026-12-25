/**
 * Local plugin manager — Host half.
 *
 * One bundle row owns the whole local-plugin lifecycle:
 *  - discovery of `link:` / `file:` plugins from the profile plus the configured
 *    scan roots (`lib/discovery.mjs`),
 *  - per-repository update checks and fast-forward updates (`lib/git.mjs`),
 *  - install from an existing scanned directory, removal from the profile
 *    with an optional directory delete,
 *  - bundle reload through `ctx.pluginManager`, so an updated plugin starts
 *    without a DSH restart,
 *  - a periodic timer that checks (and, when the switch is on, applies updates),
 *  - a browser panel and the `local_plugin_update` agent tool over the same
 *    code paths.
 *
 * The browser reaches this module only through one authenticated RPC route on
 * the `/api` carrier; it may name a package or a directory that discovery
 * already found, never an arbitrary filesystem path.
 * @module @local/dsh-local-plugin-manager
 */
import z from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { randomUUID } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { isAbsolute, dirname, join, resolve } from 'node:path'
import { checkRepo, fastForward, inspectRepo, looksLikeNetworkError, pnpmInstall, readManifest, resetHard } from './lib/git.mjs'
import { buildRows, isUnderRoot, repoDirName } from './lib/discovery.mjs'
import { INTERVAL_CHOICES, PROXY_PROTOCOLS, mergePrefs, proxyUrlOf, readPrefs, writePrefs } from './lib/prefs.mjs'

/** RPC method namespace the client sends. */
const RPC_ENDPOINT = 'dsh-local-plugin-manager/rpc'
/** Route path on the authenticated `/api` carrier. */
const RPC_PATH = '/api/dsh-local-plugin-manager/rpc'

/** This package's own directory, so removal can refuse to delete itself. */
const SELF_DIR = resolve(dirname(fileURLToPath(import.meta.url)))
/** This package's name, so removal can refuse to remove itself. */
const SELF_NAME = '@local/dsh-local-plugin-manager'

/** Heartbeat for the periodic check; the configured interval decides whether a tick acts. */
const SCHEDULER_TICK_MS = 30 * 1000
/** Completed operations kept for polling after the panel closes. */
const OPERATION_KEEP = 20
/** Operations dropped after this age. */
const OPERATION_TTL_MS = 10 * 60 * 1000

/** Services this plugin reads through the context proxy. */
export const inject = ['connection', 'tools']

/** Row configuration; all values are defaults a profile may override. */
export const Config = z.object({
  directories: z.array(z.string()).default(['/opt/dsh-plugins'])
    .description('扫描本地插件的目录（同时是安装与删除的白名单）'),
  gitTimeoutMs: z.number().step(1).min(1000).default(30000)
    .description('单条 git 命令的超时（毫秒）'),
  installTimeoutMs: z.number().step(1).min(1000).default(180000)
    .description('pnpm install 的超时（毫秒）'),
  checkConcurrency: z.number().step(1).min(1).max(8).default(3)
    .description('检查更新时的并发仓库数'),
  runPnpmInstall: z.boolean().default(true)
    .description('更新后依赖或锁文件变化时，在插件目录内执行 pnpm install'),
  autoRollback: z.boolean().default(true)
    .description('依赖安装失败时回滚到更新前的提交'),
})

/** Resolve the active profile directory, tolerating a launcher that has not published it yet. */
function profileDirectory(ctx) {
  const profile = ctx.get?.('profileContext') ?? ctx.profileContext
  const dir = typeof profile?.dir === 'string' ? profile.dir : ''
  return dir
}

/** Wrap one RPC result in the carrier's response envelope. */
function reply(rpcId, result) {
  const value = result.ok === false ? { ...result, error: { ...result.error, details: result.error?.details ?? {} } } : result
  return Response.json({ type: 'server-response', rpcId, result: value })
}

/** Run tasks with a small concurrency limit, preserving input order in the result. */
async function mapLimit(items, limit, worker) {
  const output = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      output[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return output
}

/** Human-readable error text for one thrown value. */
function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

/** A compact stable identifier for a row, used by the panel and the tool. */
function rowKey(row) {
  return row.name !== '' ? row.name : row.alias
}

/**
 * Register the manager's routes, tools, state and scheduler.
 * @param {object} ctx - plugin context carrying `connection`, `tools`, `pluginManager` and `profileContext`.
 * @param {object} config - row configuration after schema validation.
 */
export function apply(ctx, config) {
  const options = {
    directories: Array.isArray(config?.directories) ? config.directories : ['/opt/dsh-plugins'],
    gitTimeoutMs: config?.gitTimeoutMs ?? 30000,
    installTimeoutMs: config?.installTimeoutMs ?? 180000,
    checkConcurrency: config?.checkConcurrency ?? 3,
    runPnpmInstall: config?.runPnpmInstall !== false,
    autoRollback: config?.autoRollback !== false,
  }

  /** Proxy URL to use for this call, or '' when the switch is off. */
  function gitProxy() {
    const prefs = readPrefs()
    return prefs.useProxy === true ? proxyUrlOf(prefs) : ''
  }

  /**
   * Run one git attempt with the configured proxy, and retry directly when the
   * proxy path fails for transport reasons. Returns the first usable result.
   * @param {(proxy: string) => Promise<object>} attempt - operation taking a proxy URL ('' = direct).
   * @returns {Promise<{ result: object, via: 'proxy'|'direct', fallback: boolean }>}
   */
  async function withProxyFallback(attempt) {
    const proxy = gitProxy()
    if (proxy === '') return { result: await attempt(''), via: 'direct', fallback: false }
    const first = await attempt(proxy)
    const failed = first?.ok === false || first?.status === 'error'
    if (!failed || !looksLikeNetworkError(first?.error)) return { result: first, via: 'proxy', fallback: false }
    const second = await attempt('')
    const secondOk = second?.ok !== false && second?.status !== 'error'
    return { result: second, via: secondOk ? 'direct' : 'proxy', fallback: true }
  }

  /** Last check result per directory, merged into freshly discovered rows. */
  const checked = new Map()
  /** Operations by id, recent first. */
  const operations = new Map()
  /** Identity of the operation currently holding the heavy-work lock. */
  let activeOperation = null
  /** When the last full check finished. */
  let lastCheckAt = null
  /** Summary of the last automatic run, for the panel. */
  let lastAutoRun = null

  /* ------------------------------------------------------------------ state ---- */

  /** Discover rows and merge the last check result for each directory. */
  async function snapshot() {
    const profileDir = profileDirectory(ctx)
    if (profileDir === '') {
      return { rows: [], roots: options.directories, profileDir }
    }
    const { rows, roots } = await buildRows({ profileDir, directories: options.directories })
    const merged = rows.map(row => {
      const cached = checked.get(resolve(row.dir))
      if (row.status === 'missing-path' || row.status === 'not-installed') return row
      if (cached === undefined) return { ...row, status: 'unknown' }
      return { ...row, ...cached, installed: row.installed, exists: row.exists, alias: row.alias }
    })
    return { rows: merged, roots, profileDir }
  }

  /** Merge one check result into the cache. */
  function remember(result) {
    checked.set(resolve(result.dir), result)
  }

  /** Read the current row list without touching the network. */
  async function currentRows() {
    return (await snapshot()).rows
  }

  /** Find a row by package name or alias. */
  function findRow(rows, key) {
    return rows.find(row => rowKey(row) === key || row.alias === key) ?? null
  }

  /* -------------------------------------------------------------- operations ---- */

  /** Whether a heavy operation is running. */
  function busy() {
    return activeOperation !== null
  }

  /** Create one operation record and run it detached so polling sees progress. */
  function startOperation(kind, run) {
    if (busy()) throw new Error('已有操作在运行，请等待完成')
    const operation = {
      id: `${randomUUID()}`,
      kind,
      state: 'running',
      startedAt: Date.now(),
      finishedAt: null,
      progress: { total: 0, done: 0, current: '' },
      rows: [],
      results: [],
      error: undefined,
    }
    operations.set(operation.id, operation)
    activeOperation = operation.id
    pruneOperations()
    void run(operation)
      .then(() => {
        operation.state = 'done'
      })
      .catch(error => {
        operation.state = 'failed'
        operation.error = errorText(error)
        ctx.logger?.warn?.(`local-plugin-manager: ${kind} failed: ${operation.error}`)
      })
      .finally(() => {
        operation.finishedAt = Date.now()
        if (activeOperation === operation.id) activeOperation = null
      })
    return operation.id
  }

  /** Drop operations past the keep window. */
  function pruneOperations() {
    const now = Date.now()
    const ordered = [...operations.values()].sort((a, b) => a.startedAt - b.startedAt)
    for (const operation of ordered) {
      if (operations.size <= OPERATION_KEEP && now - operation.startedAt < OPERATION_TTL_MS) continue
      if (operation.state === 'running') continue
      operations.delete(operation.id)
    }
  }

  /* ------------------------------------------------------------------ check ---- */

  /**
   * Check the named rows, or every installed row.
   * @param {string[]|null} names - package names; null means all installed rows.
   * @param {object|null} [operation] - operation record to update.
   * @returns {Promise<object[]>} refreshed rows.
   */
  async function runCheck(names, operation) {
    const rows = await currentRows()
    const targets = rows.filter(row => (names === null ? row.installed && row.exists : names.includes(rowKey(row))))
    if (operation !== null && operation !== undefined) {
      operation.progress.total = targets.length
      operation.rows = rows
    }
    await mapLimit(targets, options.checkConcurrency, async row => {
      const { result: checked, via, fallback } = await withProxyFallback(proxy => checkRepo(row.dir, { timeoutMs: options.gitTimeoutMs, proxy }))
      const result = { ...checked, via, proxyFallback: fallback }
      remember(result)
      if (operation !== null && operation !== undefined) {
        operation.progress.done += 1
        operation.progress.current = rowKey(row)
      }
      return result
    })
    lastCheckAt = Date.now()
    const next = await currentRows()
    if (operation !== null && operation !== undefined) {
      operation.rows = next
      operation.progress.current = ''
    }
    return next
  }

  /* ----------------------------------------------------------------- update ---- */

  /** Whether a directory keeps its own dependency tree, so pnpm must run after a manifest change. */
  async function hasOwnDependencyTree(dir) {
    try {
      await stat(join(dir, 'pnpm-lock.yaml'))
      return true
    } catch {}
    try {
      return (await stat(join(dir, 'node_modules'))).isDirectory()
    } catch {
      return false
    }
  }

  /**
   * Reload one bundle after its files changed.
   * @param {object} row - the updated row.
   * @returns {Promise<{ reloaded: boolean, fiberPhase: string|null, note: string }>}
   */
  async function reloadBundle(row) {
    const manager = ctx.get?.('pluginManager')
    if (manager === undefined || typeof manager.setBundleEnabled !== 'function') {
      return { reloaded: false, fiberPhase: null, note: '插件管理层不可用，请手动重启 DSH' }
    }
    let bundle
    try {
      bundle = (await manager.listBundles()).find(item => item.name === row.name)
    } catch (error) {
      return { reloaded: false, fiberPhase: null, note: `读取 bundle 失败：${errorText(error)}` }
    }
    if (bundle === undefined) return { reloaded: false, fiberPhase: null, note: '未作为 bundle 安装，跳过重载' }
    if (bundle.enabled !== true) return { reloaded: false, fiberPhase: null, note: '该 bundle 未启用，跳过重载' }
    const self = resolve(row.dir) === SELF_DIR || row.name === SELF_NAME
    const toggle = async () => {
      await manager.setBundleEnabled(row.name, false)
      await manager.setBundleEnabled(row.name, true)
    }
    if (self) {
      // Answering the browser first matters more than reloading immediately: this very
      // request runs inside the plugin being replaced.
      setTimeout(() => {
        void toggle().catch(error => ctx.logger?.warn?.(`local-plugin-manager: self reload failed: ${errorText(error)}`))
      }, 1500)
      return { reloaded: true, fiberPhase: null, note: '本插件自身已更新，页面即将刷新' }
    }
    try {
      await toggle()
    } catch (error) {
      return { reloaded: false, fiberPhase: null, note: `重载失败：${errorText(error)}` }
    }
    try {
      const plugins = await manager.listPlugins()
      const phase = plugins.find(item => item.moduleName === row.name)?.fiberPhase ?? null
      return {
        reloaded: true,
        fiberPhase: typeof phase === 'string' ? phase : null,
        note: phase === 'active' ? '已重载' : '已触发重载；若面板仍显示旧版本，请重启 DSH',
      }
    } catch {
      return { reloaded: true, fiberPhase: null, note: '已触发重载' }
    }
  }

  /**
   * Fast-forward one row and apply the post-update steps.
   * @param {object} row - row whose status is `update-available`.
   * @returns {Promise<object>} the update result.
   */
  async function updateOne(row) {
    const before = await readManifest(row.dir)
    const fromVersion = before?.version ?? row.localVersion
    const { result: fast, via, fallback } = await withProxyFallback(proxy => fastForward(row.dir, { timeoutMs: options.gitTimeoutMs, proxy }))
    const proxyNote = fallback ? '代理不可用，已改走直连' : via === 'proxy' ? '经代理' : ''
    if (!fast.ok) {
      return { name: rowKey(row), ok: false, fromVersion, toVersion: fromVersion, error: fast.error, reloaded: false, note: proxyNote }
    }
    const after = await readManifest(row.dir)
    const toVersion = after?.version ?? fromVersion
    const manifestChanged = fast.changedFiles.includes('package.json') || fast.changedFiles.includes('pnpm-lock.yaml')
    let installNote = ''
    if (manifestChanged && options.runPnpmInstall && await hasOwnDependencyTree(row.dir)) {
      const { result: install, fallback: installFallback } = await withProxyFallback(proxy => pnpmInstall(row.dir, options.installTimeoutMs, proxy))
      if (!install.ok) {
        let rolledBack = false
        if (options.autoRollback && fast.fromSha !== '') rolledBack = await resetHard(row.dir, fast.fromSha, options.gitTimeoutMs)
        const restored = await readManifest(row.dir)
        remember({ ...row, localVersion: restored?.version ?? row.localVersion, localSha: fast.fromSha, status: 'update-available', behind: 0, ahead: 0, commits: [], hasUpdate: false, error: undefined })
        return {
          name: rowKey(row),
          ok: false,
          fromVersion,
          toVersion,
          error: `依赖安装失败${rolledBack ? '（已回滚）' : ''}：${install.error ?? install.output.split('\n').slice(-1)[0] ?? '未知错误'}`,
          reloaded: false,
          note: [rolledBack ? '已回滚到更新前提交' : '', installFallback ? '代理不可用，已改走直连' : ''].filter(Boolean).join('；'),
        }
      }
      installNote = installFallback ? '依赖已安装（代理不可用，已改走直连）' : '依赖已安装'
    }
    const updatedRow = {
      ...row,
      localVersion: toVersion,
      remoteVersion: toVersion,
      localSha: fast.toSha,
      remoteSha: fast.toSha,
      ahead: 0,
      behind: 0,
      commits: [],
      hasUpdate: false,
      status: 'up-to-date',
      error: undefined,
      via,
      proxyFallback: fallback,
    }
    remember(updatedRow)
    const reload = await reloadBundle(updatedRow)
    return {
      name: rowKey(row),
      ok: true,
      fromVersion,
      toVersion,
      fromSha: fast.fromSha,
      toSha: fast.toSha,
      changedFiles: fast.changedFiles,
      reloaded: reload.reloaded,
      fiberPhase: reload.fiberPhase,
      note: [proxyNote, installNote, reload.note].filter(Boolean).join('；'),
    }
  }

  /**
   * Update the named rows, or every row currently marked `update-available`.
   * @param {string[]|null} names - package names; null means every available update.
   * @param {object} operation - operation record.
   * @param {number} [deadline] - epoch ms after which no further row starts.
   * @returns {Promise<object[]>} per-row results.
   */
  async function runUpdate(names, operation, deadline) {
    let rows = await currentRows()
    // A named update re-checks first so a stale cache cannot turn a click into a no-op.
    if (names !== null) {
      await runCheck(names, null)
      rows = await currentRows()
    }
    const targets = rows.filter(row => {
      if (!row.installed || !row.exists) return false
      if (names !== null && !names.includes(rowKey(row))) return false
      return row.status === 'update-available'
    })
    operation.progress.total = targets.length
    const results = []
    for (const row of targets) {
      if (deadline !== undefined && Date.now() > deadline) break
      operation.progress.current = rowKey(row)
      const result = await updateOne(row)
      results.push(result)
      operation.results = [...results]
      operation.progress.done += 1
    }
    operation.progress.current = ''
    const next = await currentRows()
    operation.rows = next
    return results
  }

  /* --------------------------------------------------------------- lifecycle ---- */

  /** Refuse a directory outside the configured roots. */
  function assertManagedDir(dir) {
    if (!isAbsolute(dir) || !isUnderRoot(dir, options.directories)) {
      throw new Error(`目录不在允许范围内：${dir}`)
    }
    if (resolve(dir) === SELF_DIR) throw new Error('不能通过管理器删除或安装管理器自身')
    return resolve(dir)
  }

  /** Install one directory as a linked bundle through the plugin manager. */
  async function installDirectory(dir) {
    const manifest = await readManifest(dir)
    if (manifest === null) throw new Error('目录中没有可读的 package.json')
    if (!manifest.isBundle) throw new Error('该目录没有声明 dsh.bundle.patch，不是可安装的 bundle')
    const manager = ctx.get?.('pluginManager')
    if (manager === undefined || typeof manager.installBundle !== 'function') {
      throw new Error('插件管理层不可用')
    }
    const result = await manager.installBundle(dir)
    const application = typeof result?.application === 'string' ? result.application : 'unknown'
    return {
      name: manifest.name,
      dir,
      version: manifest.version,
      application,
      note: application === 'applied' ? '已安装并启用' : `安装结果：${application}；客户端代码请刷新页面后生效`,
    }
  }

  /** Remove one plugin from the profile, optionally deleting its directory. */
  async function removeOne(key, deleteDir) {
    const rows = await currentRows()
    const row = findRow(rows, key)
    if (row === null) throw new Error(`未找到本地插件：${key}`)
    if (row.name === SELF_NAME) throw new Error('不能移除管理器自身')
    const manager = ctx.get?.('pluginManager')
    if (manager === undefined || typeof manager.removeBundle !== 'function') {
      throw new Error('插件管理层不可用')
    }
    let removedFromProfile = false
    try {
      if (row.installed) {
        await manager.removeBundle(row.name !== '' ? row.name : row.alias)
        removedFromProfile = true
      }
    } catch (error) {
      return { name: key, ok: false, removedFromProfile: false, removedDir: false, error: `从 profile 移除失败：${errorText(error)}` }
    }
    let removedDir = false
    let note = removedFromProfile ? '已从 profile 移除，目录保留' : '未安装，仅处理目录'
    if (deleteDir === true && row.exists) {
      try {
        const target = assertManagedDir(row.dir)
        const repo = await inspectRepo(target, options.gitTimeoutMs).catch(() => null)
        if (repo?.dirty === true) throw new Error('目录有未提交改动，已拒绝删除')
        await rm(target, { recursive: true, force: true })
        removedDir = true
        note = removedFromProfile ? '已从 profile 移除并删除目录' : '已删除目录'
      } catch (error) {
        return { name: key, ok: false, removedFromProfile, removedDir: false, error: errorText(error), note }
      }
    }
    checked.delete(resolve(row.dir))
    return { name: key, ok: true, removedFromProfile, removedDir, note }
  }

  /* ------------------------------------------------------------------ routes ---- */

  /** Dispatch one validated RPC call. */
  async function dispatch(method, payload) {
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    switch (method) {
      case 'describe': {
        const { rows, roots } = await snapshot()
        return {
          ok: true,
          value: {
            rows,
            prefs: readPrefs(),
            roots,
            selfName: SELF_NAME,
            intervals: [...INTERVAL_CHOICES],
            proxyProtocols: [...PROXY_PROTOCOLS],
            lastCheckAt,
            lastAutoRun,
            running: activeOperation,
          },
        }
      }
      case 'savePrefs': {
        const next = mergePrefs(body)
        writePrefs(next)
        return { ok: true, value: { prefs: next } }
      }
      case 'startCheck': {
        const names = Array.isArray(body.names) ? body.names.map(String).slice(0, 200) : null
        const opId = startOperation('check', async operation => {
          await runCheck(names, operation)
        })
        return { ok: true, value: { opId } }
      }
      case 'startUpdate': {
        const names = Array.isArray(body.names) ? body.names.map(String).slice(0, 200) : null
        const all = body.all === true ? null : names
        const opId = startOperation('update', async operation => {
          // A batch click always re-checks first, so it is never a silent no-op on a stale cache.
          if (all === null) await runCheck(null, operation)
          await runUpdate(all, operation)
        })
        return { ok: true, value: { opId } }
      }
      case 'startInstall': {
        const dir = typeof body.dir === 'string' ? body.dir : ''
        const opId = startOperation('install', async operation => {
          const target = assertManagedDir(dir)
          const rows = await currentRows()
          const known = rows.some(row => resolve(row.dir) === target)
          if (!known) throw new Error('目录未被扫描到，请先重新扫描')
          operation.progress.total = 1
          const result = await installDirectory(target)
          operation.results = [result]
          operation.progress.done = 1
          operation.rows = await currentRows()
        })
        return { ok: true, value: { opId } }
      }
      case 'startRemove': {
        const names = Array.isArray(body.names) ? body.names.map(String).slice(0, 200) : []
        const deleteDir = body.deleteDir === true
        const opId = startOperation('remove', async operation => {
          operation.progress.total = names.length
          for (const name of names) {
            operation.progress.current = name
            const result = await removeOne(name, deleteDir)
            operation.results = [...operation.results, result]
            operation.progress.done += 1
          }
          operation.progress.current = ''
          operation.rows = await currentRows()
        })
        return { ok: true, value: { opId } }
      }
      case 'opStatus': {
        const id = typeof body.opId === 'string' ? body.opId : ''
        const operation = operations.get(id)
        if (operation === undefined) return { ok: false, error: { code: 'dsh-local-plugin-manager/unknown-operation', message: '操作不存在或已过期' } }
        return {
          ok: true,
          value: {
            id: operation.id,
            kind: operation.kind,
            state: operation.state,
            error: operation.error,
            progress: operation.progress,
            results: operation.results,
            rows: operation.rows,
          },
        }
      }
      default:
        return { ok: false, error: { code: 'gateway/bad-request', message: `未知方法：${method}` } }
    }
  }

  /* ---- RPC over the authenticated /api carrier ---- */

  const fetchRegistry = ctx.connection?.fetch
  if (typeof fetchRegistry?.register === 'function') {
    ctx.effect(() => fetchRegistry.register({
      path: RPC_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        if (request.method !== 'POST') return new Response('method not allowed', { status: 405 })
        if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
          return new Response('content type must be application/json', { status: 415 })
        }
        const declared = Number(request.headers.get('content-length') ?? '0')
        if (Number.isFinite(declared) && declared > 64 * 1024) return new Response('body too large', { status: 413 })
        let message
        try {
          message = await request.json()
        } catch {
          return new Response('body is not JSON', { status: 400 })
        }
        const rpcId = typeof message?.rpcId === 'string' ? message.rpcId : 'invalid-request'
        const valid = message !== null && typeof message === 'object' && message.type === 'client-request'
          && typeof message.rpcId === 'string' && message.method === RPC_ENDPOINT
          && message.payload !== null && typeof message.payload === 'object'
          && typeof message.payload.method === 'string'
        if (!valid) return reply(rpcId, { ok: false, error: { code: 'gateway/bad-request', message: 'Invalid local plugin manager request.' } })
        try {
          return reply(rpcId, await dispatch(message.payload.method, message.payload.payload))
        } catch (error) {
          return reply(rpcId, { ok: false, error: { code: 'dsh-local-plugin-manager/failed', message: errorText(error) } })
        }
      },
    }), 'local-plugin-manager: RPC route')
  }

  /* --------------------------------------------------------------- scheduler ---- */

  ctx.effect(() => {
    // A fresh boot waits one full interval before its first automatic check, so a
    // restart does not immediately rewrite plugins while the user is working.
    if (lastCheckAt === null) lastCheckAt = Date.now()
    const timer = setInterval(() => {
      void tick().catch(error => ctx.logger?.warn?.(`local-plugin-manager: tick failed: ${errorText(error)}`))
    }, SCHEDULER_TICK_MS)
    return () => clearInterval(timer)
  }, 'local-plugin-manager: periodic check')

  /** One scheduler tick: check when due, and apply updates when the switch is on. */
  async function tick() {
    if (busy()) return
    const prefs = readPrefs()
    const intervalMs = prefs.checkIntervalMinutes * 60 * 1000
    if (intervalMs <= 0) return
    if (lastCheckAt !== null && Date.now() - lastCheckAt < intervalMs) return
    const rows = await runCheck(null, null)
    if (prefs.autoUpdate !== true) return
    const available = rows.filter(row => row.installed && row.exists && row.status === 'update-available')
    if (available.length === 0) {
      lastAutoRun = { at: Date.now(), checked: rows.length, updated: 0, results: [] }
      return
    }
    const operation = { progress: { total: available.length, done: 0, current: '' }, results: [], rows: [] }
    const results = await runUpdate(null, operation)
    lastAutoRun = { at: Date.now(), checked: rows.length, updated: results.filter(item => item.ok).length, results }
    ctx.logger?.info?.(`local-plugin-manager: auto update applied ${lastAutoRun.updated}/${available.length}`)
  }

  /* ---------------------------------------------------------------- tool ---- */

  const TOOL_ACTIONS = ['list', 'check', 'update', 'install', 'remove']
  /** Rows one tool call budgets for; update all stops early with partial results past this. */
  const TOOL_BUDGET_ROWS = 8
  /** Tool calls wait for the check pass plus a git + pnpm install per updated row. */
  const toolTimeoutMs = Math.max(180000, options.gitTimeoutMs * 4 + (options.gitTimeoutMs + options.installTimeoutMs) * TOOL_BUDGET_ROWS)

  ctx.tools?.register(defineTool({
    name: 'local_plugin_update',
    description: '管理 /opt 下的本地 DSH 插件：列出、检查更新、更新（git 快进并重载）、安装扫描到的已有目录、从 profile 移除（可选删除目录）。',
    timeoutMs: toolTimeoutMs,
    parameters: {
      action: { type: 'string', required: true, description: `动作：${TOOL_ACTIONS.join(' / ')}` },
      name: { type: 'string', description: '插件包名或目录名；update 时省略并置 all=true 表示全部可更新项' },
      dir: { type: 'string', description: 'install 用：已扫描到的插件目录绝对路径' },
      all: { type: 'boolean', description: 'update 用：更新全部可更新项' },
      deleteDir: { type: 'boolean', description: 'remove 用：同时删除本地目录（不可恢复）' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          action: { type: 'string', description: '实际执行的动作；错误结果可省略。' },
          ok: { type: 'boolean', description: '是否成功；缺省视为成功。' },
        },
      },
      render: (_args, value) => {
        const lines = []
        if (Array.isArray(value?.rows)) {
          for (const row of value.rows.slice(0, 20)) {
            const detail = typeof row.error === 'string' && row.error !== '' ? ` — ${row.error.slice(0, 160)}` : ''
            lines.push(`${row.name} · ${row.status}${row.localVersion !== '' ? ` · v${row.localVersion}` : ''}${row.remoteVersion !== '' && row.remoteVersion !== row.localVersion ? ` → v${row.remoteVersion}` : ''}${detail}`)
          }
        }
        if (Array.isArray(value?.results)) {
          for (const result of value.results.slice(0, 20)) {
            lines.push(result.ok === false
              ? `${result.name}：失败 — ${result.error ?? '未知错误'}`
              : `${result.name}${result.fromVersion !== undefined ? ` v${result.fromVersion} → v${result.toVersion}` : ''}${result.note !== undefined && result.note !== '' ? `（${result.note}）` : ''}`)
          }
        }
        if (value?.ok === false) lines.push(`失败：${value.error ?? '未知错误'}`)
        if (typeof value?.note === 'string' && value.note !== '') lines.push(value.note)
        if (lines.length === 0) lines.push(JSON.stringify(value))
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args) {
      const action = typeof args?.action === 'string' ? args.action : ''
      if (!TOOL_ACTIONS.includes(action)) return { action, ok: false, error: `未知动作：${action}` }
      if (action === 'list') {
        const { rows, roots } = await snapshot()
        return { action, ok: true, rows: rows.map(briefRow), roots, prefs: readPrefs(), lastCheckAt }
      }
      if (action === 'check') {
        const names = typeof args.name === 'string' && args.name !== '' ? [args.name] : null
        const rows = await runCheck(names, null)
        return { action, ok: true, rows: rows.map(briefRow), checkedAt: lastCheckAt }
      }
      if (action === 'update') {
        const names = typeof args.name === 'string' && args.name !== '' ? [args.name] : null
        const operation = { progress: { total: 0, done: 0, current: '' }, results: [], rows: [] }
        // Leave slack below the framework timeout so the call returns partial results instead of being aborted.
        const deadline = Date.now() + toolTimeoutMs - 15000
        await runCheck(names, null)
        const results = await runUpdate(args?.all === true ? null : names, operation, deadline)
        const remaining = operation.progress.total - results.length
        return {
          action,
          ok: true,
          results,
          ...(remaining > 0 ? { stoppedEarly: true, note: `已到时间预算，剩余 ${remaining} 个未处理；请再次运行 update` } : {}),
        }
      }
      if (action === 'install') {
        const target = assertManagedDir(typeof args?.dir === 'string' ? args.dir : '')
        return { action, ok: true, ...(await installDirectory(target)) }
      }
      if (action === 'remove') {
        const key = typeof args?.name === 'string' ? args.name : ''
        if (key === '') return { action, ok: false, error: 'remove 需要 name' }
        return { action, ok: true, ...(await removeOne(key, args?.deleteDir === true)) }
      }
      return { action, ok: false, error: '未实现的动作' }
    },
  }), 'local-plugin-manager: local_plugin_update')

  /** Trim one row for tool output; every field is JSON-safe so the result stays lossless. */
  function briefRow(row) {
    return {
      name: rowKey(row),
      dir: typeof row.dir === 'string' ? row.dir : '',
      installed: row.installed === true,
      exists: row.exists === true,
      status: typeof row.status === 'string' ? row.status : 'unknown',
      localVersion: typeof row.localVersion === 'string' ? row.localVersion : '',
      remoteVersion: typeof row.remoteVersion === 'string' ? row.remoteVersion : '',
      ahead: Number.isFinite(row.ahead) ? row.ahead : 0,
      behind: Number.isFinite(row.behind) ? row.behind : 0,
      repoUrl: typeof row.repoUrl === 'string' ? row.repoUrl : '',
      branch: typeof row.branch === 'string' ? row.branch : '',
      error: typeof row.error === 'string' ? row.error : '',
      via: typeof row.via === 'string' ? row.via : '',
      proxyFallback: row.proxyFallback === true,
    }
  }
}
