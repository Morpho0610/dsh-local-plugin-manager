/**
 * Self-test for the manager's pure logic: git probing, fast-forward, discovery
 * and preference validation, against throwaway repositories under /tmp.
 *
 * Run with `node scripts/self-test.mjs`. It needs only `git`; it never touches
 * the real profile, `/opt/dsh-plugins`, or the DSH home directory.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const results = []
function check(label, condition, detail) {
  results.push({ label, ok: Boolean(condition), detail })
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}${detail === undefined ? '' : ` — ${detail}`}`)
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function commitAll(dir, message) {
  git(dir, ['add', '-A'])
  git(dir, ['-c', 'user.name=test', '-c', 'user.email=test@example.test', 'commit', '-m', message, '--quiet'])
}

function writeManifest(dir, version) {
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({
    name: '@local/self-test-plugin',
    version,
    type: 'module',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2)}\n`)
}

const root = mkdtempSync(join(tmpdir(), 'dsh-lpm-selftest-'))
const remote = join(root, 'remote.git')
const work = join(root, 'work')
const upstream = join(root, 'upstream')

try {
  execFileSync('git', ['init', '--bare', '--quiet', '-b', 'main', remote])
  execFileSync('git', ['clone', '--quiet', remote, work])
  writeManifest(work, '1.0.0')
  writeFileSync(join(work, 'cordis.patch.yml'), '- insert: []\n')
  commitAll(work, 'init')
  git(work, ['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])

  const { checkRepo, fastForward, readManifest, looksLikeNetworkError, lockfileAutoInstallPeers, summarizeInstallError } = await import('../lib/git.mjs')
  const { buildRows, repoDirName, isUnderRoot } = await import('../lib/discovery.mjs')
  const { readPrefs, mergePrefs, writePrefs, DEFAULT_PREFS } = await import('../lib/prefs.mjs')

  let row = await checkRepo(work, { timeoutMs: 15000 })
  check('初始状态 up-to-date', row.status === 'up-to-date', row.status)
  check('本地版本读取', row.localVersion === '1.0.0', row.localVersion)
  check('远端版本读取', row.remoteVersion === '1.0.0', row.remoteVersion)
  check('识别 bundle 清单', row.isBundle === true)

  execFileSync('git', ['clone', '--quiet', remote, upstream])
  writeManifest(upstream, '1.0.1')
  appendFileSync(join(upstream, 'notes.md'), 'change\n')
  commitAll(upstream, 'feat: 1.0.1')
  git(upstream, ['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])

  row = await checkRepo(work, { timeoutMs: 15000 })
  check('检出可更新', row.status === 'update-available', row.status)
  check('版本差异可见', row.localVersion === '1.0.0' && row.remoteVersion === '1.0.1', `${row.localVersion} -> ${row.remoteVersion}`)
  check('落后提交列入清单', row.behind === 1 && row.commits.length === 1, `${row.behind}/${row.commits.length}`)
  check('hasUpdate 为真', row.hasUpdate === true)

  const ff = await fastForward(work, { timeoutMs: 15000 })
  check('快进成功', ff.ok === true, ff.error)
  check('快进后版本更新', (await readManifest(work))?.version === '1.0.1')
  check('变更文件含 manifest', ff.changedFiles.includes('package.json'), ff.changedFiles.join(','))
  row = await checkRepo(work, { timeoutMs: 15000 })
  check('复查 up-to-date', row.status === 'up-to-date', row.status)

  appendFileSync(join(work, 'package.json'), '\n')
  row = await checkRepo(work, { timeoutMs: 15000 })
  check('脏工作树被识别', row.status === 'dirty', row.status)
  const dirtyFf = await fastForward(work, { timeoutMs: 15000 })
  check('脏工作树拒绝更新', dirtyFf.ok === false && /未提交/.test(dirtyFf.error ?? ''), dirtyFf.error)
  git(work, ['checkout', '--quiet', '--', 'package.json'])

  appendFileSync(join(work, 'local.md'), 'local\n')
  commitAll(work, 'local commit')
  row = await checkRepo(work, { timeoutMs: 15000 })
  check('本地领先被识别', row.status === 'ahead', row.status)

  writeManifest(upstream, '1.0.2')
  commitAll(upstream, 'feat: 1.0.2')
  git(upstream, ['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
  row = await checkRepo(work, { timeoutMs: 15000 })
  check('分叉被识别', row.status === 'diverged', row.status)
  const divergedFf = await fastForward(work, { timeoutMs: 15000 })
  check('分叉拒绝更新', divergedFf.ok === false)

  const stray = join(root, 'stray-plugin')
  mkdirSync(stray)
  writeManifest(stray, '0.1.0')

  const profileDir = join(root, 'profile')
  mkdirSync(profileDir)
  writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
    name: 'test-profile',
    dependencies: {
      '@local/self-test-plugin': `link:${work}`,
      '@local/gone-plugin': `link:${join(root, 'gone-plugin')}`,
    },
  }, null, 2)}\n`)
  const { rows } = await buildRows({ profileDir, directories: [root] })
  const installedRow = rows.find(item => item.dir === work)
  const missingRow = rows.find(item => item.alias === '@local/gone-plugin')
  const uninstalledRow = rows.find(item => item.dir === stray)
  check('已安装行被识别', installedRow?.installed === true && installedRow.exists === true)
  check('缺失路径行被识别', missingRow?.status === 'missing-path' && missingRow.exists === false, missingRow?.status)
  check('未安装目录被识别', uninstalledRow?.installed === false && uninstalledRow.status === 'not-installed', uninstalledRow?.status)
  check('仓库名解析', repoDirName('https://github.com/Morpho0610/dsh-local-plugin-manager.git') === 'dsh-local-plugin-manager')
  check('非法 host 拒绝解析', repoDirName('https://example.com/a/b') === null)
  check('目录白名单', isUnderRoot(join(root, 'sub'), [root]) === true && isUnderRoot(root, [root]) === false)

  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = join(root, 'dsh-home')
  check('偏好默认值', JSON.stringify(readPrefs()) === JSON.stringify(DEFAULT_PREFS), JSON.stringify(readPrefs()))
  writePrefs({ autoUpdate: true, checkIntervalMinutes: 720 })
  check('偏好持久化', readPrefs().autoUpdate === true && readPrefs().checkIntervalMinutes === 720)
  check('偏好合并校验', mergePrefs({ checkIntervalMinutes: 360 }).checkIntervalMinutes === 360)
  let rejected = false
  try { mergePrefs({ checkIntervalMinutes: 60 }) } catch { rejected = true }
  check('非法周期被拒绝', rejected)

  // Lockfile setting parsing (LF/CRLF) and pnpm error summarising.
  const lockDir = join(root, 'lockfile-test')
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(join(lockDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: false\n")
  check('lockfile 读取 autoInstallPeers', (await lockfileAutoInstallPeers(lockDir)) === false)
  writeFileSync(join(lockDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\r\n\r\nsettings:\r\n  autoInstallPeers: false\r\n")
  check('lockfile CRLF 仍可读取', (await lockfileAutoInstallPeers(lockDir)) === false)
  writeFileSync(join(lockDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n")
  check('lockfile autoInstallPeers=true', (await lockfileAutoInstallPeers(lockDir)) === true)
  writeFileSync(join(lockDir, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
  check('lockfile 无该设置返回 null', (await lockfileAutoInstallPeers(lockDir)) === null)
  rmSync(join(lockDir, 'pnpm-lock.yaml'))
  check('缺少 lockfile 返回 null', (await lockfileAutoInstallPeers(lockDir)) === null)

  const summary = summarizeInstallError('Error: ERR_PNPM_LOCKFILE_CONFIG_MISMATCH\n\n  × installing dependencies\n  ╰─▶ Cannot proceed with the frozen installation\n  help: Update your lockfile')
  check('安装错误摘要取 ERR 行', /^ERR_PNPM_LOCKFILE_CONFIG_MISMATCH — Cannot proceed/.test(summary), summary)
  check('空安装输出有默认摘要', summarizeInstallError('') === '未知错误')
  check('网络错误识别 ECONNREFUSED', looksLikeNetworkError('connect ECONNREFUSED 127.0.0.1:7890') === true)
  check('网络错误识别 fetch failed', looksLikeNetworkError('ERR_PNPM_META_FETCH_FAIL — fetch failed') === true)
  check('网络错误识别 ETIMEDOUT', looksLikeNetworkError('ERR_PNPM_FETCH ETIMEDOUT') === true)
  check('配置错误不触发代理回退', looksLikeNetworkError('ERR_PNPM_LOCKFILE_CONFIG_MISMATCH — Cannot proceed with the frozen installation') === false)
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
} finally {
  rmSync(root, { recursive: true, force: true })
}

const failed = results.filter(item => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) {
  console.error(failed.map(item => `- ${item.label}`).join('\n'))
  process.exitCode = 1
}
