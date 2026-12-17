import test from 'node:test'
import assert from 'node:assert/strict'
import { browserPages, makeReactProject, sendJson, startCli } from './helpers.mjs'

const newPage = browserPages()

// Small library fixtures check the precise context boundaries, including the
// separate tabs package and the aggregate Radix exports in the same project.
test('Radix recovery supplies the required ancestors for renamed control parts', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-parts-', 'parts', {
    'node_modules/@radix-ui/react-tabs/package.json': '{"name":"@radix-ui/react-tabs","main":"index.js"}',
    'node_modules/@radix-ui/react-tabs/index.js': `
      import {createElement as h, createContext, useContext} from 'react'
      const TabContext=createContext(false)
      export function useTab(){
        if(!useContext(TabContext)) throw Error('\`TabsTrigger\` must be used within \`Tabs\`')
      }
      export const Root = ({children,defaultValue}) => h(TabContext.Provider,{value:true},h('section',{'data-selected':defaultValue},children))
      export const List = ({children}) => h('div',{role:'tablist'},children)
    `,
    'node_modules/radix-ui/package.json': '{"name":"radix-ui","main":"index.js"}',
    'node_modules/radix-ui/index.js': `
      import {createElement as h,createContext,useContext} from 'react'
      const Context=createContext(false)
      const Root=({children,defaultOpen})=>h(Context.Provider,{value:true},h('div',{'data-open':defaultOpen},children))
      const slot=tag=>({children,...props})=>h(tag,props,children)
      export const Select={Root,Trigger:slot('button'),Group:slot('section'),Content:slot('main'),Viewport:slot('article')}
      export const Popover={Root,Anchor:slot('span')}
      export const Tooltip={Root,Provider:slot('aside'),Trigger:slot('button')}
      export function usePart(part,parent){
        if (!useContext(Context)) throw Error('\`'+part+'\` must be used within \`'+parent+'\`')
      }
    `,
    'Part.jsx': `
      import {usePart} from 'radix-ui'
      import {useTab} from '@radix-ui/react-tabs'
      function Tab(){useTab(); return <p>Ready</p>}
      export default function Part({part,parent}){
        if(part==='tab') return <Tab/>
        usePart(part,parent)
        return <p>Ready</p>
      }
    `,
  })
  const { url,api } = await startCli(t,app,['Part.jsx','--props','{"part":"SelectLabel","parent":"SelectGroup"}'],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(4000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  await frame.locator('[data-open=true] main article section p').waitFor()
  const checkAnchor = async selector => {
    const anchor = frame.locator(selector)
    assert.equal(await anchor.evaluate(el => el.getBoundingClientRect().width), 1)
    assert.equal(await anchor.isVisible(), false)
  }
  await checkAnchor('button[aria-hidden]')
  await sendJson(api,{props:{part:'PopoverPortal',parent:'Popover'}})
  await sendJson(api+'/reset',{},'POST')
  await checkAnchor('span[aria-hidden]')
  await sendJson(api,{props:{part:'TooltipPortal',parent:'Tooltip'}})
  await sendJson(api+'/reset',{},'POST')
  await frame.locator('aside [data-open=true] p').waitFor()
  await sendJson(api,{props:{part:'tab',value:'first'}})
  await sendJson(api+'/reset',{},'POST')
  await frame.locator('[data-selected=first] [role=tablist] p').waitFor()
  await sendJson(api,{props:{part:'Unrelated',parent:'Tooltip'}})
  await sendJson(api+'/reset',{},'POST')
  assert.match(await frame.getByRole('alert').innerText(),/Unrelated/)
})

test('a form-input sample forwards controller state, edits, blur and ref, and resets on remount', {timeout:30000}, async t => {
  const app = await makeReactProject(t, 'element-form-input-', 'field', {
    'Field.jsx': `
      import { useState, useRef } from 'react'
      export default function Field({ render, disabled, broken }) {
        const [value,setValue] = useState('Ada')
        const [touched,setTouched] = useState(false)
        const ref = useRef()
        if (broken) return render({})
        const field = {name:'displayName',value,disabled,ref,
          onChange:e=>setValue(e.target.value),onBlur:()=>setTouched(true)}
        return <>
          {render({field,fieldState:{invalid:touched}})}
          <output>{value} {touched ? ref.current?.name : 'initial'}</output>
        </>
      }
    `,
  })
  const props = { render: { $showElement: 'sample:form-input' } }
  const {url,api} = await startCli(t,app,['Field.jsx','--props',JSON.stringify(props)],{withApi:true})
  const page = await newPage(t)
  page.setDefaultTimeout(5000)
  await page.goto(url)
  const frame = page.frameLocator('iframe')
  const input = frame.getByRole('textbox',{name:'displayName'})
  assert.equal(await input.inputValue(),'Ada')
  await input.fill('Grace')
  await input.blur()
  await frame.getByText('Grace displayName').waitFor()
  assert.equal(await input.getAttribute('aria-invalid'),'true')
  await sendJson(api,{props:{...props,disabled:true}})
  await frame.locator('input:disabled').waitFor()
  assert.equal(await input.inputValue(),'Grace')
  await sendJson(api+'/reset',{},'POST')
  await frame.getByText('Ada initial').waitFor()
  assert.equal(await input.inputValue(),'Ada')
  await sendJson(api,{props:{...props,broken:true}})
  assert.match(await frame.getByRole('alert').innerText(),/Controller render prop/)
})
