/**
 * Catalog, stock and the life of an order: services/internal/orders without
 * the database. What a transaction does there is one synchronous function here.
 */
import type { OrderStatus } from '../scene/live'
import { Fail, uuid, type World } from './clock'
import type { Payments } from './payments'

export interface Product { id: number; shopId: number; name: string; price: number; received: number; onHand: number; reserved: number }
export interface Item { productId: number; name: string; price: number; quantity: number }
export interface Request { customerId: string; shopId: number; address: number; items: { productId: number; quantity: number }[] }
export interface Order {
  id: string
  customerId: string
  shopId: number
  address: number
  total: number
  status: OrderStatus
  reason: string
  version: number
  payUntil: number
  createdAt: number
  items: Item[]
  stock: 'reserved' | 'sold' | 'returned'
  attempts: number
  nextAttemptAt: number
  key: string
  request: string
  history: { version: number; status: OrderStatus; reason: string; at: number }[]
}
export interface OrderEvent {
  orderId: string
  customerId: string
  shopId: number
  address: number
  total: number
  status: OrderStatus
  reason: string
  version: number
  at: string
}

/** The whole life of an order. Nothing else may happen to it. */
const transitions: Partial<Record<OrderStatus, OrderStatus[]>> = {
  awaiting_payment: ['paid', 'cancelling', 'cancelled'], // cancelled directly only if payment was declined
  paid: ['cancelling', 'delivering'],
  delivering: ['delivered'],
  delivered: ['completed'],
  cancelling: ['cancelled'],
}
const PAY_WINDOW = 5 * 60_000
export const POLL = 200
const MAX_DELAY = 5000
const unfinished = new Set<OrderStatus>(['awaiting_payment', 'cancelling', 'delivered'])

export const shops = [{ id: 1, name: 'Пекарня «Скоринка»' }, { id: 2, name: 'Овочі біля дому' }, { id: 3, name: 'Сирна крамниця' }]
const goods: [id: number, name: string, price: number, stock: number][] = [
  [101, 'Хліб на заквасці', 24000, 5000], [102, 'Круассан', 15000, 5000], [103, 'Булочка з корицею', 17000, 5000], [104, 'Торт «Наполеон»', 189000, 20],
  [201, 'Помідори, 1 кг', 32000, 5000], [202, 'Яблука, 1 кг', 18000, 5000], [203, 'Зелень, пучок', 9000, 5000], [204, 'Кавун', 45000, 20],
  [301, 'Бринза, 300 г', 39000, 5000], [302, 'Бри, 200 г', 54000, 5000], [303, 'Мед, 500 г', 62000, 5000], [304, 'Сирна тарілка', 149000, 20],
]

export const emptyShops = () => ({
  products: new Map<number, Product>(
    goods.map(([id, name, price, n]) => [id, { id, shopId: Math.floor(id / 100), name, price, received: n, onHand: n, reserved: 0 }])),
  orders: new Map<string, Order>(),
  outbox: [] as OrderEvent[],
  past: { settled: 0, counts: {} as Partial<Record<OrderStatus, number>> },
})
export type Shops = ReturnType<typeof emptyShops>

export class Orders {
  constructor(private world: World, readonly db: Shops = emptyShops()) {}

  /** Reserves the stock and creates an order, all or nothing. The same key returns the first order. */
  place(key: string, req: Request): { order: Order; created: boolean } {
    const items = [...req.items].sort((a, b) => a.productId - b.productId)
    const request = JSON.stringify([req.customerId, req.shopId, req.address, items.map((i) => [i.productId, i.quantity])])
    for (const old of this.db.orders.values()) {
      if (old.customerId !== req.customerId || old.key !== key) continue
      if (old.request !== request) throw new Fail(409, 'key_reused')
      return { order: old, created: false }
    }
    const wanted = items.map((i) => ({ ...i, product: this.db.products.get(i.productId) }))
    if (wanted.some((w) => w.product?.shopId !== req.shopId)) throw new Fail(422, 'unknown_product')
    const missing = wanted.filter((w) => w.product!.onHand - w.product!.reserved < w.quantity)
    if (missing.length) {
      throw new Fail(409, 'out_of_stock', missing.map((m) => ({ productId: m.productId, requested: m.quantity, available: m.product!.onHand - m.product!.reserved })))
    }
    for (const w of wanted) w.product!.reserved += w.quantity
    const now = this.world.now()
    const order: Order = {
      id: uuid(this.world), customerId: req.customerId, shopId: req.shopId, address: req.address,
      total: wanted.reduce((sum, w) => sum + w.product!.price * w.quantity, 0),
      status: 'awaiting_payment', reason: '', version: 1, payUntil: now + PAY_WINDOW, createdAt: now,
      items: wanted.map((w) => ({ productId: w.productId, name: w.product!.name, price: w.product!.price, quantity: w.quantity })),
      stock: 'reserved', attempts: 0, nextAttemptAt: now, key, request, history: [],
    }
    this.db.orders.set(order.id, order)
    this.record(order)
    return { order, created: true }
  }

  get(id: string): Order {
    const order = this.db.orders.get(id)
    if (!order) throw new Fail(404, 'not_found')
    return order
  }

  list = (customerId: string | null, limit = 50) =>
    [...this.db.orders.values()].filter((o) => !customerId || o.customerId === customerId).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)

  products = (shopId: number) =>
    [...this.db.products.values()].filter((p) => p.shopId === shopId).map((p) => ({ id: p.id, name: p.name, price: p.price, available: p.onHand - p.reserved }))

  /** The three requests from outside. Repeating them is harmless. */
  cancel = (id: string) => this.reach(id, 'cancelling', ['cancelled'], 'customer')
  pickUp = (id: string) => this.reach(id, 'delivering', ['delivered', 'completed'])
  deliver = (id: string) => this.reach(id, 'delivered', ['completed'])

  private reach(id: string, to: OrderStatus, later: OrderStatus[], reason = ''): Order {
    const order = this.get(id)
    if (this.move(order, to, reason) || order.status === to || later.includes(order.status)) return order
    throw new Fail(409, 'wrong_status')
  }

  /** The only way to change the status: status, stock, history and event change together. */
  private move(o: Order, to: OrderStatus, reason = ''): boolean {
    if (!transitions[o.status]?.includes(to)) return false
    for (const i of o.items) {
      const p = this.db.products.get(i.productId)!
      if (to === 'paid') ((p.onHand -= i.quantity), (p.reserved -= i.quantity))
      else if (to === 'cancelled' && o.stock === 'reserved') p.reserved -= i.quantity
      else if (to === 'cancelled' && o.stock === 'sold') p.onHand += i.quantity
    }
    if (to === 'paid') o.stock = 'sold'
    if (to === 'cancelled') o.stock = 'returned'
    o.status = to
    o.version++
    o.reason = reason || o.reason
    o.attempts = 0
    o.nextAttemptAt = this.world.now()
    this.record(o)
    return true
  }

  private record(o: Order) {
    const at = this.world.now()
    o.history.push({ version: o.version, status: o.status, reason: o.reason, at })
    this.db.outbox.push({ orderId: o.id, customerId: o.customerId, shopId: o.shopId, address: o.address, total: o.total, status: o.status, reason: o.reason, version: o.version, at: new Date(at).toISOString() })
  }

  /** The saga: brings every unfinished order that is due to its next stop. */
  work(payments: Payments) {
    const now = this.world.now()
    for (;;) {
      let o: Order | undefined
      for (const x of this.db.orders.values()) if (unfinished.has(x.status) && x.nextAttemptAt <= now && (!o || x.nextAttemptAt < o.nextAttemptAt)) o = x
      if (!o) return
      o.attempts++
      const { version, attempts } = o
      try {
        this.step(o, payments)
      } catch {
        // Unknown result: the money may have moved. Repeating is safe, so repeat, later and later.
        const delay = attempts < 16 ? Math.min(MAX_DELAY, POLL * 2 ** attempts) : MAX_DELAY
        if (o.version === version) o.nextAttemptAt = now + 1 + delay / 2 + (this.world.random() * delay) / 2
      }
    }
  }

  private step(o: Order, payments: Payments) {
    if (o.status === 'cancelling') {
      payments.call(() => payments.cancel(o.id))
      this.move(o, 'cancelled')
    } else if (o.status === 'delivered') {
      payments.call(() => payments.settle(o.id))
      this.move(o, 'completed')
    } else if (this.world.now() > o.payUntil) {
      this.move(o, 'cancelling', 'payment_timeout')
    } else {
      const status = payments.call(() => payments.capture({ orderId: o.id, customerId: o.customerId, shopId: o.shopId, amount: o.total }))
      if (status === 'captured') this.move(o, 'paid')
      else if (status === 'declined') this.move(o, 'cancelled', 'not_enough_money')
      else this.move(o, 'cancelling', 'payment_cancelled')
    }
  }

  /** Sends saved events in their order. An event leaves the list only after it was received. */
  relay(send: (e: OrderEvent) => void) {
    for (let e; (e = this.db.outbox[0]); this.db.outbox.shift()) send(e)
  }

  /** A delivery from the supplier: every product gets enough to have at least this many. */
  restock(atLeast = 500) {
    for (const p of this.db.products.values()) {
      const n = Math.max(0, atLeast - (p.onHand - p.reserved))
      p.received += n
      p.onHand += n
    }
  }

  /** Recomputes the stock from the orders and compares it with the counters. */
  audit() {
    const used = new Map<number, { reserved: number; sold: number }>()
    const orders: Partial<Record<OrderStatus, number>> = { ...this.db.past.counts }
    let [heldTotal, settledTotal] = [0, this.db.past.settled]
    for (const o of this.db.orders.values()) {
      orders[o.status] = (orders[o.status] ?? 0) + 1
      if (o.status === 'paid' || o.status === 'delivering' || o.status === 'delivered') heldTotal += o.total
      if (o.status === 'completed') settledTotal += o.total
      if (o.stock === 'returned') continue
      for (const i of o.items) {
        const u = used.get(i.productId) ?? { reserved: 0, sold: 0 }
        u[o.stock] += i.quantity
        used.set(i.productId, u)
      }
    }
    const wrongProducts = [...this.db.products.values()].filter((p) => {
      const u = used.get(p.id) ?? { reserved: 0, sold: 0 }
      return p.reserved !== u.reserved || p.received - p.onHand !== u.sold || p.reserved < 0 || p.reserved > p.onHand
    }).length
    return { ok: wrongProducts === 0, wrongProducts, heldTotal, settledTotal, orders, unsentEvents: this.db.outbox.length }
  }

  /** Forgets the oldest finished orders of other people, keeps their sums. See Payments.fold. */
  fold(keepLast: number, keep: string | null): Set<string> {
    const { orders, products, past } = this.db
    const old = [...orders.values()].filter((o) => (o.status === 'completed' || o.status === 'cancelled') && o.customerId !== keep).slice(0, -keepLast)
    for (const o of old) {
      if (o.stock === 'sold') for (const i of o.items) products.get(i.productId)!.received -= i.quantity
      if (o.status === 'completed') past.settled += o.total
      past.counts[o.status] = (past.counts[o.status] ?? 0) + 1
      orders.delete(o.id)
    }
    return new Set(old.map((o) => o.id))
  }
}
