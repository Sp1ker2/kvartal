/** Couriers on their bikes and customers who buy: dispatcher/kvartal_dispatcher/life.py. */
import { Fail, pick, sample, uuid, type World } from './clock'
import type { Dispatch, Streets, Task } from './dispatch'
import { shops, type Orders } from './orders'
import type { Payments } from './payments'

const NAMES = ['Оленка', 'Богдан', 'Віра', 'Гліб', 'Дарина', 'Остап', 'Женя', 'Зоряна', 'Ігор', 'Катря', 'Левко', 'Марічка',
  'Назар', 'Оля', 'Павло', 'Роксолана', 'Сашко', 'Тарас', 'Уляна', 'Федір', 'Еля', 'Юрко', 'Яна', 'Артем']

interface Rider {
  id: number
  name: string
  node: number // where we are or what we are riding to
  origin: number
  left: number // seconds until node
  task: Task | null
  brokenUntil: number
  last: number
}

export function emptyLife(world: World, city: Streets) {
  const now = world.now()
  const nodes = sample(world, city.nodes, NAMES.length)
  return {
    riders: NAMES.map((name, i): Rider => ({ id: i + 1, name, node: nodes[i]!.id, origin: nodes[i]!.id, left: 0, task: null, brokenUntil: 0, last: now - world.random() * 1000 })),
    customers: Array.from({ length: 60 }, () => uuid(world)),
    cancels: [] as { at: number; id: string }[],
    rushUntil: 0,
    watchedUntil: 0,
    nextPurchase: 0,
    nextSupply: 0,
  }
}
export type LifeState = ReturnType<typeof emptyLife>

export class Life {
  private points: Map<number, { x: number; y: number }>
  private seconds = new Map<string, number>()

  constructor(private world: World, private city: Streets, private dispatch: Dispatch, private orders: Orders, private payments: Payments, readonly db: LifeState) {
    this.points = new Map(city.nodes.map((n) => [n.id, n]))
    for (const e of city.edges) for (const key of [`${e.a} ${e.b}`, `${e.b} ${e.a}`]) this.seconds.set(key, e.seconds)
  }

  tick() {
    const now = this.world.now()
    for (const r of this.db.riders) if (now - r.last >= 1000) this.beat(r, now)

    for (const c of this.db.cancels.filter((c) => c.at <= now)) this.quietly(() => this.orders.cancel(c.id))
    this.db.cancels = this.db.cancels.filter((c) => c.at > now)

    if (now >= this.db.nextSupply) {
      this.orders.restock()
      this.db.nextSupply = now + 60_000
    }
    if (now < this.db.nextPurchase) return
    // Buys only while somebody is looking at the city.
    const pace = now < this.db.rushUntil ? 0.35 : now < this.db.watchedUntil ? 2.8 : 0
    if (pace) this.quietly(() => this.buy())
    this.db.nextPurchase = now + (pace ? -Math.log(1 - this.world.random()) * pace * 1000 : 1000)
  }

  /** What a real phone does once a second: ride, report, get the next task. */
  private beat(r: Rider, now: number) {
    const dt = Math.min((now - r.last) / 1000, 3)
    r.last = now
    if (now < r.brokenUntil) return
    if (this.ride(r, dt)) {
      try {
        const { orderId, action, epoch } = r.task!
        this.dispatch[action](orderId, r.id, epoch)
      } catch (e) {
        if (!(e instanceof Fail)) throw e
        r.task = null // came too late, the order belongs to somebody else
      }
    }
    const { x, y } = this.place(r)
    r.task = this.dispatch.heartbeat(r.id, r.name, r.node, x, y)
  }

  /** Moves only along streets. True when the goal is reached. */
  private ride(r: Rider, dt: number): boolean {
    const route = r.task?.route ?? []
    const goal = route[route.length - 1]
    for (;;) {
      if (r.left > dt) {
        r.left -= dt
        return false
      }
      dt -= r.left
      r.left = 0
      const at = route.indexOf(r.node)
      if (at < 0 || goal === r.node) return goal === r.node
      r.origin = r.node
      r.node = route[at + 1]!
      r.left = this.seconds.get(`${r.origin} ${r.node}`)!
    }
  }

  private place(r: Rider): { x: number; y: number } {
    const [a, b] = [this.points.get(r.origin)!, this.points.get(r.node)!]
    const done = r.left ? 1 - r.left / this.seconds.get(`${r.origin} ${r.node}`)! : 1
    return { x: a.x + (b.x - a.x) * done, y: a.y + (b.y - a.y) * done }
  }

  private buy() {
    const w = this.world
    const [customerId, key, shopId] = [pick(w, this.db.customers)!, uuid(w), pick(w, shops)!.id]
    const goods = sample(w, this.orders.products(shopId).filter((g) => g.available > 3), 1 + Math.floor(w.random() * 3))
    this.payments.topUp(customerId, key, w.random() < 0.03 ? 1000 : 1_000_000) // now and then a card has no money
    const { order } = this.orders.place(key, {
      customerId, shopId, address: pick(w, this.city.houses)!.id,
      items: goods.map((g) => ({ productId: g.id, quantity: 1 + Math.floor(w.random() * 2) })),
    })
    if (w.random() < 0.05) this.db.cancels.push({ at: w.now() + 500 + w.random() * 5500, id: order.id })
  }

  private quietly(action: () => void) {
    try {
      action()
    } catch (e) {
      if (!(e instanceof Fail)) throw e // a refusal is a normal answer
    }
  }

  /** Switches a phone off. By default of somebody who carries a parcel. */
  breakCourier(seconds: number): Rider {
    const now = this.world.now()
    const working = this.db.riders.filter((r) => now >= r.brokenUntil)
    const withTask = working.filter((r) => r.task)
    const loaded = withTask.filter((r) => r.task!.action === 'deliver')
    const far = loaded.filter((r) => r.task!.route.length > 3) // will not be at the door in a moment
    const chosen = pick(this.world, far.length ? far : loaded.length ? loaded : withTask.length ? withTask : working)
    if (!chosen) throw new Fail(409, 'nobody_to_stop')
    chosen.brokenUntil = now + seconds * 1000
    return chosen
  }
}
