/** The dispatcher: routes, who takes which order, lost couriers. After dispatcher/kvartal_dispatcher. */
import type { Snapshot } from '../scene/types'
import { Fail, type World } from './clock'
import type { OrderEvent, Orders } from './orders'

export interface Streets {
  nodes: { id: number; x: number; y: number }[]
  edges: { id: number; a: number; b: number; seconds: number }[]
  shops: { id: number; node: number }[]
  houses: { id: number; node: number }[]
}

/** Fastest routes between all pairs of crossings, with some streets closed. */
export class Roads {
  private seconds = new Map<number, Map<number, number>>()
  private previous = new Map<number, Map<number, number>>()

  constructor(city: Streets, closed: ReadonlySet<number> = new Set()) {
    const near = new Map<number, [node: number, seconds: number][]>(city.nodes.map((n) => [n.id, []]))
    for (const e of city.edges) {
      if (closed.has(e.id)) continue
      near.get(e.a)!.push([e.b, e.seconds])
      near.get(e.b)!.push([e.a, e.seconds])
    }
    for (const n of city.nodes) this.dijkstra(n.id, near)
  }

  private dijkstra(start: number, near: Map<number, [number, number][]>) {
    const best = new Map([[start, 0]])
    const previous = new Map<number, number>()
    const open = new Set([start]) // 165 crossings: looking through all is faster than a heap
    while (open.size) {
      let node = -1
      for (const n of open) if (node < 0 || best.get(n)! < best.get(node)!) node = n
      open.delete(node)
      for (const [next, seconds] of near.get(node)!) {
        const at = best.get(node)! + seconds
        if (at >= (best.get(next) ?? Infinity)) continue
        best.set(next, at)
        previous.set(next, node)
        open.add(next)
      }
    }
    this.seconds.set(start, best)
    this.previous.set(start, previous)
  }

  time = (from: number, to: number) => this.seconds.get(from)?.get(to) ?? Infinity

  /** Crossings from start to finish, both included; empty if cut off. */
  route(start: number, finish: number): number[] {
    if (this.time(start, finish) === Infinity) return []
    const nodes = [finish]
    while (nodes[0] !== start) nodes.unshift(this.previous.get(start)!.get(nodes[0]!)!)
    return nodes
  }
}

const WAITING_WEIGHT = 0.5
const UNREACHABLE = 1e6

/** Pairs [courier, order] with the smallest total cost: all are matched together, not one by one. */
export function match(ride: number[][], waited: number[]): [number, number][] {
  if (!ride.length || !waited.length) return []
  const cost = ride.map((row) => row.map((s, o) => (s < Infinity ? s - WAITING_WEIGHT * waited[o]! : UNREACHABLE)))
  const pairs = cost.length <= waited.length ? assign(cost) : assign(waited.map((_, o) => cost.map((row) => row[o]!))).map(([o, c]): [number, number] => [c, o])
  return pairs.filter(([c, o]) => ride[c]![o]! < Infinity)
}

/** The Hungarian algorithm; there are no more rows than columns. */
function assign(cost: number[][]): [number, number][] {
  const [n, m] = [cost.length, cost[0]!.length]
  const u = new Array<number>(n + 1).fill(0)
  const v = new Array<number>(m + 1).fill(0)
  const rowOf = new Array<number>(m + 1).fill(0)
  for (let i = 1; i <= n; i++) {
    const least = new Array<number>(m + 1).fill(Infinity)
    const way = new Array<number>(m + 1).fill(0)
    const used = new Array<boolean>(m + 1).fill(false)
    let j0 = 0
    rowOf[0] = i
    do {
      used[j0] = true
      const row = rowOf[j0]!
      let [delta, j1] = [Infinity, 0]
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue
        const c = cost[row - 1]![j - 1]! - u[row]! - v[j]!
        if (c < least[j]!) ((least[j] = c), (way[j] = j0))
        if (least[j]! < delta) ((delta = least[j]!), (j1 = j))
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) ((u[rowOf[j]!]! += delta), (v[j]! -= delta))
        else least[j]! -= delta
      }
      j0 = j1
    } while (rowOf[j0])
    for (; j0; j0 = way[j0]!) rowOf[j0] = rowOf[way[j0]!]!
  }
  return rowOf.flatMap((row, j): [number, number][] => (j && row ? [[row - 1, j - 1]] : []))
}

export const LOST_AFTER = 6000

interface Phone { id: number; name: string; node: number; x: number; y: number; lastSeen: number; lost: boolean }
interface Delivery {
  orderId: string
  version: number
  state: 'waiting' | 'assigned' | 'picked_up' | 'delivered' | 'cancelled'
  pickup: number // the shop, or the place where a lost courier left the parcel
  house: number
  courier: number | null
  epoch: number // grows with every assignment: an old courier cannot act on a new one
  handovers: number
  createdAt: number
  deliveredAt: number
}
export interface Task { orderId: string; epoch: number; action: 'pickup' | 'deliver'; route: number[] }

export const emptyDispatch = () => ({ couriers: new Map<number, Phone>(), deliveries: new Map<string, Delivery>(), closed: new Map<number, number>() })
export type DispatchState = ReturnType<typeof emptyDispatch>

const tag = (orderId: string) => orderId.slice(0, 8)
const atWork = (d: Delivery) => d.state === 'assigned' || d.state === 'picked_up'

export class Dispatch {
  private started: number
  private cache?: { key: string; roads: Roads }
  private houses: Map<number, number>
  private shops: Map<number, number>

  constructor(private world: World, private city: Streets, private orders: Pick<Orders, 'pickUp' | 'deliver'>, readonly db: DispatchState = emptyDispatch()) {
    this.started = world.now()
    this.houses = new Map(city.houses.map((h) => [h.id, h.node]))
    this.shops = new Map(city.shops.map((s) => [s.id, s.node]))
  }

  knows = (address: number) => this.houses.has(address)

  /** An event of the orders service. Safe to get twice and in the wrong order. */
  onOrder(e: Pick<OrderEvent, 'orderId' | 'version' | 'status' | 'shopId' | 'address'>) {
    const [house, shop] = [this.houses.get(e.address), this.shops.get(e.shopId)]
    const state = e.status === 'paid' ? 'waiting' : e.status === 'cancelling' || e.status === 'cancelled' ? 'cancelled' : null
    if (house === undefined || shop === undefined || !state) return
    const d = this.db.deliveries.get(e.orderId)
    if (!d) {
      this.db.deliveries.set(e.orderId, { orderId: e.orderId, version: e.version, state, pickup: shop, house, courier: null, epoch: 0, handovers: 0, createdAt: this.world.now(), deliveredAt: 0 })
    } else if (d.version < e.version && (d.state === 'waiting' || d.state === 'assigned')) {
      Object.assign(d, { version: e.version, state, courier: null })
    }
  }

  private taskOf = (courier: number) => {
    for (const d of this.db.deliveries.values()) if (d.courier === courier && atWork(d)) return d
    return undefined
  }

  /** Remembers where the courier is and answers what to do next. */
  heartbeat(id: number, name: string, node: number, x: number, y: number): Task | null {
    this.db.couriers.set(id, { id, name, node, x, y, lastSeen: this.world.now(), lost: false })
    const d = this.taskOf(id)
    // The route is new every time, so a closed bridge is avoided at once.
    return d ? { orderId: d.orderId, epoch: d.epoch, action: d.state === 'assigned' ? 'pickup' : 'deliver', route: this.roads().route(node, d.state === 'assigned' ? d.pickup : d.house) } : null
  }

  pickup(orderId: string, courier: number, epoch: number) {
    const d = this.own(orderId, courier, epoch, 'assigned', 'picked_up')
    const status = this.report(() => this.orders.pickUp(orderId))
    if (status !== 'delivering') {
      // Cancelled a moment ago, or a previous courier did deliver it.
      this.finish(d, status ? 'delivered' : 'cancelled')
      throw new Fail(409, 'stale')
    }
    d.state = 'picked_up'
  }

  deliver(orderId: string, courier: number, epoch: number) {
    const d = this.own(orderId, courier, epoch, 'picked_up', 'delivered')
    if (!this.report(() => this.orders.deliver(orderId))) throw new Fail(409, 'stale')
    if (d.state === 'picked_up') this.finish(d, 'delivered')
  }

  /** The orders service has the last word. Null: it refused. */
  private report(ask: () => { status: string }): string | null {
    try {
      return ask().status
    } catch (e) {
      if (e instanceof Fail && (e.status === 404 || e.status === 409)) return null
      throw e
    }
  }

  private own(orderId: string, courier: number, epoch: number, ...states: Delivery['state'][]): Delivery {
    const d = this.db.deliveries.get(orderId)
    if (!d || d.courier !== courier || d.epoch !== epoch || !states.includes(d.state)) throw new Fail(409, 'stale')
    return d
  }

  private finish(d: Delivery, state: 'delivered' | 'cancelled') {
    d.state = state
    if (state === 'delivered') d.deliveredAt = this.world.now()
  }

  /** One round of work, once a second. */
  tick(): Snapshot {
    const now = this.world.now()
    // After a pause nobody has reported yet, which does not mean that everybody is lost.
    if (now - this.started > LOST_AFTER) this.takeFromLost()
    for (const [id, until] of this.db.closed) if (until < now) this.db.closed.delete(id)
    this.assign()
    return this.snapshot()
  }

  private takeFromLost() {
    for (const c of this.db.couriers.values()) {
      if (c.lastSeen >= this.world.now() - LOST_AFTER) continue
      c.lost = true
      const d = this.taskOf(c.id)
      if (!d) continue
      if (d.state === 'picked_up') d.pickup = c.node // the parcel waits where its courier was last seen
      Object.assign(d, { state: 'waiting', courier: null, epoch: d.epoch + 1, handovers: d.handovers + 1 })
    }
  }

  private waiting = () => [...this.db.deliveries.values()].filter((d) => d.state === 'waiting').sort((a, b) => a.createdAt - b.createdAt).slice(0, 300)

  private assign() {
    const now = this.world.now()
    const busy = new Set([...this.db.deliveries.values()].filter(atWork).map((d) => d.courier))
    const free = [...this.db.couriers.values()].filter((c) => !c.lost && c.lastSeen > now - LOST_AFTER && !busy.has(c.id))
    const waiting = this.waiting()
    const roads = this.roads()
    for (const [c, o] of match(free.map((f) => waiting.map((w) => roads.time(f.node, w.pickup))), waiting.map((w) => (now - w.createdAt) / 1000))) {
      Object.assign(waiting[o]!, { state: 'assigned', courier: free[c]!.id, epoch: waiting[o]!.epoch + 1 })
    }
  }

  private roads(): Roads {
    const now = this.world.now()
    const closed = [...this.db.closed].filter(([, until]) => until > now).map(([id]) => id).sort((a, b) => a - b)
    if (this.cache?.key !== closed.join()) this.cache = { key: closed.join(), roads: new Roads(this.city, new Set(closed)) }
    return this.cache!.roads
  }

  private snapshot(): Snapshot {
    const roads = this.roads()
    const now = this.world.now()
    return {
      couriers: [...this.db.couriers.values()].sort((a, b) => a.id - b.id).map((c) => {
        const d = this.taskOf(c.id)
        const base = { id: c.id, name: c.name, x: Math.round(c.x * 1000) / 1000, y: Math.round(c.y * 1000) / 1000 }
        if (c.lost || !d) return { ...base, state: c.lost ? 'lost' : 'free' }
        const goal = d.state === 'assigned' ? d.pickup : d.house
        const eta = roads.time(c.node, goal) + (d.state === 'assigned' ? roads.time(d.pickup, d.house) : 0)
        return { ...base, state: d.state === 'assigned' ? 'to_parcel' : 'to_customer', order: tag(d.orderId), route: roads.route(c.node, goal), eta: eta < Infinity ? Math.round(eta) : null }
      }),
      closed: [...this.db.closed].filter(([, until]) => until > now).map(([id]) => id).sort((a, b) => a - b),
      waiting: this.waiting().map((d) => ({ order: tag(d.orderId), node: d.pickup, handovers: d.handovers })),
    }
  }

  closeRoad(edge: number, seconds: number) {
    if (!this.city.edges.some((e) => e.id === edge)) throw new Fail(404, 'not_found')
    this.db.closed.set(edge, this.world.now() + seconds * 1000)
  }

  stats() {
    const now = this.world.now()
    const all = [...this.db.deliveries.values()]
    const phones = [...this.db.couriers.values()]
    const done = all.filter((d) => d.state === 'delivered' && d.deliveredAt > now - 600_000)
    const took = done.map((d) => (d.deliveredAt - d.createdAt) / 1000).sort((a, b) => a - b)
    const percentile = (p: number) => {
      const at = p * (took.length - 1)
      const [low, high] = [took[Math.floor(at)] ?? 0, took[Math.ceil(at)] ?? 0]
      return Math.round((low + (high - low) * (at % 1 || 0)) * 10) / 10
    }
    return {
      waiting: all.filter((d) => d.state === 'waiting').length,
      active: all.filter(atWork).length,
      couriers: phones.filter((c) => !c.lost).length,
      lost: phones.filter((c) => c.lost).length,
      delivered: done.length,
      handovers: done.reduce((sum, d) => sum + d.handovers, 0),
      medianSeconds: percentile(0.5),
      p95Seconds: percentile(0.95),
    }
  }

  /** The city stood still for a while: nobody was late and nobody is lost. */
  resume(pause: number) {
    this.started = this.world.now()
    for (const d of this.db.deliveries.values()) if (d.state !== 'delivered') d.createdAt += pause
  }

  forget(orders: ReadonlySet<string>) {
    for (const id of orders) this.db.deliveries.delete(id)
  }
}
