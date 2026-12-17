import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// Each explicit port needs its own mutable optimizer directory. A previous
// port's completed bundle can seed a new one at the same relative depth.
// Never import it directly: Vite still checks its config and lockfile hashes.
export async function seedOptimizerCache(target: string) {
  const base = dirname(target)
  let staging: string | undefined
  try {
    const ports = await readdir(base, { withFileTypes: true })
    if (ports.some(entry => join(base, entry.name) === target)) return
    const sources = await Promise.all(ports.filter(entry => entry.isDirectory() && /^port-\d+$/.test(entry.name)).map(async entry => {
      const dir = join(base, entry.name, 'deps')
      const stat = await lstat(dir).catch(() => null)
      return stat?.isDirectory() ? { dir, stat } : undefined
    }))
    const source = sources.filter(item => !!item).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0]
    if (!source) return
    const files = await readdir(source.dir, { withFileTypes: true })
    if (files.length > 2048 || files.some(file => !file.isFile() || !/^(?:_metadata\.json|package\.json|.+\.js(?:\.map)?)$/.test(file.name))) return
    const names = new Set(files.map(file => file.name))
    if (!names.has('_metadata.json') || !names.has('package.json')) return
    // Reject oversize or incomplete caches before writing any data.
    let bytes = 0
    for (let i = 0; i < files.length; i += 32) {
      const stats = await Promise.all(files.slice(i, i + 32).map(file => lstat(join(source.dir, file.name))))
      for (const stat of stats) {
        bytes += stat.size
        if (!stat.isFile() || bytes > 80 * 1024 * 1024) return
      }
    }
    const metadata = JSON.parse(await readFile(join(source.dir, '_metadata.json'), 'utf8'))
    if (!metadata.hash || !metadata.optimized || !metadata.chunks) return
    for (const record of Object.values<{file: string}>(metadata.optimized)) {
      if (!names.has(record.file)) return
    }
    // Vite flattens dots in a chunk's metadata file name, while esbuild
    // can write the original chunk ID (e.g. server.browser-HASH.js).
    for (const [id, record] of Object.entries<{file: string}>(metadata.chunks)) {
      if (!names.has(record.file) && !names.has(id + '.js')) return
    }
    staging = await mkdtemp(join(base, '.element-seed-'))
    const dest = join(staging, 'deps')
    await mkdir(dest)
    // Prefer copy-on-write. Hard links would let edits on one port mutate
    // another. Bound the fallback copy on filesystems without cloning.
    for (let i = 0; i < files.length; i += 16) {
      const batch = await Promise.allSettled(files.slice(i, i + 16).map(file =>
        copyFile(join(source.dir, file.name), join(dest, file.name), constants.COPYFILE_FICLONE)
      ))
      if (batch.some(result => result.status === 'rejected')) return
    }
    // The source optimizer may have published a replacement mid-copy.
    const after = await lstat(source.dir)
    if (after.ino !== source.stat.ino || after.mtimeMs !== source.stat.mtimeMs) return
    await rename(staging, target)
    staging = undefined
  } catch {
    // No previous server, an interrupted write, or another concurrent
    // launch: let Vite initialize the port normally.
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
