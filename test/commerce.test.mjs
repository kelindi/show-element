import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, makeReactProject, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()

test('Next query controls update subscribers without navigating or leaking across remounts', {timeout:30000}, async t => {
  const project = await makeReactProject(t, 'element-query-', 'query', {
    'package.json': '{"name":"query","dependencies":{"next":"*","react":"*","react-dom":"*"}}',
    'Gallery.jsx': `
      import { usePathname, useRouter, useSearchParams } from 'next/navigation'
      function Swatch(){
        return <span>{useSearchParams().getAll('color').join(',')}</span>
      }
      export default function Gallery({label}){
        const router = useRouter()
        const search = useSearchParams()
        const path = usePathname()
        return <>
          <p>{label} {path} {search.get('image')} <Swatch/></p>
          <button onClick={() => router.replace('?image=2&color=red&color=blue')}>Next</button>
          <button onClick={() => router.push(path + '?image=3&color=green')}>Last</button>
          <button onClick={() => {
            router.push('/checkout?image=4')
            router.replace('//example.org/?image=5')
          }}>Away</button>
        </>
      }
    `,
  })
  const {url,api} = await startCli(t,project,['Gallery.jsx','--props',JSON.stringify({label:'Mug',$showElementRoute:'/store?image=1&color=white#top'})],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const address = () => frame.locator('html').evaluate(() => location.href)
  const click = name => frame.getByRole('button',{name}).click()
  const read = () => frame.locator('p').textContent()
  assert.equal(await read(),'Mug /store 1 white')
  const original = await address()
  await click('Next')
  assert.equal(await read(),'Mug /store 2 red,blue')
  await click('Last')
  await click('Away')
  assert.equal(await read(),'Mug /store 3 green')
  assert.equal(await address(),original)
  await sendJson(api,{props:{label:'Cup'}})
  await frame.getByText('Cup /store 3').waitFor()
  await sendJson(api+'/reset',{},'POST')
  await frame.getByText('Cup /store 1').waitFor()
  await sendJson(api,{unsetProps:['$showElementRoute']})
  await click('Next')
  assert.equal(await read(),'Cup / 2 red,blue')
})
