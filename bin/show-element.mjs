#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'

const args = process.argv.slice(2)
try {
  // The MCP server runs for a whole chat session, so it loads only its own modules, not the preview server's.
  const { main } = await tsImport(args[0] === 'mcp' ? '../engine/mcp.ts' : '../server.ts', import.meta.url)
  await main(args)
} catch (error) {
  console.error('element:', error instanceof Error ? error.message : error)
  process.exitCode = 1
}
