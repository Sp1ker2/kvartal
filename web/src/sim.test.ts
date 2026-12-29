// @vitest-environment node
import cityData from '@city'
import { expect, test } from 'vitest'
import { CityServer, emptyCity, newCity } from '@sim/city'
import { Fail, pick, type World } from '@sim/clock'
import { join, plan, type Parcel } from '@sim/batch'
import { Dispatch, match, Roads, type Streets } from '@sim/dispatch'
import { Orders } from '@sim/orders'
import { Payments, split } from '@sim/payments'

const streets = cityData as Streets
const BRIDGES = [65, 142, 218]

/** Repeatable chance and a clock that moves only when told to. */
function world(seed = 1): World & { at: number } {
  let a = seed
  return {
    at: 1_800_000_000_000,
    now() { return this.at },
    random() {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
    },
  }
}
const [anna, boris] = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002']
const orderId = (n: number) => `00000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, '0')}`

function open(w = world(), state = emptyCity(w, streets)) {
  const city = new CityServer(w, streets, state)
  const run = (seconds: number, each = () => {}) => {
    for (let i = 0; i < seconds * 10; i++) ((w.at += 100), city.tick(), each())
  }
  const call = (method: string, path: string, body?: unknown, key?: string) => city.answer({ method, path, body, key }) as { status: number; body: any }
  return { w, city, run, call }
}
const bun = { shopId: 1, address: 10, items: [{ productId: 102, quantity: 2 }] }

test('payments: a repeat moves nothing, a refund returns everything, the commission loses no kopeck', () => {
  const p = new Payments(world())
  const charge = { orderId: orderId(5), customerId: anna, shopId: 1, amount: 9999 }
  expect(p.topUp(anna, 'gift', 20_000)).toBe(20_000)
  expect(p.topUp(anna, 'gift', 20_000)).toBe(20_000)
  for (let i = 0; i < 3; i++) expect(p.capture(charge)).toBe('captured')
  expect(p.balance(anna)).toBe(10_001)
  expect(() => p.capture({ ...charge, amount: 1 })).toThrow('mismatch')
  for (let i = 0; i < 2; i++) p.settle(orderId(5))
  expect(() => p.cancel(orderId(5))).toThrow('settled')
  expect(p.audit()).toMatchObject({ ok: true, settled: 9999, revenue: 999, escrow: 0 })
  expect(split(9999)).toEqual({ fee: 999, share: 9000 })

  p.capture({ ...charge, orderId: orderId(6) })
  for (let i = 0; i < 2; i++) expect(p.cancel(orderId(6))).toBe('refunded')
  expect(p.balance(anna)).toBe(10_001)
  expect(p.capture({ ...charge, orderId: orderId(7), amount: 10_002 })).toBe('declined')
  expect(p.audit().ok).toBe(true)
})

test('payments: a charge that comes after its cancellation takes nothing', () => {
  const p = new Payments(world())
  p.topUp(anna, 'gift', 5000)
  expect(p.cancel(orderId(1))).toBe('cancelled')
  expect(p.capture({ orderId: orderId(1), customerId: anna, shopId: 1, amount: 5000 })).toBe('cancelled')
  expect(p.balance(anna)).toBe(5000)
})

test('the audit notices a changed balance and a changed stock', () => {
  const { city, call } = open()
  call('POST', '/session')
  expect(city.health().verdict).toBe('ok')
  city.payments.db.accounts.set('world', -1)
  expect(city.health()).toMatchObject({ verdict: 'broken', money: { ok: false } })
  city.orders.db.products.get(101)!.onHand--
  expect(city.orders.audit().wrongProducts).toBe(1)
})

test('orders: the last goods are sold once, the same key buys once', () => {
  const o = new Orders(world())
  const cake = (customerId: string, quantity: number) => ({ customerId, shopId: 1, address: 1, items: [{ productId: 104, quantity }] })
  const { order } = o.place('k', cake(anna, 15))
  expect(o.place('k', cake(anna, 15))).toEqual({ order, created: false })
  expect(() => o.place('k', cake(anna, 1))).toThrow('key_reused')
  try {
    o.place('k', { ...cake(boris, 6), items: [{ productId: 101, quantity: 1 }, { productId: 104, quantity: 6 }] })
    expect.unreachable()
  } catch (e) {
    expect((e as Fail).details).toEqual([{ productId: 104, requested: 6, available: 5 }])
  }
  expect(o.products(1)[0]!.available).toBe(5000) // nothing of a refused order stays reserved
  expect(() => o.place('z', { ...cake(boris, 1), shopId: 2 })).toThrow('unknown_product')
  expect(() => o.deliver(order.id)).toThrow('wrong_status')
  o.cancel(order.id)
  expect(o.cancel(order.id).status).toBe('cancelling')
})

test('roads: a closed bridge is avoided, without bridges there is no way', () => {
  const [west, east] = [30, 44]
  const [usual, detour] = [new Roads(streets), new Roads(streets, new Set([65]))]
  expect(detour.time(west, east)).toBeGreaterThan(usual.time(west, east))
  expect(new Roads(streets, new Set(BRIDGES)).route(west, east)).toEqual([])
  const route = usual.route(west, east)
  const ride = route.slice(1).map((n, i) => streets.edges.find((e) => [e.a, e.b].includes(n) && [e.a, e.b].includes(route[i]!))!.seconds)
  expect(ride.reduce((a, b) => a + b)).toBeCloseTo(usual.time(west, east))
})

test('couriers and orders are matched together, and nobody waits forever', () => {
  expect(match([[1, 2], [2, 50]], [0, 0]).sort()).toEqual([[0, 1], [1, 0]])
  expect(match([], [0])).toEqual([])
  expect(match([[Infinity, 5]], [0, 0])).toEqual([[0, 1]])
  expect(match([[Infinity]], [0])).toEqual([])
  expect(match([[30, 1]], [10, 0])).toEqual([[0, 1]])
  expect(match([[30, 1]], [90, 0])).toEqual([[0, 0]])
  // Against all permutations of small random tables.
  const w = world(3)
  const best = (cost: number[][], used: number[] = []): number =>
    used.length === cost.length ? 0 : Math.min(...cost[0]!.map((_, o) => (used.includes(o) ? Infinity : cost[used.length]![o]! + best(cost, [...used, o]))))
  for (let i = 0; i < 200; i++) {
    const cost = Array.from({ length: 1 + (i % 4) }, () => Array.from({ length: 5 }, () => Math.floor(w.random() * 50)))
    const pairs = match(cost, [0, 0, 0, 0, 0])
    expect(pairs).toHaveLength(cost.length)
    expect(pairs.reduce((sum, [c, o]) => sum + cost[c]![o]!, 0)).toBe(best(cost))
  }
})

test('several orders in one bag: the nearest door first, only on the way, nobody waits much longer', () => {
  const line = (...points: number[]) => (a: number, b: number) => Math.abs(points[a]! - points[b]!)
  const inBag = (order: string, house: number): Parcel => ({ order, pickup: null, house })
  const at = (order: string, house: number) => ({ order, pickup: 1, house })
  const time = line(0, 10, 30, 33, -20) // courier, shop, house, its neighbour, the other side
  expect(plan(time, 0, [at('far', 3), at('near', 2)]).slice(2).map((s) => [s.order, s.at])).toEqual([['near', 30], ['far', 33]])
  expect(plan(time, 0, [])).toEqual([])
  const cut = (a: number, b: number) => (a !== b && [a, b].includes(2) ? Infinity : time(a, b))
  expect(plan(cut, 0, [inBag('cut', 2), inBag('open', 3)]).map((s) => s.order)).toEqual(['open', 'cut'])

  const busy = [{ id: 7, node: 0, bag: [at('a', 2)] }]
  expect(join(time, busy, [at('b', 3)])).toEqual([[7, 'b']])
  expect(join(time, busy, [at('b', 4)])).toEqual([])
  expect(join(time, [{ id: 7, node: 0, bag: [] }], [at('b', 3)])).toEqual([])
  expect(join(time, [{ id: 7, node: 2, bag: [inBag('a', 3)] }], [at('b', 2)])).toEqual([])
  expect(join(time, busy, [at('b', 3), at('c', 3), at('d', 3)])).toHaveLength(2) // three places in a bag
})

test('one ride for two orders: a lost courier hands both over, a cancelled one does not stop the other', () => {
  const w = world()
  const orders = { pickUp: () => ({ status: 'delivering' }), deliver: () => ({ status: 'delivered' }) }
  const d = new Dispatch(w, streets, orders as unknown as Orders)
  const beat = (id: number, node: number) => d.heartbeat(id, `c${id}`, node, 0, 0)
  const step = (id: number, node: number) => {
    const task = beat(id, node)!
    d[task.action](task.orderId, id, task.epoch)
    return task
  }
  const paid = (n: number, version = 2, status: 'paid' | 'cancelling' = 'paid') => d.onOrder({ orderId: orderId(n), version, status, shopId: 1, address: 10 })
  const [shop, house] = [streets.shops[0]!.node, streets.houses.find((h) => h.id === 10)!.node]
  w.at += 60_000
  beat(1, 0)
  for (const n of [1, 2, 3, 4]) paid(n)
  const shown = d.tick()
  expect(shown.waiting).toHaveLength(1) // the bag is full
  expect(shown.couriers[0]!.orders!.map((o) => o.before)).toEqual([0, 1, 2])
  const carried = [...d.db.deliveries.values()].filter((x) => x.state === 'assigned').map((x) => x.orderId)
  d.onOrder({ orderId: carried[0]!, version: 3, status: 'cancelling', shopId: 1, address: 10 })
  const old = [step(1, shop), step(1, shop)]
  expect(old.map((t) => [t.action, t.orderId])).toEqual([['pickup', carried[1]], ['pickup', carried[2]]])
  beat(1, 50)
  w.at += 7000
  beat(2, 164)
  d.tick()
  for (const t of old) expect(() => d.deliver(t.orderId, 1, t.epoch)).toThrow('stale')
  const done: string[] = []
  for (let node = 164, task = beat(2, node); task; task = beat(2, node)) {
    node = task.route.at(-1)!
    done.push(step(2, node).action)
    d.tick()
  }
  expect(done.filter((a) => a === 'deliver')).toHaveLength(3)
  expect(d.stats()).toMatchObject({ delivered: 3, handovers: 2, active: 0, waiting: 0 })
  expect(d.stats().joined).toBeGreaterThan(0)
  expect(house).toBe(d.db.deliveries.get(carried[1]!)!.house)
})

test('a lost courier hands the parcel over and cannot deliver it later', () => {
  const w = world()
  const status = new Map<string, string>()
  const orders = { pickUp: (id: string) => ({ status: status.get(id) ?? 'delivering' }), deliver: () => ({ status: 'delivered' }) }
  const d = new Dispatch(w, streets, orders as unknown as Orders)
  const beat = (id: number, node: number) => d.heartbeat(id, `c${id}`, node, 0, 0)
  w.at += 60_000
  beat(1, 0)
  d.onOrder({ orderId: orderId(1), version: 2, status: 'paid', shopId: 1, address: 10 })
  d.tick()
  const old = beat(1, 0)!
  expect(old.action).toBe('pickup')
  d.pickup(orderId(1), 1, old.epoch)
  beat(1, 50)
  w.at += 7000
  beat(2, 164)
  expect(d.tick().couriers.map((c) => c.state)).toEqual(['lost', 'to_parcel'])
  const task = beat(2, 164)!
  expect([task.action, task.route.at(-1)]).toEqual(['pickup', 50]) // where the parcel was left
  expect(() => d.deliver(orderId(1), 1, old.epoch)).toThrow('stale')
  expect(beat(1, 50)).toBeNull()
  d.pickup(orderId(1), 2, task.epoch)
  d.deliver(orderId(1), 2, task.epoch)
  expect(d.stats()).toMatchObject({ delivered: 1, handovers: 1 })
  d.onOrder({ orderId: orderId(1), version: 2, status: 'paid', shopId: 1, address: 10 }) // repeated: changes nothing
  expect(d.stats().waiting).toBe(0)
  // Cancelled while the courier was riding, and the event has not come yet.
  d.onOrder({ orderId: orderId(2), version: 2, status: 'paid', shopId: 2, address: 9 })
  d.tick()
  const [who, late] = [1, 2].map((id): [number, ReturnType<typeof beat>] => [id, beat(id, 0)]).find(([, t]) => t)!
  orders.pickUp = () => { throw new Fail(409, 'wrong_status') }
  expect(() => d.pickup(orderId(2), who, late!.epoch)).toThrow('stale')
  expect(d.stats()).toMatchObject({ active: 0, waiting: 0 })
})

test('a purchase through the API: paid once, delivered, the shop gets its money', () => {
  const { city, run, call } = open()
  expect(call('GET', '/orders').status).toBe(401)
  expect(call('POST', '/session').body.balance).toBe(500_000)
  expect(call('POST', '/orders', { ...bun, address: 0 }, 'k').body.error.code).toBe('unknown_address')
  const { body } = call('POST', '/orders', bun, 'k')
  expect(call('POST', '/orders', bun, 'k').body.id).toBe(body.id)
  run(60)
  const [order] = call('GET', '/orders').body
  expect(order).toMatchObject({ status: 'completed', total: 30_000 })
  expect(order).not.toHaveProperty('request')
  expect(call('GET', `/orders/${order.id}/history`).body.map((h: { status: string }) => h.status)).toEqual(['awaiting_payment', 'paid', 'delivering', 'delivered', 'completed'])
  expect(call('POST', '/session').body.balance).toBe(470_000)
  expect(city.health()).toMatchObject({ verdict: 'ok', money: { settled: 30_000, revenue: 3000 } })
  expect(call('POST', `/orders/${order.id}/cancel`).body.error.code).toBe('wrong_status')
})

test('the control panel needs a login, and another buyer is not visible', () => {
  const { city, call, run } = open()
  for (const path of ['/control/state', '/control/orders']) expect(call('GET', path).status).toBe(401)
  expect(call('POST', '/control/login', { password: 'x' }).status).toBe(401)
  call('POST', '/control/demo')
  call('POST', '/session')
  city.watched()
  run(20)
  const list = call('GET', '/control/orders').body
  expect(list.length).toBeGreaterThan(2)
  expect(call('GET', '/orders').body).toEqual([])
  expect(call('GET', `/orders/${list[0].id}/history`).status).toBe(404)
  expect(call('POST', '/control/roads/9999/close').status).toBe(404)
})

test('lost answers: the money is taken once, the order waits and goes on', () => {
  const { city, run, call } = open()
  call('POST', '/control/demo')
  call('POST', '/session')
  call('POST', '/control/outage', { mode: 'lose_response' })
  call('POST', '/orders', bun, 'k')
  run(5)
  expect(call('GET', '/orders').body[0].status).toBe('awaiting_payment')
  expect(call('POST', '/session').body.balance).toBe(470_000)
  expect(city.health()).toMatchObject({ verdict: 'moving', money: { escrow: 30_000 }, stock: { heldTotal: 0 } })
  run(80)
  expect(call('GET', '/orders').body[0].status).toBe('completed')
  expect(call('POST', '/session').body.balance).toBe(470_000)
})

test('payments off: a cancelled order is never charged', () => {
  const { run, call, city } = open()
  call('POST', '/control/demo')
  call('POST', '/session')
  call('POST', '/control/outage', { mode: 'refuse' })
  const { body } = call('POST', '/orders', bun, 'k')
  run(3)
  expect(call('POST', `/orders/${body.id}/cancel`).body.status).toBe('cancelling')
  run(30)
  expect(call('GET', '/orders').body[0]).toMatchObject({ status: 'cancelled', reason: 'customer' })
  expect(call('POST', '/session').body.balance).toBe(500_000)
  expect(city.health().verdict).toBe('ok')
})

test.each([1, 2, 3, 4, 5])('chaos %i: after random failures money and goods agree', (seed) => {
  const { w, city, run, call } = open(world(seed))
  call('POST', '/control/demo')
  const stuck: (() => void)[] = [] // requests that the network delivers late and twice
  const capture = city.payments.capture.bind(city.payments)
  city.payments.capture = (c) => (stuck.push(() => capture(c)), capture(c))
  run(150, () => {
    if (w.random() < 0.01) call('POST', '/control/rush')
    if (w.random() < 0.01) call('POST', '/control/break')
    if (w.random() < 0.01) call('POST', '/control/outage', { mode: w.random() < 0.5 ? 'refuse' : 'lose_response' })
    if (w.random() < 0.005) call('POST', `/control/roads/${pick(w, BRIDGES)}/close`)
    if (w.random() < 0.05) city.answer({ method: 'POST', path: '/session' })
    if (w.random() < 0.05 && city.orders.db.orders.size) try { city.orders.cancel(pick(w, [...city.orders.db.orders.keys()])!) } catch (e) { expect(e).toBeInstanceOf(Fail) }
    if (w.random() < 0.05 && stuck.length) stuck.splice(Math.floor(w.random() * stuck.length), 1)[0]!()
    const { stock, money, verdict } = city.health()
    expect([stock.ok, money.ok, verdict !== 'broken']).toEqual([true, true, true])
  })
  city.state.life.rushUntil = 0
  run(400)
  const { stock, money, verdict } = city.health()
  expect(verdict).toBe('ok')
  expect(money.escrow).toBe(0)
  expect(Object.keys(stock.orders).sort()).toEqual(['cancelled', 'completed']) // nobody is forgotten
  expect(stock.orders.completed).toBeGreaterThan(30)
  expect(city.dispatch.stats().active).toBe(0)
})

test('a new city is busy from the first second', () => {
  const w = world()
  const { city, run } = open(w, newCity(w, streets))
  expect(city.dispatch.stats().delivered).toBeGreaterThan(5)
  run(1)
  expect(city.picture!.couriers.filter((c) => c.state !== 'free').length).toBeGreaterThan(0)
  expect(city.dispatch.stats().lost).toBe(0)
  expect(city.health().verdict).toBe('ok')
})

test('in a rush couriers take several orders at once, and every own order knows its place', () => {
  const { city, run, call } = open()
  city.watched()
  run(20)
  call('POST', '/control/demo')
  call('POST', '/control/rush')
  let most = 0
  run(40, () => {
    for (const c of city.picture?.couriers ?? []) {
      const orders = c.orders ?? []
      most = Math.max(most, orders.length)
      expect(orders.map((o) => o.before)).toEqual(orders.map((_, i) => i))
      for (const o of orders) expect(o.until).toBeLessThanOrEqual(c.route!.length)
    }
  })
  expect(most).toBe(3)
  run(60)
  expect(city.dispatch.stats().joined).toBeGreaterThan(5)
})

test('a long life does not grow without end, and the sums stay', () => {
  const { city, run, call } = open()
  call('POST', '/control/demo')
  call('POST', '/session')
  call('POST', '/orders', bun, 'k')
  for (let i = 0; i < 12; i++) ((call('POST', '/control/rush'), run(30)))
  run(200)
  expect(city.state.shops.orders.size).toBeLessThan(510)
  expect(city.state.shops.past.settled).toBeGreaterThan(0)
  expect(city.health().verdict).toBe('ok')
  expect(call('GET', '/orders').body).toHaveLength(1) // own orders are kept
})

test('the city goes on from a save, and nobody is lost because the page was closed', () => {
  const a = open()
  a.city.watched()
  a.call('POST', '/session')
  a.call('POST', '/orders', bun, 'k')
  a.run(8)
  const saved = structuredClone(a.city.state)
  const w = world(9)
  w.at = a.w.at + 3_600_000
  const b = open(w, saved)
  b.run(60)
  expect(b.city.dispatch.stats()).toMatchObject({ lost: 0, handovers: 0 })
  expect(b.city.dispatch.stats().p95Seconds).toBeLessThan(120)
  expect(b.call('GET', '/orders').body[0].status).toBe('completed')
  expect(b.city.health().verdict).toBe('ok')
})
