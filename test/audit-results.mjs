import { readFile } from 'node:fs/promises'

export const identity = (file, name) => JSON.stringify([file, name])

export async function readAudit(path, allowEmpty = false) {
  const lines = (await readFile(path, 'utf8')).split('\n')
  const rows = []
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch {}
    if (!row || typeof row.file !== 'string' || !row.file ||
        !(row.export === null || typeof row.export === 'string') ||
        !['output', 'empty', 'error', 'unconfirmed'].includes(row.status)) {
      throw Error('Invalid audit record at ' + path + ':' + (i + 1))
    }
    rows.push(row)
  }
  if (!rows.length && !allowEmpty) throw Error('Empty audit file. Save the new results to a different path.')
  return rows
}
