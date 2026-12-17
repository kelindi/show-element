// Opt-in, first compilation only. Tailwind's incremental context can retain
// utilities removed from a template, so never persist results from HMR.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// Fresh terminal panes get a new process identity even in the same project.
const transient = new Set(['XPC_SERVICE_NAME', 'SSH_AUTH_SOCK', 'REX_BLOCK', 'OSC7577_TOKEN', 'SHLVL', 'TERM_SESSION_ID'])
const directory = resolve('node_modules/.vite/show-element/styles')

function snapshot(messages, modules, started = Infinity) {
  const files = new Set(modules)
  const roots = new Map()
  for (const message of messages) {
    if (message.type === 'dependency') files.add(message.file)
    else if (message.type === 'dir-dependency') {
      // Group Tailwind's expanded extension globs, walking each tree once.
      // Complex patterns or symlinks need the project's own scanner.
      const match = /^(\*\*\/)?\*(\.\w+)$/.exec(message.glob)
      if (!match) return
      const extensions = roots.get(message.dir) ?? new Map()
      extensions.set(match[2], extensions.get(match[2]) || Boolean(match[1]))
      roots.set(message.dir, extensions)
    } else return
  }
  let count = 0
  function walk(dir, extensions, nested = false) {
    if (statSync(dir).ctimeMs >= started) return false
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (++count > 30000 || item.isSymbolicLink()) return false
      const file = join(dir, item.name)
      if (item.isDirectory()) {
        if ([...extensions.values()].includes(true) && !walk(file, extensions, true)) return false
      } else if (item.isFile()) {
        for (const [ext, deep] of extensions) {
          if ((!nested || deep) && item.name.endsWith(ext)) files.add(file)
        }
      }
    }
    return true
  }
  for (const [root, extensions] of roots) if (!walk(root, extensions)) return
  const hash = createHash('sha256')
  for (const file of [...files].sort()) {
    const stat = statSync(file, { bigint: true })
    if (!stat.isFile() || Number(stat.ctimeMs) >= started) return
    hash.update(JSON.stringify([file, String(stat.size), String(stat.ctimeNs), String(stat.mtimeNs), String(stat.ino)]))
  }
  return hash.digest('hex')
}

export function startupCache(css, from, dependencies, compiler) {
  const started = Date.now()
  const config = ['js', 'cjs', 'mjs', 'ts', 'cts', 'mts'].map(ext => resolve('tailwind.config.' + ext)).filter(existsSync)
  const env = Object.entries(process.env).filter(([name]) => !transient.has(name)).sort()
  const key = digest([1, process.version, compiler, config, css, from, dependencies, env])
  const file = join(directory, digest(from) + '.json')
  try {
    const entry = JSON.parse(readFileSync(file, 'utf8'))
    if (entry.key === key && entry.time <= started && started - entry.time < 3600000 && entry.fingerprint &&
        entry.fingerprint === snapshot(entry.output.messages, entry.modules) && entry.checksum === digest(entry.output)) {
      return { hit: entry.output }
    }
  } catch { /* Missing, stale or incomplete. Compile normally. */ }
  return {
    save(output, modules) {
      const temp = file + '.' + randomUUID()
      try {
        const fingerprint = snapshot(output.messages, modules, started)
        if (!fingerprint) return
        mkdirSync(directory, { recursive: true })
        const entry = { key, time: started, modules, fingerprint, output, checksum: digest(output) }
        writeFileSync(temp, JSON.stringify(entry), { flag: 'wx', mode: 0o600 })
        renameSync(temp, file)
      } catch {
        try { unlinkSync(temp) } catch {}
      }
    },
  }
}
