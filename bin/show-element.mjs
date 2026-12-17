#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import module from 'node:module'
import { extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

async function loadServer(entry) {
  // Older Node 22 releases lack synchronous loader hooks.
  if (!module.registerHooks) {
    const { tsImport } = await import('tsx/esm/api')
    return tsImport(entry, import.meta.url)
  }
  // Compile only Element's own TS. Keep dependencies on Node's native loader and remove
  // the hooks before loading any app config, plugins or other project code.
  // Transpile in one native job while Node loads the server's largest dependencies.
  // Separate outputs preserve module-relative asset paths and native package resolution.
  const { build } = await import('esbuild')
  const root = fileURLToPath(new URL('../', import.meta.url))
  const mcp = entry === '../engine/mcp.ts'
  const [result] = await Promise.all([
    build({
      absWorkingDir: root,
      entryPoints: mcp ? ['engine/*.ts'] : ['server.ts', 'engine/**/*.ts'],
      outbase: '.', outdir: '.', outExtension: { '.js': '.ts' }, write: false,
      format: 'esm', platform: 'node', target: 'node22',
      tsconfigRaw: {}, logLevel: 'silent',
    }),
    ...(mcp ? [] : [import('vite'), import('typescript')]),
  ])
  const compiled = new Map(result.outputFiles.map(file => [pathToFileURL(file.path).href, file.text]))
  const hooks = module.registerHooks({
    resolve(id, context, next) {
      if (compiled.has(context.parentURL) && id.startsWith('.') && !extname(id)) return next(id + '.ts', context)
      return next(id, context)
    },
    load(url, context, next) {
      const source = compiled.get(url)
      return source === undefined ? next(url, context) : { format: 'module', source, shortCircuit: true }
    },
  })
  try {
    return await import(entry)
  } finally {
    hooks.deregister()
  }
}

const args = process.argv.slice(2)
try {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    process.stdout.write(readFileSync(new URL('./usage.txt', import.meta.url)))
  } else if (args.length === 1 && ['-v', '--version'].includes(args[0])) {
    console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  } else {
    // Node 22.8+ can reuse compiled dependencies across preview launches.
    module.enableCompileCache?.()
    const { main } = await loadServer(args[0] === 'mcp' ? '../engine/mcp.ts' : '../server.ts')
    await main(args)
  }
} catch (error) {
  console.error('element:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}
