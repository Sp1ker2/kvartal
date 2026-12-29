/**
 * Every open page starts this worker, but only one of them runs the city: the
 * one that holds the lock. So the shop and the control panel in two tabs show
 * the same city. When that tab is closed, the next one goes on from the save.
 */
import cityData from '@city'
import { CityServer, newCity, type Answer, type Call, type CityState } from './city'
import { real } from './clock'
import type { Streets } from './dispatch'
import { CHANNEL, type FromCity, type ToCity } from './messages'
import { claim, load, save } from './storage'

const streets = cityData as Streets
const channel = new BroadcastChannel(CHANNEL)
const say = (m: FromCity) => channel.postMessage(m)
let running = false

async function run(signal: Promise<unknown>) {
  running = true
  const me = crypto.randomUUID()
  let stopped = false
  const stop = () => (stopped = true)
  signal.then(stop, stop)
  await claim(me)
  const saved = await load<CityState>()
  if (stopped) return void (running = false)
  const city = new CityServer(real, streets, saved ?? newCity(real, streets), (event) => say({ kind: 'event', event }))
  const answers = new Map<string, Promise<Answer>>() // a page may repeat a question
  const keep = async () => void ((await save(me, city.state)) || stop())

  const reply = async (call: Call): Promise<Answer> => {
    const answer = city.answer(call)
    if (call.method !== 'GET') await keep() // saved first, answered after
    return answer
  }
  const hear = async ({ data }: MessageEvent<ToCity>) => {
    if (stopped) return
    if (data.kind === 'watch') {
      city.watched()
      if (city.picture) say({ kind: 'event', event: { type: 'city', data: city.picture } })
    }
    if (data.kind !== 'call') return
    if (!answers.has(data.id)) answers.set(data.id, reply(data.call))
    if (answers.size > 200) answers.delete(answers.keys().next().value!)
    say({ kind: 'answer', id: data.id, answer: await answers.get(data.id)! })
  }
  channel.addEventListener('message', hear)
  const work = setInterval(() => city.tick(), 100)
  const saving = setInterval(keep, 2000)
  city.tick()
  say({ kind: 'ready' })
  await new Promise<void>((done) => {
    const check = setInterval(() => stopped && (clearInterval(check), done()), 200)
  })
  clearInterval(work)
  clearInterval(saving)
  channel.removeEventListener('message', hear)
  running = false
}

/** Waits for the lock. With steal it is taken from a tab that the phone has put to sleep. */
function lead(steal: boolean) {
  let release = () => {}
  const lost = new Promise<void>((done) => (release = done))
  const over = () => {
    release() // somebody has taken it away
    lead(false)
  }
  navigator.locks.request(CHANNEL, { steal }, () => run(lost)).then(over, over)
}

lead(false)
addEventListener('message', () => running || lead(true))
