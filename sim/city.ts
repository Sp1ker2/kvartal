/** The whole system in one place, and the API of the gateway in front of it. */
import type { OrderEvent as PublicEvent } from '../scene/live'
import type { Snapshot } from '../scene/types'
import { Fail, uuid, type World } from './clock'
import { Dispatch, emptyDispatch, type Streets } from './dispatch'
import { emptyLife, Life } from './life'
import { emptyShops, Orders, POLL, shops, type Order } from './orders'
import { emptyLedger, Payments } from './payments'

const KEEP_ORDERS = 400

export const emptyCity = (world: World, streets: Streets) => ({
  me: null as string | null, // the visitor: one for the whole browser, like a cookie
  operator: false,
  savedAt: world.now(),
  ledger: emptyLedger(),
  shops: emptyShops(),
  dispatch: emptyDispatch(),
  life: emptyLife(world, streets),
})
export type CityState = ReturnType<typeof emptyCity>

/** A new city has already lived for a minute and a half: its couriers are busy when the page opens. */
export function newCity(world: World, streets: Streets, seconds = 90): CityState {
  const end = world.now()
  let at = end - seconds * 1000
  const past: World = { now: () => at, random: world.random }
  const city = new CityServer(past, streets)
  for (; at < end; at += 100) {
    city.watched()
    city.tick()
  }
  return city.state
}

export type LiveEvent = { type: 'city'; data: Snapshot } | { type: 'order'; data: PublicEvent; mine: boolean }
export interface Call { method: string; path: string; body?: unknown; key?: string }
export interface Answer { status: number; body: unknown }

export class CityServer {
  readonly payments: Payments
  readonly orders: Orders
  readonly dispatch: Dispatch
  readonly life: Life
  /** The last picture, so that a new map does not start blank. */
  picture: Snapshot | null = null
  private nextWork = 0
  private nextTick = 0
  private last: number

  constructor(private world: World, streets: Streets, readonly state: CityState = emptyCity(world, streets), private send: (e: LiveEvent) => void = () => {}) {
    this.payments = new Payments(world, state.ledger)
    this.orders = new Orders(world, state.shops)
    this.dispatch = new Dispatch(world, streets, this.orders, state.dispatch)
    this.life = new Life(world, streets, this.dispatch, this.orders, this.payments, state.life)
    this.last = state.savedAt
  }

  /** Call it as often as you like: every part keeps its own pace. */
  tick() {
    const now = this.world.now()
    const pause = now - this.last
    if (pause > 5000 || pause < 0) this.dispatch.resume(pause) // the page was closed or the computer slept
    this.last = this.state.savedAt = now
    this.life.tick()
    if (now >= this.nextWork) {
      this.nextWork = now + POLL
      this.orders.work(this.payments)
      this.orders.relay((e) => {
        this.dispatch.onOrder(e)
        this.send({ type: 'order', data: e, mine: e.customerId === this.state.me })
      })
    }
    if (now >= this.nextTick) {
      this.nextTick = now + 1000
      this.picture = this.dispatch.tick()
      this.send({ type: 'city', data: this.picture })
      this.fold(now)
    }
  }

  private fold(now: number) {
    if (this.state.shops.orders.size < KEEP_ORDERS + 100 || this.state.shops.outbox.length) return
    const old = this.orders.fold(KEEP_ORDERS, this.state.me)
    this.payments.fold(old, this.state.me, now - 600_000)
    this.dispatch.forget(old)
  }

  watched() {
    this.state.life.watchedUntil = this.world.now() + 30_000
  }

  answer(call: Call): Answer {
    try {
      return { status: 200, body: this.route(call) }
    } catch (e) {
      if (!(e instanceof Fail)) throw e
      return { status: e.status, body: { error: { code: e.code, message: e.code, details: e.details } } }
    }
  }

  private route({ method, path, body, key }: Call): unknown {
    const [, first, second, third, fourth] = path.split('/')
    const input = (body ?? {}) as Record<string, unknown>
    if (first === 'control') return this.control(`${method} ${[second, fourth].filter(Boolean).join('/')}`, third, input)
    switch (`${method} ${[first, third].filter(Boolean).join('/')}`) {
      case 'POST session': {
        const id = (this.state.me ??= uuid(this.world))
        return { id, balance: this.payments.topUp(id, 'welcome', 500_000) } // a fixed reference: the gift is given once
      }
      case 'GET shops': return shops
      case 'GET shops/products': return this.orders.products(Number(second))
      case 'GET orders': return this.orders.list(this.me()).map(show)
      case 'POST orders': return show(this.orders.place(key ?? '', this.request(key, input)).order)
      case 'POST orders/cancel': return show(this.orders.cancel(this.mine(second)))
      case 'GET orders/history': return this.history(this.mine(second))
      case 'POST topup': {
        if (!key) throw new Fail(422, 'validation')
        return { balance: this.payments.topUp(this.me(), key, 300_000) }
      }
    }
    throw new Fail(404, 'not_found')
  }

  private control(what: string, id: string | undefined, input: Record<string, unknown>): unknown {
    if (what === 'POST demo') return ((this.state.operator = true), {})
    if (what === 'POST login') throw new Fail(401, 'wrong_password') // there are no secrets in a browser
    if (!this.state.operator) throw new Fail(401, 'login_required')
    const until = (seconds: number) => this.world.now() + seconds * 1000
    switch (what) {
      case 'GET state': return this.health()
      case 'GET orders': return this.orders.list(null).map(show)
      case 'GET orders/history': return this.history(id!)
      case 'POST rush':
        this.state.life.rushUntil = until(30)
        this.state.life.nextPurchase = 0
        return {}
      case 'POST break': {
        const { id: courierId, name } = this.life.breakCourier(25)
        return { courierId, name }
      }
      case 'POST outage': {
        const mode = input['mode']
        if (mode !== 'refuse' && mode !== 'lose_response') throw new Fail(422, 'validation')
        this.payments.outage = { mode, until: until(20) }
        return { mode, seconds: 20 }
      }
      case 'POST roads/close': return (this.dispatch.closeRoad(Number(id), 40), {})
    }
    throw new Fail(404, 'not_found')
  }

  /** Compares two ledgers that share nothing: that is what the control panel shows. */
  health() {
    const [stock, money] = [this.orders.audit(), this.payments.audit()]
    const { awaiting_payment = 0, cancelling = 0, delivered = 0 } = stock.orders
    const same = stock.heldTotal === money.escrow && stock.settledTotal === money.settled
    const verdict = !stock.ok || !money.ok ? 'broken' : same ? 'ok' : awaiting_payment + cancelling + delivered > 0 ? 'moving' : 'broken'
    return { stock, money, delivery: this.dispatch.stats(), verdict }
  }

  private me(): string {
    if (!this.state.me) throw new Fail(401, 'login_required')
    return this.state.me
  }

  private mine(id = ''): string {
    if (this.orders.get(id).customerId !== this.me()) throw new Fail(404, 'not_found')
    return id
  }

  private history = (id: string) => this.orders.get(id).history.map((h) => ({ ...h, at: new Date(h.at).toISOString() }))

  private request(key: string | undefined, input: Record<string, unknown>) {
    const { shopId, address, items } = input as { shopId: number; address: number; items: { productId: number; quantity: number }[] }
    if (!key || !Array.isArray(items) || !items.length || items.length > 50) throw new Fail(422, 'validation')
    if (items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1 || i.quantity > 100)) throw new Fail(422, 'validation')
    if (new Set(items.map((i) => i.productId)).size < items.length) throw new Fail(422, 'validation')
    if (!this.dispatch.knows(address)) throw new Fail(422, 'unknown_address')
    return { customerId: this.me(), shopId, address, items }
  }
}

/** What the API shows of an order: the inner fields stay inside. */
const show = ({ id, customerId, shopId, address, total, status, reason, version, payUntil, createdAt, items }: Order) => ({
  id, customerId, shopId, address, total, status, reason, version, items,
  payUntil: new Date(payUntil).toISOString(), createdAt: new Date(createdAt).toISOString() })
