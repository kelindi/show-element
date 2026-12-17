import test from 'node:test'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'
import { browserPages, makeTempDir, linkDeps, writeFiles, startCli } from './helpers.mjs'

const { previewRoutePage } = await tsImport('../engine/next-transforms.ts', import.meta.url)
const newPage = browserPages()

test('route input lowering stays out of server loaders, actions, and unrelated components', () => {
  const file = 'src/app/[slug]/page.tsx'
  const page = 'export default async function Page({params}) { return <p>{(await params).slug}</p> }'
  for (const body of [
    'await fetch("/data")', 'return await query(params)', 'return process.env.SECRET',
    'await cookies()', 'return <p>{load()}</p>', 'return (await params).slug + await other',
    '"use server"; return (await params).slug', 'params.key = 1; return await params',
  ]) {
    const code = 'export default async function Page({params}) { ' + body + ' }'
    assert.equal(previewRoutePage(code, file), code)
  }
  for (const prefix of ['import "server-only";', 'import { cookies } from "next/headers";', '"use client";']) {
    assert.equal(previewRoutePage(prefix + page, file), prefix + page)
  }
  assert.equal(previewRoutePage(page, 'src/components/page.tsx'), page)
  assert.match(previewRoutePage(page, file), /params = {"slug":"example"}/)
  const sync = 'export default function Page({params: {id}}) { return <p>{id}</p> }'
  assert.match(previewRoutePage(sync, 'app/[id]/page.js'), /params: {id} = {"id":"1"}/)
})

test('Next route inputs preview in Chromium and explicit props override examples', {timeout:30000}, async t => {
  const project = await makeTempDir(t, 'element-route-inputs-')
  await linkDeps(project)
  const file = 'src/app/[id]/[...parts]/page.tsx'
  await writeFiles(project, {
    'package.json':'{"name":"routes","dependencies":{"next":"*","react":"*","react-dom":"*"}}',
    [file]: `export default async function Page({params: route, searchParams}) {
      const {id, parts} = await route
      return <p>{id}/{parts[0]}/{(await searchParams).sort || 'none'}</p>
    }`,
    'src/app/[slug]/page.js': `export default async function Page(props) {
      const params = await props.params
      return <h1>{params.slug}</h1>
    }`,
  })
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  const directory = await startCli(t, project, [])
  const frame = page.frameLocator('iframe')
  for (const [path, text] of [[file, '1/example/none'], ['src/app/[slug]/page.js', 'example']]) {
    await page.goto(new URL('/__show_element__/?path='+encodeURIComponent(path),directory.url).href)
    await frame.getByText(text,{exact:true}).waitFor()
  }
  const props = {params:{id:'42',parts:['docs']},searchParams:{sort:'new'}}
  const custom = await startCli(t, project, [file, '--props', JSON.stringify(props)])
  await page.goto(custom.url)
  await frame.getByText('42/docs/new',{exact:true}).waitFor()
})
