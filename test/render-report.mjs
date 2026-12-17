// Local, self-contained HTML. No dependency on Playwright or a running server.
import { pathToFileURL } from 'node:url'
import { identity, readAudit } from './audit-results.mjs'

export async function report(paths) {
  if (!paths.length) throw Error('Usage: node test/render-report.mjs audit.jsonl [retry.jsonl ...] > report.html')
  const latest = new Map()
  let origin
  for (const [i, path] of paths.entries()) {
    for (const row of await readAudit(path, i > 0)) {
      // Never copy arbitrary links or markup from diagnostics into the page.
      let linked = false
      if (typeof row.url === 'string' && URL.canParse(row.url)) {
        const url = new URL(row.url)
        if (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port &&
            url.pathname === '/__show_element__/' && !url.username && !url.password) {
          origin = url.origin
          linked = true
        }
      }
      const key = identity(row.file, row.export)
      const previous = latest.get(key)
      const details = [row.error?.title, row.error?.message, row.message]
      if (previous) details.push('Retested after ' + previous.status)
      if (row.retried) details.push('Frame retried')
      if (row.reloads) details.push('Reloads ' + row.reloads)
      if (Array.isArray(row.providers)) details.push(...row.providers)
      latest.set(key, {
        file: row.file, name: row.export, status: row.status,
        ms: Number.isFinite(row.ms) ? row.ms : null,
        detail: details.filter(item => typeof item === 'string' && item).join(' · '),
        linked,
      })
    }
  }
  const data = JSON.stringify({origin, rows: [...latest.values()]}).replaceAll('<', '\\u003c')
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Render coverage · Element</title>
<style>
:root{color-scheme:light dark;--line:light-dark(#e3e3e6,#39393c);--muted:light-dark(#606065,#adadb4);--accent:light-dark(#2457a6,#99bfff)}
body{max-width:1080px;margin:5vh auto;padding:0 4vw;font:14px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
h1{font-size:26px;letter-spacing:-.035em;margin:4px 0}small{font-weight:600;color:var(--muted);letter-spacing:.08em}
p{color:var(--muted);margin:4px 0 18px}form,nav{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}
button,input,select{color:inherit;font:inherit;background:Canvas;border:1px solid var(--line);border-radius:8px;padding:7px 11px}
button,select{cursor:pointer}button[aria-pressed=true]{background:CanvasText;color:Canvas}input{flex:1;min-width:150px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-weight:500;color:var(--muted);font-size:13px}
td,th{vertical-align:top;border-bottom:1px solid var(--line);padding:12px 8px}td:first-child{width:1%;font-weight:550}
td:nth-child(2){overflow-wrap:anywhere}td:last-child,th:last-child{text-align:right;white-space:nowrap;width:1%}
a{color:inherit;text-decoration:none}a:hover{text-decoration:underline;color:var(--accent)}td div{color:var(--muted);font-size:13px;margin-top:3px}
.output{color:light-dark(#177042,#8edda6)}.error,.unconfirmed{color:light-dark(#b02620,#ff9390)}
#more{display:block;margin:20px auto}[hidden]{display:none!important}
</style>
<small>ELEMENT</small><h1>Render coverage</h1><p id="summary"></p>
<nav aria-label="Filter results"></nav>
<form role="search"><input type="search" aria-label="Search results" placeholder="Search files, exports, providers or errors">
<select aria-label="Sort results"><option>Issues first</option><option>Slowest first</option><option>File name</option></select></form>
<p id="count" role="status"></p>
<table><thead><tr><th>Result</th><th>Component</th><th>First report</th></tr></thead><tbody></tbody></table>
<button id="more">Show more</button>
<p>Output means the preview had measurable content. Empty can be intentional. Timings include page navigation and can vary with concurrent work. Links require the local preview server.</p>
<script>(${viewer})(${data})</script></html>`
}

function viewer({ origin, rows }) {
  const find = selector => document.querySelector(selector)
  const labels = { all: 'All', error: 'Error', unconfirmed: 'Unconfirmed', empty: 'Empty', output: 'Output' }
  const rank = Object.keys(labels)
  const times = rows.map(row => row.ms).filter(Number.isFinite).sort((a, b) => a - b)
  const percentile = p => times[Math.ceil(times.length * p) - 1] + ' ms'
  find('#summary').textContent = new Set(rows.map(row => row.file)).size + ' files · ' + rows.length + ' previews' +
    (times.length ? ' · Median ' + percentile(0.5) + ' · P95 ' + percentile(0.95) : '')
  let status = 'all'
  let matches
  let displayed
  for (const key of rank) {
    const button = document.createElement('button')
    const count = key === 'all' ? rows.length : rows.filter(row => row.status === key).length
    button.textContent = labels[key] + ' ' + count
    button.value = key
    button.onclick = () => { status = key; filter() }
    find('nav').append(button)
  }
  for (const row of rows) row.search = [row.file, row.name, row.detail].join(' ').toLowerCase()
  function filter() {
    for (const button of document.querySelectorAll('nav button')) button.setAttribute('aria-pressed', String(button.value === status))
    const words = find('input').value.trim().toLowerCase().split(/\s+/)
    const sort = find('select').selectedIndex
    matches = rows.filter(row => (status === 'all' || row.status === status) && words.every(word => row.search.includes(word)))
    matches.sort((a, b) => {
      const difference = sort === 0 ? rank.indexOf(a.status) - rank.indexOf(b.status)
        : sort === 1 ? (b.ms ?? -1) - (a.ms ?? -1) : 0
      return difference || a.file.localeCompare(b.file) || (a.name ?? '').localeCompare(b.name ?? '')
    })
    displayed = 0
    find('tbody').replaceChildren()
    more()
  }
  function more() {
    const body = find('tbody')
    for (const row of matches.slice(displayed, displayed + 100)) {
      const tr = body.insertRow()
      const result = tr.insertCell()
      result.className = row.status
      result.textContent = labels[row.status]
      const info = tr.insertCell()
      const title = document.createElement('a')
      title.textContent = row.file + (row.name ? ' · ' + row.name : '')
      if (origin && row.linked) {
        const url = new URL('/__show_element__/', origin)
        url.searchParams.set('path', row.file)
        url.searchParams.set('tree', '1')
        if (row.name) url.searchParams.set('export', row.name)
        title.href = url.href
        title.target = '_blank'
        title.rel = 'noopener noreferrer'
      }
      info.append(title)
      if (row.detail) info.append(Object.assign(document.createElement('div'), { textContent: row.detail }))
      tr.insertCell().textContent = row.ms === null ? '—' : row.ms + ' ms'
      displayed++
    }
    find('#count').textContent = matches.length ? 'Showing ' + displayed + ' of ' + matches.length : 'No matching previews'
    find('#more').hidden = displayed >= matches.length
  }
  find('form').onsubmit = event => event.preventDefault()
  find('input').oninput = find('select').onchange = filter
  find('#more').onclick = more
  filter()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await report(process.argv.slice(2)))
}
