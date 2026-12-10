#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'

try {
  const { main } = await tsImport('../server.ts', import.meta.url)
  await main(process.argv.slice(2))
} catch (error) {
  console.error('element:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}
