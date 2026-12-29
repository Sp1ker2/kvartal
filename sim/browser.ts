/**
 * The browser build: the same pages, but their /api is a worker and not a
 * server. Everything is replaced here, the pages know nothing about it.
 */
import type { Answer, LiveEvent } from './city'
import { CHANNEL, type FromCity, type ToCity } from './messages'

export function start(worker: Worker) {
  const channel = new BroadcastChannel(CHANNEL)
  const say = (m: ToCity) => channel.postMessage(m)
  const waiting = new Map<string, { message: ToCity; done: (a: Answer) => void; since: number }>()
  const streams = new Set<Stream>()
  let ready = false

  channel.onmessage = ({ data }: MessageEvent<FromCity | ToCity>) => {
    if (data.kind === 'answer') {
      waiting.get(data.id)?.done(data.answer)
      waiting.delete(data.id)
    } else if (data.kind === 'event') {
      ready = true
      for (const s of streams) s.receive(data.event)
    } else if (data.kind === 'ready') {
      ready = true // a new city has started: ask again, connect again
      for (const w of waiting.values()) say(w.message)
      for (const s of streams) s.connect()
    }
  }

  setInterval(() => {
    // No answer for two seconds: the tab that ran the city sleeps. Go on here.
    if (!document.hidden && [...waiting.values()].some((w) => Date.now() - w.since > 2000)) worker.postMessage('take')
  }, 500)
  const watch = () => document.hidden || !streams.size || say({ kind: 'watch' })
  setInterval(watch, 10_000)
  document.addEventListener('visibilitychange', watch)
  addEventListener('pagehide', () => worker.terminate())
  addEventListener('pageshow', (e) => e.persisted && location.reload())

  const network = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (!path.startsWith('/api/')) return network(request)
    const text = await request.text()
    const id = crypto.randomUUID()
    const answer = await new Promise<Answer>((done, fail) => {
      const message: ToCity = { kind: 'call', id, call: { method: request.method, path: path.slice(4), key: request.headers.get('Idempotency-Key') ?? undefined, body: text ? JSON.parse(text) : undefined } }
      waiting.set(id, { message, done, since: Date.now() })
      request.signal.addEventListener('abort', () => (waiting.delete(id), fail(request.signal.reason)))
      say(message)
    })
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
  }

  /** As much of EventSource as scene/live.ts uses. */
  class Stream extends EventTarget {
    static readonly CLOSED = 2
    readyState = 0
    onopen?: () => void
    onerror?: () => void
    private all: boolean

    constructor(url: string) {
      super()
      this.all = url.includes('control')
      streams.add(this)
      if (ready) setTimeout(() => this.connect())
    }
    connect() {
      this.readyState = 1
      this.onopen?.()
      watch()
    }
    receive(e: LiveEvent) {
      if (e.type === 'city' || this.all || e.mine) this.dispatchEvent(new MessageEvent(e.type, { data: JSON.stringify(e.data) }))
    }
    close() {
      this.readyState = 2
      streams.delete(this)
    }
  }
  window.EventSource = Stream as unknown as typeof EventSource
  note()
}

/** A quiet line above the page, so nobody thinks that there is a server. */
function note() {
  const style = document.createElement('style')
  style.textContent = `
    :root { --note: 30px; }
    .note { display: flex; flex-wrap: wrap; justify-content: center; align-content: center; gap: 0 16px; height: var(--note); font-size: 13px; line-height: 20px; color: var(--soft); background: var(--inset); }
    .note a { color: inherit; text-underline-offset: 3px; }
    @media (max-width: 400px) { :root { --note: 46px; } }
    @media (max-height: 520px) { :root { --note: 24px; } }
    app-login details { display: none; }`
  document.head.append(style)
  const p = document.createElement('p')
  p.className = 'note'
  const link = document.createElement('a')
  Object.assign(link, { href: 'https://sp1ker2.github.io/', target: '_top', textContent: 'Все проекты' })
  p.append('Работает в вашем браузере, без сервера', link)
  document.body.prepend(p)
  // Other sites refuse to open inside a frame.
  addEventListener('click', (e) => {
    const a = (e.target as Element).closest?.('a')
    if (a && a !== link && a.origin !== location.origin && window !== window.top) a.target = '_blank'
  }, true)
}
