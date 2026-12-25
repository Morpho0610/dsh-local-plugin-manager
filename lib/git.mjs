/**
 * Git primitives behind 本地插件管理器.
 *
 * Every operation runs `git` with `execFile` (never a shell), a bounded timeout,
 * a scrubbed environment and a cwd fixed by the caller. Nothing here accepts a
 * path from the browser: callers pass directories that discovery already
 * resolved against the profile and the configured scan roots.
 *
 * Remote side effects are limited to `fetch`, `merge --ff-only`, `reset --hard`
 * and `clone`; no command here rewrites history, force-pushes or touches a
 * working tree that is not clean.
 * @module dsh-local-plugin-manager/git
 */
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Output cap for one git command; an install log is never this large. */
const MAX_BUFFER = 16 * 1024 * 1024

/** Environment that cannot stall on a credential or host-key prompt. */
function gitEnv(proxy) {
  const base = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    GIT_PAGER: 'cat',
    LC_ALL: 'C',
    LANG: 'C',
  }
  if (typeof proxy !== 'string' || proxy === '') return base
  return { ...base, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, http_proxy: proxy, https_proxy: proxy }
}

/** Extra `git -c` flags that pin the HTTP(S) proxy for this invocation. */
function proxyArgs(proxy) {
  if (typeof proxy !== 'string' || proxy === '') return []
  return ['-c', `http.proxy=${proxy}`, '-c', `https.proxy=${proxy}`]
}

/**
 * Run one git command in a directory.
 * @param {string} cwd - repository directory.
 * @param {string[]} args - arguments, already split.
 * @param {number} timeoutMs - bound for this command.
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string, timedOut: boolean, error: string|undefined }>}
 */
export function runGit(cwd, args, timeoutMs, proxy) {
  return new Promise(resolve => {
    execFile('git', ['-C', cwd, ...proxyArgs(proxy), ...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: MAX_BUFFER,
      env: { ...process.env, ...gitEnv(proxy) },
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const timedOut = Boolean(error && (error.killed || error.signal === 'SIGTERM'))
      resolve({
        code: error === null ? 0 : typeof error.code === 'number' ? error.code : null,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        timedOut,
        error: error === null ? undefined : timedOut ? `超时（${timeoutMs}ms）` : String(stderr || error.message || '').trim().split('\n').slice(-3).join(' '),
      })
    })
  })
}

/** Strip credentials and query from a repository URL before showing it to a browser. */
export function redactUrl(url) {
  if (typeof url !== 'string' || url === '') return ''
  try {
    if (/^git@[^:]+:/i.test(url)) return url
    const parsed = new URL(url)
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return url.replace(/\/\/[^/@]+@/, '//')
  }
}

/**
 * Read one repo's manifest from the working tree.
 * @param {string} dir - repository directory.
 * @returns {Promise<{ name: string, version: string, isBundle: boolean }|null>}
 */
export async function readManifest(dir) {
  try {
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    const patch = manifest?.dsh?.bundle?.patch
    return {
      name: typeof manifest?.name === 'string' ? manifest.name : '',
      version: typeof manifest?.version === 'string' ? manifest.version : '',
      isBundle: typeof patch === 'string' && patch !== '',
    }
  } catch {
    return null
  }
}

/** Parse a package.json read out of a Git object. */
function parseManifestText(text) {
  try {
    const manifest = JSON.parse(text)
    return {
      name: typeof manifest?.name === 'string' ? manifest.name : '',
      version: typeof manifest?.version === 'string' ? manifest.version : '',
    }
  } catch {
    return null
  }
}

/**
 * Read a file's content from a commit without checking it out.
 * @param {string} dir - repository directory.
 * @param {string} revision - commit or ref name.
 * @param {string} file - repository-relative path.
 * @param {number} timeoutMs - bound.
 * @returns {Promise<string|null>}
 */
async function showFile(dir, revision, file, timeoutMs, proxy) {
  const result = await runGit(dir, ['show', `${revision}:${file}`], timeoutMs, proxy)
  return result.code === 0 ? result.stdout : null
}

/**
 * Inspect a directory as a repository without touching the network.
 * @param {string} dir - candidate directory.
 * @param {number} timeoutMs - bound per command.
 * @returns {Promise<{ isGit: boolean, remoteUrl: string, branch: string, head: string, dirty: boolean }>}
 */
export async function inspectRepo(dir, timeoutMs, proxy) {
  const empty = { isGit: false, remoteUrl: '', branch: '', head: '', dirty: false }
  const probe = await runGit(dir, ['rev-parse', '--git-dir'], timeoutMs, proxy)
  if (probe.code !== 0) return empty
  const remote = await runGit(dir, ['remote', 'get-url', 'origin'], timeoutMs, proxy)
  const branch = await runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], timeoutMs, proxy)
  const head = await runGit(dir, ['rev-parse', 'HEAD'], timeoutMs, proxy)
  const status = await runGit(dir, ['status', '--porcelain', '--untracked-files=no'], timeoutMs, proxy)
  return {
    isGit: true,
    remoteUrl: remote.code === 0 ? redactUrl(remote.stdout.trim()) : '',
    branch: branch.code === 0 ? branch.stdout.trim() : '',
    head: head.code === 0 ? head.stdout.trim() : '',
    dirty: status.code === 0 ? status.stdout.trim() !== '' : false,
  }
}

/**
 * Compare one repository with its remote.
 *
 * The returned `status` is the action gate: `up-to-date`, `update-available`,
 * `ahead`, `diverged`, `dirty`, `detached`, `no-remote`, `no-git` or `error`.
 * `hasUpdate` stays separate so a dirty tree can still show that the remote moved.
 * @param {string} dir - repository directory.
 * @param {{ timeoutMs?: number }} [options] - command bound.
 * @returns {Promise<object>} the row's git fields.
 */
export async function checkRepo(dir, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 20000
  const proxy = typeof options.proxy === 'string' ? options.proxy : ''
  const manifest = await readManifest(dir)
  const repo = await inspectRepo(dir, timeoutMs, proxy)
  const base = {
    name: manifest?.name ?? '',
    dir,
    localVersion: manifest?.version ?? '',
    remoteVersion: '',
    isBundle: manifest?.isBundle === true,
    repoUrl: repo.remoteUrl,
    branch: repo.branch,
    localSha: repo.head,
    remoteSha: '',
    ahead: 0,
    behind: 0,
    commits: [],
    hasUpdate: false,
    status: 'up-to-date',
    error: undefined,
  }
  if (!repo.isGit) return { ...base, status: 'no-git' }
  if (repo.remoteUrl === '') return { ...base, status: 'no-remote' }
  if (repo.branch === '' || repo.branch === 'HEAD') return { ...base, status: 'detached' }

  const fetch = await runGit(dir, ['fetch', '--quiet', '--prune', 'origin', repo.branch], timeoutMs, proxy)
  if (fetch.code !== 0) {
    return { ...base, status: 'error', error: fetch.error ?? 'git fetch 失败' }
  }
  const counts = await runGit(dir, ['rev-list', '--left-right', '--count', 'HEAD...FETCH_HEAD'], timeoutMs, proxy)
  let ahead = 0
  let behind = 0
  if (counts.code === 0) {
    const [left, right] = counts.stdout.trim().split(/\s+/).map(value => Number.parseInt(value, 10) || 0)
    ahead = left ?? 0
    behind = right ?? 0
  }
  const remoteSha = (await runGit(dir, ['rev-parse', 'FETCH_HEAD'], timeoutMs, proxy)).stdout.trim()
  const remoteText = await showFile(dir, 'FETCH_HEAD', 'package.json', timeoutMs, proxy)
  const remoteManifest = remoteText === null ? null : parseManifestText(remoteText)
  const commits = []
  if (behind > 0) {
    const log = await runGit(dir, ['log', '--oneline', '--no-decorate', '-n', '20', 'HEAD..FETCH_HEAD'], timeoutMs, proxy)
    if (log.code === 0) {
      for (const line of log.stdout.split('\n')) {
        const trimmed = line.trim()
        if (trimmed === '') continue
        const space = trimmed.indexOf(' ')
        commits.push({
          sha: space === -1 ? trimmed : trimmed.slice(0, space),
          subject: space === -1 ? '' : trimmed.slice(space + 1),
        })
      }
    }
  }
  const ancestor = behind > 0
    ? (await runGit(dir, ['merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD'], timeoutMs, proxy)).code === 0
    : false
  const hasUpdate = behind > 0
  let status = 'up-to-date'
  if (repo.dirty) status = 'dirty'
  else if (hasUpdate && ahead > 0) status = 'diverged'
  else if (hasUpdate && ancestor) status = 'update-available'
  else if (ahead > 0) status = 'ahead'
  else if (hasUpdate) status = 'diverged'
  return {
    ...base,
    remoteVersion: remoteManifest?.version ?? '',
    remoteSha,
    ahead,
    behind,
    commits,
    hasUpdate,
    status,
  }
}

/**
 * Fetch and fast-forward one clean repository.
 * @param {string} dir - repository directory.
 * @param {{ timeoutMs?: number }} [options] - command bound.
 * @returns {Promise<{ ok: boolean, fromSha: string, toSha: string, changedFiles: string[], error: string|undefined }>}
 */
export async function fastForward(dir, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 20000
  const proxy = typeof options.proxy === 'string' ? options.proxy : ''
  const repo = await inspectRepo(dir, timeoutMs, proxy)
  if (!repo.isGit) return { ok: false, fromSha: '', toSha: '', changedFiles: [], error: '不是 Git 仓库' }
  if (repo.dirty) return { ok: false, fromSha: repo.head, toSha: '', changedFiles: [], error: '工作树有未提交改动，已拒绝更新' }
  const branch = repo.branch
  if (branch === '' || branch === 'HEAD') return { ok: false, fromSha: repo.head, toSha: '', changedFiles: [], error: '当前处于分离 HEAD 状态，已拒绝更新' }
  const fetch = await runGit(dir, ['fetch', '--quiet', '--prune', 'origin', branch], timeoutMs, proxy)
  if (fetch.code !== 0) return { ok: false, fromSha: repo.head, toSha: '', changedFiles: [], error: fetch.error ?? 'git fetch 失败' }
  const ancestor = await runGit(dir, ['merge-base', '--is-ancestor', 'HEAD', 'FETCH_HEAD'], timeoutMs, proxy)
  if (ancestor.code !== 0) return { ok: false, fromSha: repo.head, toSha: '', changedFiles: [], error: '远端不是本地祖先，无法快进；请先处理本地提交' }
  const toSha = (await runGit(dir, ['rev-parse', 'FETCH_HEAD'], timeoutMs, proxy)).stdout.trim()
  if (toSha === '' || toSha === repo.head) {
    return { ok: true, fromSha: repo.head, toSha: repo.head, changedFiles: [], error: undefined }
  }
  const merge = await runGit(dir, ['merge', '--ff-only', 'FETCH_HEAD'], timeoutMs, proxy)
  if (merge.code !== 0) return { ok: false, fromSha: repo.head, toSha: '', changedFiles: [], error: merge.error ?? 'git merge 失败' }
  const diff = await runGit(dir, ['diff', '--name-only', repo.head, toSha], timeoutMs, proxy)
  const changedFiles = diff.code === 0 ? diff.stdout.split('\n').map(line => line.trim()).filter(Boolean) : []
  return { ok: true, fromSha: repo.head, toSha, changedFiles, error: undefined }
}

/**
 * Return a repository to a commit recorded before an update, used only when a
 * post-update step fails and `autoRollback` is on.
 * @param {string} dir - repository directory.
 * @param {string} sha - commit to restore.
 * @param {number} timeoutMs - bound.
 * @returns {Promise<boolean>} whether the reset succeeded.
 */
export async function resetHard(dir, sha, timeoutMs) {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) return false
  const result = await runGit(dir, ['reset', '--hard', sha], timeoutMs)
  return result.code === 0
}

/**
 * Clone a repository into a new directory.
 * @param {string} url - HTTPS repository URL.
 * @param {string} target - absolute destination that must not exist.
 * @param {number} timeoutMs - clone bound.
 * @returns {Promise<{ ok: boolean, error: string|undefined }>}
 */
export async function cloneRepo(url, target, timeoutMs, proxy) {
  return new Promise(resolve => {
    execFile('git', [...proxyArgs(proxy), 'clone', '--quiet', url, target], {
      timeout: timeoutMs,
      maxBuffer: MAX_BUFFER,
      env: { ...process.env, ...gitEnv(proxy) },
      windowsHide: true,
    }, (error, _stdout, stderr) => {
      if (error === null) return resolve({ ok: true, error: undefined })
      const timedOut = Boolean(error.killed || error.signal === 'SIGTERM')
      resolve({ ok: false, error: timedOut ? `克隆超时（${timeoutMs}ms）` : String(stderr || error.message).trim().split('\n').slice(-3).join(' ') })
    })
  })
}

/**
 * Whether an error text looks like a transport failure worth retrying without
 * the proxy. Covers git stderr wording and the Node/pnpm network error codes
 * (ECONNREFUSED, ETIMEDOUT, fetch failed, …) so a proxy outage also falls back
 * for dependency installs.
 * @param {unknown} text - error text reported by git or pnpm.
 * @returns {boolean} true when a direct retry may succeed.
 */
export function looksLikeNetworkError(text) {
  if (typeof text !== 'string') return false
  return /(超时|timed out|timeout|TLS|GnuTLS|unable to access|could not resolve|Connection (refused|reset|closed)|Failed to connect|SSL|RPC failed|early EOF|non-properly terminated|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|getaddrinfo)/i.test(text)
}

/**
 * Read the lockfile's recorded `autoInstallPeers` setting.
 *
 * A frozen install (pnpm runs frozen when `CI` is set) rejects a lockfile whose
 * `settings.autoInstallPeers` differs from the effective pnpm config. The
 * recorded value is passed to pnpm explicitly so the install always matches the
 * lockfile the repository ships, regardless of the user's global pnpm config.
 * CRLF line endings (Windows checkouts) are normalized before matching.
 * @param {string} dir - package directory that may hold pnpm-lock.yaml.
 * @returns {Promise<boolean|null>} the recorded value, or null when absent.
 */
export async function lockfileAutoInstallPeers(dir) {
  try {
    const text = (await readFile(join(dir, 'pnpm-lock.yaml'), 'utf8')).replace(/\r\n?/g, '\n')
    const settings = /^settings:[ \t]*\n((?:[ \t]+[^\n]*\n)*)/m.exec(text)?.[1] ?? ''
    const match = /^[ \t]+autoInstallPeers:[ \t]*(true|false)[ \t]*$/m.exec(settings)
    return match === null ? null : match[1] === 'true'
  } catch {
    return null
  }
}

/**
 * Pick the most informative line(s) out of pnpm's failure output.
 * @param {unknown} output - combined stdout/stderr of a failed install.
 * @returns {string} one-line summary, at most 300 characters.
 */
export function summarizeInstallError(output) {
  const lines = String(output ?? '').split('\n').map(line => line.trim()).filter(line => line !== '')
  const error = lines.find(line => /ERR_PNPM_|^Error:.*ERR_/i.test(line)) ?? lines.find(line => line.startsWith('×')) ?? ''
  const detail = lines.find(line => line.startsWith('╰─▶')) ?? ''
  const summary = [
    error.replace(/^Error:[ \t]*/i, ''),
    detail.replace(/^╰─▶[ \t]*/, ''),
  ].filter(Boolean).join(' — ')
  return (summary || lines.slice(-1)[0] || '未知错误').slice(0, 300)
}

/**
 * Install a linked package's own dependencies after its manifest changed.
 * @param {string} dir - plugin directory holding pnpm-lock.yaml or node_modules.
 * @param {number} timeoutMs - bound for pnpm.
 * @param {string} [proxy] - proxy URL, '' for direct.
 * @returns {Promise<{ ok: boolean, output: string, error?: string }>}
 */
export async function pnpmInstall(dir, timeoutMs, proxy) {
  const autoInstallPeers = await lockfileAutoInstallPeers(dir)
  const args = ['install', '--prefer-offline']
  if (autoInstallPeers !== null) args.push(`--config.autoInstallPeers=${autoInstallPeers}`)
  return new Promise(resolve => {
    execFile('pnpm', args, {
      cwd: dir,
      timeout: timeoutMs,
      maxBuffer: MAX_BUFFER,
      env: { ...process.env, CI: '1', ...(typeof proxy === 'string' && proxy !== '' ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, http_proxy: proxy, https_proxy: proxy } : {}) },
      windowsHide: true,
    }, (error, stdout, stderr) => {
      const output = `${stdout ?? ''}${stderr ?? ''}`.trim().split('\n').slice(-12).join('\n')
      resolve({ ok: error === null, output, error: error === null ? undefined : summarizeInstallError(output) })
    })
  })
}
