import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, makeReactProject, startCli } from './helpers.mjs'

const newPage = browserPages()

test('a circular class registry retries from its static importer and reuses that order for siblings', {timeout:30000}, async t => {
  const card = name => `
    import { Deck } from './Deck'
    export class ${name} extends Deck {
      static slides() { return [First, Last] }
      static label() { return "${name}" }
      static unsafe() { window.called = true; return [First] }
    }
    class First extends Deck { render() { return <p>First slide</p> } }
    class Last extends Deck { render() { return <p>Last slide</p> } }
  `
  const app = await makeReactProject(t, 'element-cycles-', 'deck', {
    'registry.ts': `
      import { Second } from './Second'
      import { Main } from './Main'
      export const all = [Second, Main]
    `,
    'Deck.tsx': `
      import React from 'react'
      import { all } from './registry'
      export class Deck extends React.Component {
        render() {
          const Slide = this.props.slides[this.props.slide]
          return <article>{this.props.label} {all.length}<Slide/>{this.props.unsafe}</article>
        }
      }
    `,
    'Main.tsx':card('Main'), 'Second.tsx':card('Second'), 'Outside.tsx':card('Outside'),
  })
  const server = await startCli(t, app, [])
  const page = await newPage(t)
  page.setDefaultTimeout(8000)
  const requests = []
  page.on('request', req => {
    if (new URL(req.url()).searchParams.has('show-element-cycle')) requests.push(req.url())
  })
  await page.goto(server.url)
  const frame = page.frameLocator('iframe')
  for (const name of ['Main','Second','Outside']) {
    await page.getByRole('link', {name:new RegExp(name)}).first().click()
    await frame.getByText('First slide').waitFor()
    await frame.locator('article').filter({hasText:name + ' 2'}).waitFor()
    assert.equal(await frame.locator('body').evaluate(() => window.called), undefined)
  }
  assert.equal(requests.length, 2)
  assert.ok(requests.every(url => !url.includes('Second.tsx')))
})

test('a local initialization error cannot activate a dynamic importer or loop', {timeout:20000}, async t => {
  const app = await makeReactProject(t, 'element-local-tdz-', 'local-tdz', {
    'Bad.tsx':`
      export const load = () => import('./lazy')
      const x = y
      const y = 1
      export default function Bad() { return <p>{x}</p> }
    `,
    'lazy.ts':"import Bad from './Bad'; window.loadedLazy = true; export {Bad}",
  })
  const server = await startCli(t, app, [])
  const page = await newPage(t)
  page.setDefaultTimeout(6000)
  let retries = 0
  page.on('request', req => { if (new URL(req.url()).searchParams.has('cycle-retry')) retries++ })
  await page.goto(server.url)
  await page.getByRole('link', {name:/Bad/}).first().click()
  const frame = page.frameLocator('iframe')
  await frame.getByText(/before initialization/).first().waitFor()
  assert.equal(await frame.locator('body').evaluate(() => window.loadedLazy), undefined)
  assert.equal(retries, 0)
})
