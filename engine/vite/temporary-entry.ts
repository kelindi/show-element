import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, join } from 'node:path'

const prefix = 'element-preview-'
const marker = '.element-owner.json'
const generated = ['entry.jsx', 'index.html', 'component.html']

function readOwner(dir: string) {
  const path = join(dir, marker)
  if (!lstatSync(path).isFile()) return null
  const owner = JSON.parse(readFileSync(path, 'utf8'))
  if (owner.tool !== 'element-v1' || owner.host !== hostname() || !Number.isSafeInteger(owner.pid) || owner.pid < 1) return null
  return owner as { pid: number; id: string }
}

function removeOwned(dir: string, id: string) {
  try {
    if (!lstatSync(dir).isDirectory() || readOwner(dir)?.id !== id) return
    // Leave any files the user placed here intact, including replacements without our signature.
    for (const name of generated) {
      const path = join(dir, name)
      if (!existsSync(path)) continue
      if (lstatSync(path).isFile() && readFileSync(path, 'utf8').startsWith(signature(name, id))) unlinkSync(path)
    }
    unlinkSync(join(dir, marker))
    if (!readdirSync(dir).length) rmdirSync(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('Element could not clean up', dir, error)
  }
}

function signature(name: string, id: string) {
  return name.endsWith('.html') ? '<!doctype html><!-- show-element:' + id + ' -->' : '// show-element:' + id + '\n'
}

function recoverStaleEntries(root: string) {
  for (const item of readdirSync(root, { withFileTypes: true })) {
    if (!item.isDirectory() || !item.name.startsWith(prefix)) continue
    const dir = join(root, item.name)
    try {
      const owner = readOwner(dir)
      if (!owner) continue
      try {
        process.kill(owner.pid, 0)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') removeOwned(dir, owner.id)
      }
    } catch {
      /* An unrelated folder or another process cleaning up. */
    }
  }
}

export function temporaryEntry(root: string, id: string) {
  recoverStaleEntries(root)
  const dir = mkdtempSync(join(root, prefix))
  try {
    writeFileSync(join(dir, marker), JSON.stringify({ tool: 'element-v1', host: hostname(), pid: process.pid, id }), { flag: 'wx' })
  } catch (error) {
    rmdirSync(dir)
    throw error
  }
  const cleanup = () => removeOwned(dir, id)
  process.once('exit', cleanup)
  return {
    dir,
    name: basename(dir),
    write(name: 'entry.jsx' | 'index.html' | 'component.html', content: string) {
      writeFileSync(join(dir, name), signature(name, id) + content, { flag: 'wx' })
    },
    close() {
      cleanup()
      process.off('exit', cleanup)
    },
  }
}
