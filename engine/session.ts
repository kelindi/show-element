import type { ProjectSamples } from './sample-file'
import { startStream } from './stream'
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

import { createPropReader } from './props'
import { serveProps } from './prop-stream'
import { parseStage, type Stage } from './stage'
import { parseChoice, parseErrorReport, parseFrameError, type Choice, type NamedState, type Variant, type VariantError } from './variants'

export type Props = Record<string, unknown>

/** A PATCH body for the session API. */
export interface SessionPatch {
  props?: Props
  unsetProps?: string[]
  export?: string
  stage?: Partial<Stage>
  /** In a comparison: the question shown above the variants. Setting it starts a new round. */
  question?: string | null
  /** null clears the last choice, starting a new round. */
  choice?: null
}

/** What the session API returns and streams: the preview's current settings. */
export interface SessionState {
  id: string
  file: string
  export: string | null
  props: Props
  stage: Stage
  revision: number
  resetKey: number
  previewUrl: string
  /** The tiles of a comparison (show-element compare), or null for a single preview. */
  variants: Variant[] | null
  /** In a comparison with `--states` over several exports: every variant renders in each of these. */
  states: NamedState[] | null
  question: string | null
  /** Changes when the options or question change, independently of stage edits. */
  round: number
  /** The person's latest answer to a comparison, until the next round. */
  choice: Choice | null
  /** A --keep comparison can have another round after the current answer. */
  keep?: boolean
}

export interface CompareOptions {
  keep?: boolean
  variants: Variant[]
  /** Named prop sets every variant renders in; null when the states are the variants (or there are none). */
  states: NamedState[] | null
  question: string | null
}

const patchKeys = ['props', 'unsetProps', 'export', 'stage', 'question', 'choice']

function isObject(value: unknown): value is Props {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 1024 * 1024) throw new Error('Maximum request size is 1 MiB.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

const sentJson = (req: IncomingMessage) => req.headers['content-type']?.split(';')[0] === 'application/json'

async function readPatch(req: IncomingMessage) {
  const patch = await readJson(req)
  if (!isObject(patch) || !Object.keys(patch).length || Object.keys(patch).some((key) => !patchKeys.includes(key))) {
    throw new Error('Expected props, unsetProps, export, stage, question, or choice.')
  }
  if ('props' in patch && !isObject(patch.props)) throw new Error('props must be an object.')
  if ('unsetProps' in patch && (!Array.isArray(patch.unsetProps) || patch.unsetProps.some((key) => typeof key !== 'string' || !key))) {
    throw new Error('unsetProps must be an array of prop names.')
  }
  if ('export' in patch && (typeof patch.export !== 'string' || !patch.export)) throw new Error('export must be a name.')
  if ('stage' in patch) patch.stage = parseStage(patch.stage)
  if ('question' in patch && patch.question !== null && typeof patch.question !== 'string') throw new Error('question must be text or null.')
  if ('choice' in patch && patch.choice !== null) throw new Error('choice can only be cleared, with null.')
  return patch as SessionPatch
}

export async function startSession(
  file: string,
  exportName: string | undefined,
  initialProps: Props,
  initialStage: Stage,
  compare?: CompareOptions,
) {
  const id = randomUUID()
  const path = '/api/previews/' + id
  const clients = new Set<ServerResponse>()
  const waiting = new WeakSet<ServerResponse>()
  const choiceListeners = new Set<(choice: Choice) => void>()
  let errorListener: (variant: string, error: VariantError) => void = () => {}
  // The failures already passed on this round, as variant + message: frames repeat them on every render.
  const reported = new Set<string>()
  // A frame report describes an existing revision. Broadcasting it would trigger another render.
  let render: { error: VariantError | null; providers: string[] } | null = null
  const session: SessionState = {
    id,
    file,
    export: exportName ?? null,
    props: initialProps,
    stage: initialStage,
    revision: 0,
    resetKey: 0,
    previewUrl: '',
    variants: compare?.variants ?? null,
    states: compare?.states ?? null,
    question: compare?.question ?? null,
    round: 0,
    choice: null,
    ...(compare?.keep ? { keep: true } : {}),
  }

  const event = () => 'data: ' + JSON.stringify(session) + '\n\n'
  function notify() {
    render = null
    session.revision++
    if (!clients.size) return
    const data = event()
    for (const client of clients) {
      // Events are full snapshots. A slow tab only needs the latest once its buffer drains.
      if (!client.writableNeedDrain) client.write(data)
      else if (!waiting.has(client)) {
        waiting.add(client)
        client.once('drain', () => {
          waiting.delete(client)
          if (!client.destroyed && !client.writableEnded) client.write(event())
        })
      }
    }
  }

  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    const unsupported = () => json(415, { error: 'Send application/json.' })
    const invalid = (error: unknown) => json(400, { error: error instanceof Error ? error.message : 'Invalid JSON.' })
    if (req.headers.host !== new URL(apiUrl).host) return json(403, { error: 'Invalid host.' })
    const origin = req.headers.origin
    if (origin) {
      if (!session.previewUrl || origin !== new URL(session.previewUrl).origin)
        return json(403, { error: 'Invalid origin.' })
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
    }

    const url = new URL(req.url ?? '/', apiUrl)
    if (req.method === 'OPTIONS' && [path, path + '/reset', path + '/render', path + '/choice', path + '/error'].includes(url.pathname)) {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, If-Match',
      })
      return res.end()
    }
    if (samples && req.method === 'GET' && url.pathname === path + '/samples') {
      return samples.serve(file.replaceAll('\\', '/'), res, url.searchParams)
    }
    if (schemaFile && req.method === 'GET' && url.pathname === path + '/props') {
      return serveProps(res, schemaFile, url.searchParams, readProps)
    }
    if (req.url === path + '/events' && req.method === 'GET') {
      startStream(res)
      res.write(event())
      clients.add(res)
      res.on('close', () => clients.delete(res))
      return
    }
    if (req.url === path + '/reset' && req.method === 'POST') {
      session.resetKey++
      notify()
      return json(200, session)
    }
    if (url.pathname === path + '/render' && !session.variants) {
      if (req.method === 'GET') {
        return json(200, {
          revision: session.revision,
          status: !render ? 'pending' : render.error ? 'error' : 'rendered',
          error: render?.error ?? null,
          providers: render?.providers ?? [],
        })
      }
      if (req.method !== 'POST') return json(405, { error: 'Use GET or POST.' })
      if (!sentJson(req)) return unsupported()
      try {
        const report = await readJson(req)
        if (!isObject(report) || !Number.isInteger(report.revision)) throw new Error('Expected a render revision.')
        const providers = report.providers ?? []
        if (!Array.isArray(providers) || providers.some(name => typeof name !== 'string')) throw new Error('Expected provider names.')
        if (report.revision === session.revision) render = { error: parseFrameError(report.error), providers }
        return json(200, { ok: true })
      } catch (error) {
        return invalid(error)
      }
    }
    // element compare: a variant's frame failed to render (or rendered again, with error null).
    if (url.pathname === path + '/error' && session.variants) {
      if (req.method !== 'POST') return json(405, { error: 'Use POST.' })
      let report
      try {
        if (!sentJson(req)) return unsupported()
        const input = await readJson(req)
        // The file may have changed while this frame's report was in flight.
        if (isObject(input) && input.round !== undefined && input.round !== session.round) return json(200, { ok: true })
        report = parseErrorReport(input, session.variants)
      } catch (error) {
        return invalid(error)
      }
      const key = report.error && report.variant + '\n' + report.error.title + '\n' + report.error.message
      if (key && !reported.has(key)) {
        reported.add(key)
        errorListener(report.variant, report.error!)
      }
      return json(200, { ok: true })
    }
    if (url.pathname === path + '/choice' && session.variants) {
      if (req.method === 'POST') {
        try {
          if (!sentJson(req)) return unsupported()
          const input = await readJson(req)
          if (isObject(input) && input.round !== undefined && input.round !== session.round)
            return json(409, { error: 'The comparison changed. Review the current options before answering.' })
          if (session.choice) return json(409, { error: 'This comparison already has an answer.' })
          session.choice = parseChoice(input, session.variants, session.states)
        } catch (error) {
          return invalid(error)
        }
        notify()
        const choice = session.choice
        // Listeners may end the process, so they run once the answer has reached the page.
        const deliver = () => {
          for (const listener of choiceListeners) listener(choice)
        }
        res.once('finish', deliver)
        // A closed tab can abort the response after its answer was committed.
        res.once('close', () => { if (!res.writableFinished) deliver() })
        return json(200, session)
      }
      if (req.method !== 'GET') return json(405, { error: 'Use GET or POST.' })
      // ?wait=<seconds> holds the request until the person answers; 204 means no answer yet.
      const wait = Math.min(Math.max(Number(url.searchParams.get('wait')) || 0, 0), 3600)
      if (session.choice || !wait) return session.choice ? json(200, session.choice) : (res.writeHead(204), res.end())
      const answered = (choice: Choice) => {
        clearTimeout(timer)
        choiceListeners.delete(answered)
        json(200, choice)
      }
      const timer = setTimeout(() => {
        choiceListeners.delete(answered)
        res.writeHead(204)
        res.end()
      }, wait * 1000)
      choiceListeners.add(answered)
      res.on('close', () => {
        clearTimeout(timer)
        choiceListeners.delete(answered)
      })
      return
    }
    if (url.pathname !== path) return json(404, { error: 'Unknown preview.' })
    if (req.method === 'GET') return json(200, session)
    if (req.method !== 'PATCH') return json(405, { error: 'Use GET or PATCH.' })
    if (!sentJson(req)) return unsupported()
    try {
      const patch = await readPatch(req)
      const expected = req.headers['if-match']
      if (expected !== undefined && expected !== '"' + session.revision + '"') {
        return json(412, { ...session, error: 'Preview changed while saving. Review your draft and apply again.' })
      }
      if (patch.unsetProps?.length) {
        const nextProps = { ...session.props }
        for (const key of patch.unsetProps) delete nextProps[key]
        session.props = nextProps
      }
      if (patch.props) session.props = { ...session.props, ...patch.props }
      if (patch.export) session.export = patch.export
      if (patch.stage) session.stage = { ...session.stage, ...patch.stage }
      if ('question' in patch) session.question = patch.question ?? null
      if ('question' in patch || 'choice' in patch) newRound()
      notify()
      json(200, session)
    } catch (error) {
      invalid(error)
    }
  })
  const readProps = createPropReader()
  let schemaFile: string | undefined
  let samples: ProjectSamples | undefined
  let apiUrl = ''
  function newRound() {
    session.round++
    session.choice = null
    reported.clear()
  }
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  apiUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + path
  return {
    id,
    apiUrl,
    attach(previewUrl: string, componentFile?: string, fixtures?: ProjectSamples) {
      samples = fixtures
      if (samples) server.once('close', samples.watch())
      schemaFile = componentFile
      session.previewUrl = previewUrl
    },
    /** The compared file changed: show its variants and start a new round. */
    revise(variants: Variant[]) {
      session.variants = variants
      newRound()
      notify()
    },
    onChoice(listener: (choice: Choice) => void) {
      choiceListeners.add(listener)
    },
    /** Called once per round for each way a variant fails to render. */
    onError(listener: (variant: string, error: VariantError) => void) {
      errorListener = listener
    },
    close() {
      for (const client of clients) client.end()
      server.close()
      server.closeAllConnections()
    },
  }
}
