/**
 * Discovery of locally linked plugins.
 *
 * Two sources describe the same thing from opposite directions:
 *  - the profile manifest's `link:` / `file:` dependencies (what DSH actually loads),
 *  - the configured scan roots (what exists on disk).
 *
 * A directory in both is installed; a directory only in the manifest is missing;
 * a directory only on disk is installable. Rebuilding rows on every read keeps
 * the panel honest when someone edits the profile or moves a directory by hand.
 * @module dsh-local-plugin-manager/discovery
 */
import { readFile, readdir, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'

/** Absolute plugin directory from a `link:` / `file:` dependency spec, or null. */
export function localSpecPath(spec) {
  if (typeof spec !== 'string') return null
  const match = /^(?:link|file):(.+)$/i.exec(spec.trim())
  if (match === null) return null
  let path = match[1]
  try { path = decodeURIComponent(path) } catch {}
  return isAbsolute(path) ? path : null
}

/** Read a JSON file, or null. */
async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

/** Whether a path exists as a directory. */
async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/**
 * Read the profile's local dependencies.
 * @param {string} profileDir - profile directory holding package.json.
 * @returns {Promise<Array<{ alias: string, dir: string, spec: string }>>}
 */
export async function readLocalDependencies(profileDir) {
  const manifest = await readJson(join(profileDir, 'package.json'))
  const dependencies = manifest?.dependencies
  if (dependencies === null || typeof dependencies !== 'object') return []
  const found = []
  for (const [alias, spec] of Object.entries(dependencies)) {
    const dir = localSpecPath(spec)
    if (dir !== null) found.push({ alias, dir, spec })
  }
  return found
}

/**
 * List top-level directories under each scan root that contain a package.json.
 * @param {string[]} directories - absolute scan roots.
 * @returns {Promise<Array<{ dir: string, alias: string }>>}
 */
export async function scanRoots(directories) {
  const found = []
  for (const root of directories) {
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.')) continue
      const dir = join(root, entry.name)
      if (!await isDirectory(dir)) continue
      const manifest = await readJson(join(dir, 'package.json'))
      if (manifest === null) continue
      found.push({ dir, alias: basename(dir) })
    }
  }
  return found
}

/** Whether an absolute path sits directly under one of the allowed roots. */
export function isUnderRoot(dir, roots) {
  if (typeof dir !== 'string' || !isAbsolute(dir)) return false
  const target = resolve(dir)
  return roots.some(root => {
    const base = resolve(root)
    return target.startsWith(`${base}/`) && !target.slice(base.length + 1).includes('/')
  })
}

/**
 * Derive a clone directory name from a repository URL.
 * @param {string} url - HTTPS or scp-like repository URL.
 * @returns {string|null} the repository's own name, or null when unparseable.
 */
export function repoDirName(url) {
  if (typeof url !== 'string') return null
  const trimmed = url.trim().replace(/\/+$/, '').replace(/\.git$/i, '')
  const match = /(?:github\.com[/:]|git@[^:]+:)([^/]+)\/([^/]+)$/i.exec(trimmed)
  if (match === null) return null
  const name = match[2]
  return /^[A-Za-z0-9_.-]+$/.test(name) ? name : null
}

/**
 * Build the manager's rows from both sources.
 * @param {object} options - discovery inputs.
 * @param {string} options.profileDir - profile directory.
 * @param {string[]} options.directories - absolute scan roots.
 * @returns {Promise<{ rows: object[], roots: string[] }>}
 */
export async function buildRows({ profileDir, directories }) {
  const roots = directories.filter(dir => typeof dir === 'string' && isAbsolute(dir))
  const deps = await readLocalDependencies(profileDir)
  const installedDirs = new Set()
  const rows = []
  for (const dep of deps) {
    installedDirs.add(resolve(dep.dir))
    const exists = await isDirectory(dep.dir)
    const manifest = exists ? await readJson(join(dep.dir, 'package.json')) : null
    rows.push({
      name: typeof manifest?.name === 'string' && manifest.name !== '' ? manifest.name : dep.alias,
      alias: dep.alias,
      dir: dep.dir,
      installed: true,
      exists,
      localVersion: typeof manifest?.version === 'string' ? manifest.version : '',
      status: exists ? 'unknown' : 'missing-path',
    })
  }
  for (const entry of await scanRoots(roots)) {
    if (installedDirs.has(resolve(entry.dir))) continue
    const manifest = await readJson(join(entry.dir, 'package.json'))
    rows.push({
      name: typeof manifest?.name === 'string' && manifest.name !== '' ? manifest.name : entry.alias,
      alias: entry.alias,
      dir: entry.dir,
      installed: false,
      exists: true,
      localVersion: typeof manifest?.version === 'string' ? manifest.version : '',
      status: 'not-installed',
    })
  }
  rows.sort((a, b) => (Number(b.installed) - Number(a.installed)) || a.name.localeCompare(b.name))
  return { rows, roots }
}
