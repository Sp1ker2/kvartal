import type { Courier } from './types'

type Point = [number, number]
const near = (a: number, b: number) => Math.abs(a - b) < 0.02
const onStreet = (v: number) => near(v, Math.round(v))

/**
 * The way between two positions reported a second apart. Couriers ride along
 * streets, so a turn goes through the corner and not across the yards.
 */
export function wayBetween([x0, y0]: Point, [x1, y1]: Point): Point[] {
  if (near(x0, x1) || near(y0, y1)) return [[x0, y0], [x1, y1]]
  if (onStreet(y0) && onStreet(x1)) return [[x0, y0], [x1, y0], [x1, y1]]
  if (onStreet(x0) && onStreet(y1)) return [[x0, y0], [x0, y1], [x1, y1]]
  return [[x0, y0], [x1, y1]]
}

const length = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1])

/** Position after a part (0..1) of the way, and the direction of riding. */
export function along(way: Point[], part: number): { x: number; y: number; dx: number; dy: number } {
  const total = way.slice(1).reduce((sum, p, i) => sum + length(way[i]!, p), 0)
  let left = Math.min(Math.max(part, 0), 1) * total
  for (let i = 1; i < way.length; i++) {
    const a = way[i - 1]!
    const b = way[i]!
    const step = length(a, b)
    if (step > 0 && (left <= step || i === way.length - 1)) {
      const t = Math.min(left / step, 1)
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, dx: (b[0] - a[0]) / step, dy: (b[1] - a[1]) / step }
    }
    left -= step
  }
  const [x, y] = way[way.length - 1]!
  return { x, y, dx: 0, dy: 0 }
}

/** A courier on the screen: glides between the reports of the dispatcher. */
export class Rider {
  x: number
  y: number
  dx = 1
  dy = 0
  ridden = 0
  private way: Point[]
  private started = 0

  constructor(public info: Courier) {
    this.x = info.x
    this.y = info.y
    this.way = [[info.x, info.y]]
  }

  report(info: Courier, now: number) {
    this.info = info
    const far = Math.abs(info.x - this.x) + Math.abs(info.y - this.y) > 4 // we were away for a while
    this.way = far ? [[info.x, info.y]] : wayBetween([this.x, this.y], [info.x, info.y])
    this.started = now
  }

  move(now: number, reportMs = 1100) {
    const p = along(this.way, (now - this.started) / reportMs)
    this.ridden += Math.abs(p.x - this.x) + Math.abs(p.y - this.y)
    this.x = p.x
    this.y = p.y
    if (p.dx || p.dy) {
      this.dx = p.dx
      this.dy = p.dy
    }
  }
}
