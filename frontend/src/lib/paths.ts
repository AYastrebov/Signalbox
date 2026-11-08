// Paths on the hub's machine (POSIX). shoes runs in the config dir (the supervisor's working
// directory), so a relative path in an entry resolves there. One resolver for every form check
// that compares paths and every place that shows where one resolves.
import type { HubDirs } from '../types/hub'

/**
 * `path` with `.`, `..`, repeated and trailing slashes folded, a relative one resolved against
 * `dir` (control/store.rs absolute_path at shoes v0.3.7, which canonicalizes the parent; symlinks
 * aside, the same file). Without a `dir` a relative path stays relative, still folded, so
 * `./x` and `x/` compare equal to `x`.
 */
export function resolvePath(path: string, dir = ''): string {
  const full = path.startsWith('/') || !dir ? path : `${dir}/${path}`
  const rooted = full.startsWith('/')
  const parts: string[] = []
  for (const p of full.split('/')) {
    if (p === '' || p === '.') continue
    if (p !== '..') parts.push(p)
    else if (parts.length && parts[parts.length - 1] !== '..') parts.pop()
    else if (!rooted) parts.push(p)
  }
  return rooted ? `/${parts.join('/')}` : parts.join('/') || '.'
}

/** Whether two paths in entries name the same file or directory, given the config dir. */
export const samePath = (a: string, b: string, configDir?: string) => resolvePath(a, configDir) === resolvePath(b, configDir)

/** Where a relative path resolves under the config dir, for display; null for an absolute one or when the dirs are unknown. */
export function resolvedPath(path: string, dirs: HubDirs | null | undefined): string | null {
  if (!path || path.startsWith('/') || !dirs) return null
  return resolvePath(path, dirs.config)
}
