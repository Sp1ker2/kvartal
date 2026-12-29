/** Several orders in one bag: plan and join of dispatcher/kvartal_dispatcher/assign.py. */
export const CAPACITY = 3 // parcels in one bag
export const UNREACHABLE = 1e6
const MAX_DELAY = 8 // seconds that a customer may lose because of somebody else's parcel
const MAX_DETOUR = 0.7 // of what a separate ride from the shop to the house would take

export interface Parcel {
  order: string
  pickup: number | null // null: already in the bag
  house: number
}
export interface Stop {
  order: string
  node: number
  pickup: boolean
  at: number // seconds from now
}
type Time = (from: number, to: number) => number

/** The order of stops in which customers wait the least in total. Three parcels at most, so all ways are tried. */
export function plan(time: Time, node: number, bag: Parcel[]): Stop[] {
  let [best, answer]: [number, Stop[]] = [Infinity, []]
  const go = (node: number, now: number, left: Parcel[], waited: number, stops: Stop[]) => {
    if (!left.length) {
      if (waited < best) [best, answer] = [waited, stops]
      return
    }
    if (waited + now * left.length >= best) return // everybody who still waits, waits at least until now
    left.forEach((p, i) => {
      const goal = p.pickup ?? p.house
      const ride = time(node, goal)
      const at = now + Math.min(ride, UNREACHABLE) // a place that is cut off goes to the end
      const here = ride < Infinity ? goal : node
      const next = [...stops, { order: p.order, node: goal, pickup: p.pickup !== null, at }]
      if (p.pickup !== null) go(here, at, left.with(i, { ...p, pickup: null }), waited, next)
      else go(here, at, left.toSpliced(i, 1), waited + at, next)
    })
  }
  go(node, 0, bag, 0, [])
  return answer
}

const arrivals = (stops: Stop[]) => new Map(stops.filter((s) => !s.pickup).map((s) => [s.order, s.at]))

/** Pairs [courier, order] for orders that are on the way of somebody busy; waiting goes from the oldest. */
export function join(time: Time, couriers: { id: number; node: number; bag: Parcel[] }[], waiting: (Parcel & { pickup: number })[]): [number, string][] {
  const busy = couriers.filter((c) => c.bag.length && c.bag.length < CAPACITY).map((c) => {
    const promised = arrivals(plan(time, c.node, c.bag))
    return { ...c, bag: [...c.bag], promised, last: Math.max(...promised.values()) }
  })
  const pairs: [number, string][] = []
  for (const p of waiting) {
    const alone = time(p.pickup, p.house)
    if (alone === Infinity) continue
    let best = MAX_DETOUR * alone
    let chosen: { c: (typeof busy)[number]; last: number } | undefined
    for (const c of busy) {
      if (c.bag.length === CAPACITY || time(c.node, p.pickup) > c.last) continue // full, or will be free before reaching the parcel
      const after = arrivals(plan(time, c.node, [...c.bag, p]))
      const last = Math.max(...after.values())
      if (last - c.last < best && [...c.promised].every(([o, at]) => after.get(o)! <= at + MAX_DELAY)) [best, chosen] = [last - c.last, { c, last }]
    }
    if (!chosen) continue
    chosen.c.bag.push(p)
    chosen.c.last = chosen.last
    pairs.push([chosen.c.id, p.order])
  }
  return pairs
}
