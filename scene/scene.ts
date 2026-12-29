import { day, night, shade, type Palette } from './palette'
import { Rider } from './motion'
import type { City, House, Shop, Snapshot } from './types'

export type { City, Courier, House, Shop, Snapshot } from './types'

export interface Focus {
  house?: number | null
  /** Tags of the orders whose couriers are named and whose routes are drawn. */
  orders?: string[]
}

interface Sprite {
  depth: number
  image: HTMLCanvasElement
  x: number
  y: number
  w: number
  h: number
  house?: House
}

const LEVEL = 0.6 // height of one unit against the half-width of a block
const awnings = ['#d8432a', '#4f9a4a', '#dca52a']

/**
 * An isometric city on a canvas. Knows nothing about Vue or Angular: the shop
 * and the control panel give it snapshots and get clicks back.
 */
export class CityScene {
  onHouse?: (house: House) => void
  onHover?: (house: House | null, x: number, y: number) => void

  private ctx: CanvasRenderingContext2D
  private pal: Palette = day
  private half = 40 // half of the width of a block on the screen, in CSS pixels
  private originX = 0
  private originY = 0
  private zoom = 1
  private panX = 0
  private panY = 0
  private ground = document.createElement('canvas')
  private sprites: Sprite[] = []
  private riders = new Map<number, Rider>()
  private snapshot: Snapshot = { couriers: [], closed: [], waiting: [] }
  private focus: Focus = {}
  private frame = 0
  private visible = true
  private dirty = true
  private calm = matchMedia('(prefers-reduced-motion: reduce)')
  private stop = new AbortController()
  private watch: (ResizeObserver | IntersectionObserver)[] = []
  private nodes: Map<number, { x: number; y: number }>
  private houses: Map<number, House>

  constructor(private canvas: HTMLCanvasElement, private city: City) {
    this.ctx = canvas.getContext('2d')!
    this.nodes = new Map(city.nodes.map((n) => [n.id, n]))
    this.houses = new Map(city.houses.map((h) => [h.id, h]))
    const resize = new ResizeObserver(() => (this.dirty = true))
    const seen = new IntersectionObserver(([e]) => (this.visible = e!.isIntersecting))
    resize.observe(canvas)
    seen.observe(canvas)
    this.watch = [resize, seen]
    this.listen()
    const loop = (now: number) => {
      this.frame = requestAnimationFrame(loop)
      if (this.visible) this.draw(now)
    }
    this.frame = requestAnimationFrame(loop)
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    this.stop.abort()
    this.watch.forEach((w) => w.disconnect())
  }

  setNight(on: boolean) {
    this.pal = on ? night : day
    this.dirty = true
  }

  setFocus(focus: Focus) {
    this.focus = focus
  }

  setZoom(zoom: number) {
    this.zoom = Math.min(3, Math.max(1, zoom))
    this.dirty = true
  }

  getZoom() {
    return this.zoom
  }

  /** Moves the map so that the point is in the middle. */
  lookAt(x: number, y: number) {
    this.layout()
    const [sx, sy] = this.project(x, y)
    this.panX += this.canvas.clientWidth / 2 - sx
    this.panY += this.canvas.clientHeight / 2 - sy
    this.dirty = true
  }

  update(snapshot: Snapshot) {
    const now = performance.now()
    this.snapshot = snapshot
    const known = new Set<number>()
    for (const c of snapshot.couriers) {
      known.add(c.id)
      const rider = this.riders.get(c.id)
      if (rider) rider.report(c, now)
      else this.riders.set(c.id, new Rider(c))
    }
    for (const id of this.riders.keys()) if (!known.has(id)) this.riders.delete(id)
  }

  // --- geometry

  private project(x: number, y: number, z = 0): [number, number] {
    return [this.originX + (x - y) * this.half, this.originY + (x + y) * (this.half / 2) - z * this.half * LEVEL]
  }

  private layout() {
    const { clientWidth: w, clientHeight: h } = this.canvas
    const { width, height } = this.city
    const fit = Math.min(w / (width + height + 0.6), h / ((width + height) / 2 + 1.7))
    this.half = fit * this.zoom
    const mapW = (width + height) * this.half
    const mapH = ((width + height) / 2) * this.half
    const limitX = Math.max(0, (mapW - w) / 2 + 30)
    const limitY = Math.max(0, (mapH - h) / 2 + 60)
    this.panX = Math.min(limitX, Math.max(-limitX, this.panX))
    this.panY = Math.min(limitY, Math.max(-limitY, this.panY))
    this.originX = w / 2 - ((width - height) / 2) * this.half + this.panX
    this.originY = (h - mapH) / 2 + this.half * 0.45 + this.panY
  }

  private poly(ctx: CanvasRenderingContext2D, points: [number, number][], fill: string) {
    ctx.beginPath()
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
  }

  private tile(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, fill: string, z = 0) {
    this.poly(ctx, [this.project(x0, y0, z), this.project(x1, y0, z), this.project(x1, y1, z), this.project(x0, y1, z)], fill)
  }

  // --- the still part of the city is painted once

  private rebuild() {
    this.layout()
    const ratio = Math.min(devicePixelRatio || 1, 2)
    const { clientWidth: w, clientHeight: h } = this.canvas
    for (const c of [this.canvas, this.ground]) {
      c.width = Math.round(w * ratio)
      c.height = Math.round(h * ratio)
    }
    const g = this.ground.getContext('2d')!
    g.setTransform(ratio, 0, 0, ratio, 0, 0)
    this.paintGround(g)
    this.sprites = [
      ...this.city.houses.map((house) => this.houseSprite(house, ratio)),
      ...this.city.shops.map((shop) => this.shopSprite(shop, ratio)),
      ...this.city.trees.map((t, i) => this.treeSprite(t.x, t.y, i, ratio)),
    ].sort((a, b) => a.depth - b.depth)
    this.dirty = false
  }

  private paintGround(g: CanvasRenderingContext2D) {
    const { city, pal } = this
    const [W, H] = [city.width, city.height]
    const edge = 0.32
    const [a, b, c] = [this.project(-edge, H + edge), this.project(W + edge, H + edge), this.project(W + edge, -edge)]
    const thick = this.half * 0.2
    this.poly(g, [a, b, [b[0], b[1] + thick], [a[0], a[1] + thick]], shade(pal.plate, -0.12))
    this.poly(g, [b, c, [c[0], c[1] + thick], [b[0], b[1] + thick]], pal.plate)
    this.tile(g, -edge, -edge, W + edge, H + edge, pal.road)

    const water = new Set(city.water.map(String))
    const parks = new Set(city.parks.map(String))
    const colour = (x: number, y: number) =>
      water.has(`${x},${y}`) ? pal.water : parks.has(`${x},${y}`) ? pal.park : pal.lot
    const streets = new Set(city.edges.map((e) => `${e.a}-${e.b}`))
    const id = (x: number, y: number) => y * (W + 1) + x
    const m = 0.11
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) this.tile(g, x + m, y + m, x + 1 - m, y + 1 - m, colour(x, y))
    }
    // Where there is no street, the neighbouring blocks grow together.
    for (let y = 0; y <= H; y++) {
      for (let x = 0; x <= W; x++) {
        if (x < W && !streets.has(`${id(x, y)}-${id(x + 1, y)}`)) {
          const above = y > 0 ? colour(x, y - 1) : colour(x, y)
          this.tile(g, x + m, y - (y > 0 ? m + 0.01 : edge), x + 1 - m, y + (y < H ? m + 0.01 : edge), above === colour(x, Math.min(y, H - 1)) ? above : pal.lot)
        }
        if (y < H && !streets.has(`${id(x, y)}-${id(x, y + 1)}`)) {
          this.tile(g, x - m - 0.01, y + m, x + m + 0.01, y + 1 - m, colour(Math.min(x, W - 1), y))
        }
      }
    }
    // Bridges and closed-over river stretches hide the water, so paint it whole first.
    for (const [x, y] of city.water) {
      this.tile(g, x + m, y - (water.has(`${x},${y - 1}`) || y === 0 ? (y === 0 ? edge : m) : -m), x + 1 - m,
        y + 1 + (water.has(`${x},${y + 1}`) || y === H - 1 ? (y === H - 1 ? edge : m) : -m), pal.water)
      g.strokeStyle = pal.ripple
      g.lineWidth = Math.max(1, this.half * 0.03)
      for (const [dx, dy] of [[0.3, 0.3], [0.6, 0.55], [0.4, 0.8]] as const) {
        g.beginPath()
        g.moveTo(...this.project(x + dx, y + dy))
        g.lineTo(...this.project(x + dx, y + dy + 0.14))
        g.stroke()
      }
    }
    g.setLineDash([this.half * 0.12, this.half * 0.14])
    g.strokeStyle = pal.lane
    g.lineWidth = Math.max(1, this.half * 0.035)
    for (const e of city.edges) {
      const p = this.nodes.get(e.a)!
      const q = this.nodes.get(e.b)!
      if (e.bridge) this.paintBridge(g, p.x, p.y)
      else if (e.wide) {
        const [dx, dy] = [(q.x - p.x) * 0.18, (q.y - p.y) * 0.18]
        g.beginPath()
        g.moveTo(...this.project(p.x + dx, p.y + dy))
        g.lineTo(...this.project(q.x - dx, q.y - dy))
        g.stroke()
      }
    }
    g.setLineDash([])
    if (pal.lit) {
      for (const n of city.nodes) {
        if ((n.x + n.y) % 2) continue
        const [x, y] = this.project(n.x, n.y)
        const glow = g.createRadialGradient(x, y, 0, x, y, this.half * 0.55)
        glow.addColorStop(0, 'rgba(255,207,112,.30)')
        glow.addColorStop(1, 'rgba(255,207,112,0)')
        g.fillStyle = glow
        g.fillRect(x - this.half, y - this.half, this.half * 2, this.half * 2)
      }
    }
  }

  private paintBridge(g: CanvasRenderingContext2D, x: number, y: number) {
    const { pal } = this
    const w = 0.15
    this.tile(g, x - 0.02, y - w + 0.09, x + 1.02, y + w + 0.09, shade(pal.water, -0.25))
    this.tile(g, x - 0.06, y - w, x + 1.06, y + w, pal.bridge, 0.05)
    g.save()
    g.setLineDash([])
    g.strokeStyle = pal.rail
    g.lineWidth = Math.max(1, this.half * 0.04)
    for (const side of [-w, w]) {
      g.beginPath()
      g.moveTo(...this.project(x - 0.06, y + side, 0.15))
      g.lineTo(...this.project(x + 1.06, y + side, 0.15))
      for (let i = 0; i <= 6; i++) {
        const at = x - 0.06 + (1.12 * i) / 6
        g.moveTo(...this.project(at, y + side, 0.05))
        g.lineTo(...this.project(at, y + side, 0.15))
      }
      g.stroke()
    }
    g.restore()
  }

  /** Paints into a small canvas of its own; coordinates stay those of the screen. */
  private sprite(x: number, y: number, w: number, d: number, tall: number, ratio: number, paint: (g: CanvasRenderingContext2D) => void): Sprite {
    const pad = 3
    const [left] = this.project(x, y + d)
    const [right] = this.project(x + w, y)
    const [, top] = this.project(x, y, tall)
    const [, bottom] = this.project(x + w, y + d)
    const box = { x: Math.floor(left) - pad, y: Math.floor(top) - pad, w: Math.ceil(right - left) + pad * 2 + 1, h: Math.ceil(bottom - top) + pad * 2 + 1 }
    const image = document.createElement('canvas')
    image.width = Math.ceil(box.w * ratio)
    image.height = Math.ceil(box.h * ratio)
    const g = image.getContext('2d')!
    g.setTransform(ratio, 0, 0, ratio, -box.x * ratio, -box.y * ratio)
    paint(g)
    return { depth: x + w / 2 + y + d / 2, image, ...box }
  }

  private walls(g: CanvasRenderingContext2D, x: number, y: number, w: number, d: number, h: number, colour: string, seed: number) {
    const [x1, y1] = [x + w, y + d]
    this.poly(g, [this.project(x, y1), this.project(x1, y1), this.project(x1, y1, h), this.project(x, y1, h)], shade(colour, -0.07))
    this.poly(g, [this.project(x1, y1), this.project(x1, y), this.project(x1, y, h), this.project(x1, y1, h)], shade(colour, -0.24))
    const floors = Math.max(1, Math.round(h / 0.24))
    const across = (size: number) => Math.max(2, Math.round(size / 0.13))
    const step = h / floors
    const pane = (i: number) => {
      const lit = this.pal.lit && (Math.imul(seed * 31 + i, 2654435761) >>> 24) % 100 < 46
      return lit ? this.pal.lit! : this.pal.window
    }
    for (let f = 0; f < floors; f++) {
      const [z0, z1] = [f * step + step * 0.3, f * step + step * 0.74]
      for (let i = 0, n = across(w); i < n; i++) {
        const [a, b] = [x + (w * (i + 0.28)) / n, x + (w * (i + 0.72)) / n]
        this.poly(g, [this.project(a, y1, z0), this.project(b, y1, z0), this.project(b, y1, z1), this.project(a, y1, z1)], pane(f * 17 + i))
      }
      for (let i = 0, n = across(d); i < n; i++) {
        const [a, b] = [y + (d * (i + 0.28)) / n, y + (d * (i + 0.72)) / n]
        this.poly(g, [this.project(x1, a, z0), this.project(x1, b, z0), this.project(x1, b, z1), this.project(x1, a, z1)], pane(f * 17 + i + 9))
      }
    }
  }

  private houseSprite(o: House, ratio: number): Sprite {
    const { pal } = this
    const roof = pal.roofs[o.tone]!
    const wall = pal.walls[o.tone]!
    const [x1, y1] = [o.x + o.w, o.y + o.d]
    const peak = o.gable ? 0.2 : 0.05
    const sprite = this.sprite(o.x, o.y, o.w, o.d, o.h + peak, ratio, (g) => {
      this.walls(g, o.x, o.y, o.w, o.d, o.h, wall, o.id)
      if (o.gable) {
        const mid = o.y + o.d / 2
        const top = o.h + peak
        this.poly(g, [this.project(x1, o.y, o.h), this.project(x1, y1, o.h), this.project(x1, mid, top)], shade(wall, -0.2))
        this.poly(g, [this.project(o.x, o.y, o.h), this.project(x1, o.y, o.h), this.project(x1, mid, top), this.project(o.x, mid, top)], shade(roof, -0.2))
        this.poly(g, [this.project(o.x, y1, o.h), this.project(x1, y1, o.h), this.project(x1, mid, top), this.project(o.x, mid, top)], roof)
      } else {
        this.tile(g, o.x, o.y, x1, y1, shade(wall, 0.22), o.h)
        this.tile(g, o.x + 0.04, o.y + 0.04, x1 - 0.04, y1 - 0.04, shade(roof, 0.12), o.h - 0.01)
        if (o.w > 0.4 && o.d > 0.4) this.block(g, o.x + 0.1, o.y + 0.1, 0.14, 0.14, o.h, o.h + 0.06, wall)
      }
    })
    return { ...sprite, house: o }
  }

  private block(g: CanvasRenderingContext2D, x: number, y: number, w: number, d: number, z0: number, z1: number, colour: string) {
    const [x1, y1] = [x + w, y + d]
    this.poly(g, [this.project(x, y1, z0), this.project(x1, y1, z0), this.project(x1, y1, z1), this.project(x, y1, z1)], shade(colour, -0.07))
    this.poly(g, [this.project(x1, y1, z0), this.project(x1, y, z0), this.project(x1, y, z1), this.project(x1, y1, z1)], shade(colour, -0.24))
    this.tile(g, x, y, x1, y1, shade(colour, 0.12), z1)
  }

  private shopSprite(o: Shop, ratio: number): Sprite {
    const colour = awnings[o.id - 1]!
    const [x1, y1] = [o.x + o.w, o.y + o.d]
    return this.sprite(o.x, o.y, o.w + 0.1, o.d + 0.1, o.h + 0.55, ratio, (g) => {
      const wall = this.pal.lit ? '#4a5a70' : '#fbf8f1'
      this.block(g, o.x, o.y, o.w, o.d, 0, o.h, wall)
      const glass = this.pal.lit ?? '#9cc3cf'
      this.poly(g, [this.project(o.x + 0.06, y1, 0.03), this.project(x1 - 0.06, y1, 0.03), this.project(x1 - 0.06, y1, 0.22), this.project(o.x + 0.06, y1, 0.22)], glass)
      this.poly(g, [this.project(x1, y1 - 0.06, 0.03), this.project(x1, o.y + 0.06, 0.03), this.project(x1, o.y + 0.06, 0.22), this.project(x1, y1 - 0.06, 0.22)], shade(glass.startsWith('#') ? glass : '#9cc3cf', -0.12))
      const stripes = 8
      for (let i = 0; i < stripes; i++) {
        const tone = i % 2 ? '#ffffff' : colour
        const [a, b] = [o.x + (o.w * i) / stripes, o.x + (o.w * (i + 1)) / stripes]
        this.poly(g, [this.project(a, y1, 0.36), this.project(b, y1, 0.36), this.project(b, y1 + 0.1, 0.25), this.project(a, y1 + 0.1, 0.25)], tone)
        const [c, d] = [o.y + (o.d * i) / stripes, o.y + (o.d * (i + 1)) / stripes]
        this.poly(g, [this.project(x1, c, 0.36), this.project(x1, d, 0.36), this.project(x1 + 0.1, d, 0.25), this.project(x1 + 0.1, c, 0.25)], shade(tone, -0.14))
      }
      this.tile(g, o.x + 0.05, o.y + 0.05, x1 - 0.05, y1 - 0.05, colour, o.h)
      const [sx, sy] = this.project(o.x + o.w / 2, o.y + o.d / 2, o.h + 0.2)
      this.goods(g, o.id, sx, sy, this.half * 0.2)
    })
  }

  /** What the shop sells, standing on its roof. */
  private goods(g: CanvasRenderingContext2D, shop: number, x: number, y: number, r: number) {
    g.save()
    g.translate(x, y)
    g.scale(r, r)
    if (shop === 1) {
      g.fillStyle = '#e6a95c'
      g.beginPath(); g.ellipse(0, 0, 1.25, 0.72, -0.25, 0, 7); g.fill()
      g.strokeStyle = '#a8662a'; g.lineWidth = 0.16
      for (const i of [-0.6, 0, 0.6]) { g.beginPath(); g.moveTo(i - 0.15, 0.32 - i * 0.2); g.lineTo(i + 0.2, -0.42 - i * 0.2); g.stroke() }
    } else if (shop === 2) {
      g.fillStyle = '#d8432a'
      g.beginPath(); g.arc(-0.32, 0.1, 0.72, 0, 7); g.arc(0.32, 0.1, 0.72, 0, 7); g.fill()
      g.strokeStyle = '#5a3a22'; g.lineWidth = 0.16; g.beginPath(); g.moveTo(0, -0.45); g.lineTo(0.12, -1); g.stroke()
      g.fillStyle = '#4f9a4a'; g.beginPath(); g.ellipse(0.5, -0.85, 0.42, 0.2, -0.4, 0, 7); g.fill()
    } else {
      this.poly(g, [[-1.2, 0.2], [0.9, -0.75], [1.2, 0.05], [1.2, 0.65], [-1.2, 0.85]], '#f2c33c')
      this.poly(g, [[-1.2, 0.2], [0.9, -0.75], [1.2, 0.05]], '#ffe08a')
      g.fillStyle = '#cf9a1c'
      for (const [cx, cy, s] of [[-0.5, 0.55, 0.16], [0.3, 0.4, 0.2], [0.85, 0.35, 0.12]] as const) { g.beginPath(); g.arc(cx, cy, s, 0, 7); g.fill() }
    }
    g.restore()
  }

  private treeSprite(x: number, y: number, i: number, ratio: number): Sprite {
    const size = 0.1 + (i % 4) * 0.018
    return this.sprite(x - size, y - size, size * 2, size * 2, 0.85, ratio, (g) => {
      const r = this.half * size
      const [bx, by] = this.project(x, y)
      g.fillStyle = this.pal.shadow
      g.beginPath(); g.ellipse(bx, by, r, r / 2, 0, 0, 7); g.fill()
      g.fillStyle = this.pal.rail
      g.fillRect(bx - r * 0.12, by - r * 1.3, r * 0.24, r * 1.3)
      const [dark, light] = this.pal.tree
      g.fillStyle = dark
      g.beginPath(); g.ellipse(bx, by - r * 1.9, r * 0.95, r * 1.25, 0, 0, 7); g.fill()
      g.fillStyle = light
      g.beginPath(); g.ellipse(bx - r * 0.2, by - r * 2.15, r * 0.6, r * 0.8, 0, 0, 7); g.fill()
    })
  }

  // --- the moving part, every frame

  private draw(now: number) {
    if (!this.canvas.clientWidth) return
    if (this.dirty) this.rebuild()
    const { ctx } = this
    const ratio = this.canvas.width / this.canvas.clientWidth
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    ctx.drawImage(this.ground, 0, 0)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)

    this.drawBoat(now)
    const mine = new Set(this.focus.orders)
    const riders = [...this.riders.values()]
    const own = (r: Rider) => (r.info.orders ?? []).filter((o) => mine.has(o.order))
    for (const r of riders) r.move(this.calm.matches ? Infinity : now)
    const drawRoutes = () => {
      for (const r of riders) {
        const until = Math.max(0, ...own(r).map((o) => o.until))
        if (until) this.drawRoute(r, until, now)
      }
    }
    drawRoutes()

    const things: { depth: number; draw: () => void }[] = riders.map((r) => ({ depth: r.x + r.y, draw: () => this.drawRider(r) }))
    for (const id of this.snapshot.closed) {
      const e = this.city.edges.find((edge) => edge.id === id)
      if (!e) continue
      const [p, q] = [this.nodes.get(e.a)!, this.nodes.get(e.b)!]
      things.push({ depth: (p.x + q.x + p.y + q.y) / 2, draw: () => this.drawBarrier((p.x + q.x) / 2, (p.y + q.y) / 2) })
    }
    const shopNodes = new Set(this.city.shops.map((s) => s.node))
    for (const w of this.snapshot.waiting) {
      if (shopNodes.has(w.node)) continue
      const n = this.nodes.get(w.node)!
      things.push({ depth: n.x + n.y + 0.01, draw: () => this.drawParcel(n.x, n.y, now) })
    }
    things.sort((a, b) => a.depth - b.depth)
    let next = 0
    for (const s of this.sprites) {
      while (next < things.length && things[next]!.depth <= s.depth) things[next++]!.draw()
      ctx.drawImage(s.image, s.x, s.y, s.image.width / ratio, s.image.height / ratio)
    }
    while (next < things.length) things[next++]!.draw()

    // A faint copy above the roofs: the way must be seen behind houses too.
    ctx.globalAlpha = 0.45
    drawRoutes()
    ctx.globalAlpha = 1

    for (const shop of this.city.shops) {
      const queue = this.snapshot.waiting.filter((w) => w.node === shop.node).length
      if (queue) this.label(shop.x + shop.w / 2, shop.y + shop.d / 2, shop.h + 0.95, `чекають ${queue}`, this.pal.ink, this.pal.paper)
    }
    const home = this.focus.house ? this.houses.get(this.focus.house) : undefined
    if (home) this.drawPin(home, now)
    for (const r of riders) {
      if (r.info.state === 'lost') this.label(r.x, r.y, 1.25, `${r.info.name}: немає зв’язку`, '#ffffff', '#5b6668')
      else if (own(r).length) this.label(r.x, r.y, 1.25, r.info.name, '#ffffff', this.pal.lit ? '#b8482b' : this.pal.accent)
    }
  }

  private drawBoat(now: number) {
    const { ctx, city } = this
    if (this.calm.matches) return
    // Sails along the lower reach, between two bridges.
    const t = (Math.sin(now / 9000) + 1) / 2
    const [x, y] = this.project(7.5, 5.45 + t * 2.1)
    const s = this.half * 0.16
    if (!city.water.some(([wx, wy]) => wx === 7 && wy === 6)) return
    this.poly(ctx, [[x - s * 1.4, y - s * 0.2], [x + s * 1.2, y - s * 1.1], [x + s * 1.1, y - s * 0.4], [x - s * 0.9, y + s * 0.5]], this.pal.rail)
    this.poly(ctx, [[x, y - s * 0.7], [x, y - s * 3.2], [x + s * 1.2, y - s * 1.2]], this.pal.lit ? '#c9d3dc' : '#ffffff')
  }

  private drawRoute(r: Rider, until: number, now: number) {
    const { ctx } = this
    const points = (r.info.route ?? []).slice(0, until).map((id) => this.nodes.get(id)!)
    if (!points.length) return
    ctx.save()
    ctx.lineJoin = ctx.lineCap = 'round'
    ctx.strokeStyle = this.pal.accent
    ctx.lineWidth = Math.max(2.5, this.half * 0.075)
    ctx.setLineDash([this.half * 0.16, this.half * 0.16])
    ctx.lineDashOffset = this.calm.matches ? 0 : -now / 45
    ctx.beginPath()
    ctx.moveTo(...this.project(r.x, r.y))
    for (const p of points) ctx.lineTo(...this.project(p.x, p.y))
    ctx.stroke()
    ctx.restore()
  }

  private drawRider(r: Rider) {
    const { ctx, pal } = this
    const s = this.half * 0.135
    const [x, y] = this.project(r.x, r.y)
    const { state } = r.info
    const right = r.dx - r.dy >= 0 ? 1 : -1 // where the street leads on the screen
    const down = r.dx + r.dy >= 0 ? 1 : -1
    const shirt = state === 'lost' ? pal.lost : state === 'free' ? pal.free : pal.busy
    const dark = pal.lit ? '#0a121c' : '#22383a'
    ctx.save()
    ctx.translate(x, y)
    ctx.fillStyle = pal.shadow
    ctx.beginPath(); ctx.ellipse(0, 0, s * 2.3, s * 0.95, 0, 0, 7); ctx.fill()
    // The bicycle leans along the street: this makes it a part of the picture.
    ctx.transform(right, down * 0.5, 0, 1, 0, 0)
    ctx.lineWidth = s * 0.3
    ctx.strokeStyle = dark
    for (const wheel of [-1.25, 1.25]) { ctx.beginPath(); ctx.arc(wheel * s, -s * 0.85, s * 0.78, 0, 7); ctx.stroke() }
    ctx.strokeStyle = shirt
    ctx.beginPath(); ctx.moveTo(-1.25 * s, -0.85 * s); ctx.lineTo(-0.3 * s, -1.9 * s); ctx.lineTo(0.9 * s, -1.9 * s); ctx.lineTo(1.25 * s, -0.85 * s)
    ctx.moveTo(-0.3 * s, -1.9 * s); ctx.lineTo(0.1 * s, -0.75 * s); ctx.lineTo(0.9 * s, -1.9 * s); ctx.stroke()
    const turn = r.ridden * 14
    ctx.strokeStyle = dark
    ctx.lineWidth = s * 0.42
    ctx.lineCap = 'round'
    for (const leg of [0, Math.PI]) {
      const [fx, fy] = [0.1 * s + Math.cos(turn + leg) * s * 0.42, -0.75 * s + Math.sin(turn + leg) * s * 0.42]
      ctx.beginPath(); ctx.moveTo(-0.35 * s, -2.5 * s); ctx.lineTo(0.45 * s, -1.65 * s + (fy + 0.75 * s) * 0.4); ctx.lineTo(fx, fy); ctx.stroke()
    }
    ctx.strokeStyle = shirt
    ctx.lineWidth = s * 0.85
    ctx.beginPath(); ctx.moveTo(-0.3 * s, -2.6 * s); ctx.lineTo(0.15 * s, -3.8 * s); ctx.stroke()
    ctx.lineWidth = s * 0.34
    ctx.beginPath(); ctx.moveTo(0.2 * s, -3.6 * s); ctx.lineTo(1.05 * s, -2.35 * s); ctx.stroke()
    const parcels = (r.info.orders ?? []).filter((o) => o.picked).length
    for (let i = 0; i < parcels; i++) this.box(ctx, -0.95 * s, (-3.35 - i * 1.3) * s, s * (1.5 - i * 0.2))
    ctx.fillStyle = '#e9b48f'
    ctx.beginPath(); ctx.arc(0.4 * s, -4.75 * s, s * 0.62, 0, 7); ctx.fill()
    ctx.fillStyle = pal.lit ? '#eef4f6' : dark
    ctx.beginPath(); ctx.arc(0.36 * s, -4.88 * s, s * 0.68, Math.PI, 0); ctx.fill()
    ctx.restore()
  }

  private box(ctx: CanvasRenderingContext2D, x: number, y: number, size: number) {
    ctx.fillStyle = '#e0a458'
    ctx.fillRect(x - size / 2, y - size / 2, size, size)
    ctx.fillStyle = '#b97b32'
    ctx.fillRect(x - size * 0.1, y - size / 2, size * 0.2, size)
  }

  private drawParcel(px: number, py: number, now: number) {
    const [x, y] = this.project(px, py)
    const s = this.half * 0.24
    const jump = this.calm.matches ? 0 : Math.abs(Math.sin(now / 280)) * s * 0.7
    this.ctx.fillStyle = this.pal.shadow
    this.ctx.beginPath(); this.ctx.ellipse(x, y, s * 0.8, s * 0.35, 0, 0, 7); this.ctx.fill()
    this.box(this.ctx, x, y - s * 0.6 - jump, s)
  }

  private drawBarrier(x: number, y: number) {
    const { ctx } = this
    const w = this.half * 0.42
    const [cx, cy] = this.project(x, y, 0.16)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.transform(1, -0.5, 0, 1, 0, 0)
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = i % 2 ? '#ffffff' : '#d8432a'
      ctx.fillRect(-w / 2 + (w * i) / 6, -w * 0.13, w / 6 + 0.5, w * 0.26)
    }
    ctx.fillStyle = this.pal.rail
    for (const side of [-0.42, 0.36]) ctx.fillRect(side * w, w * 0.13, w * 0.07, w * 0.28)
    ctx.restore()
  }

  private drawPin(o: House, now: number) {
    const { ctx } = this
    const jump = this.calm.matches ? 0 : Math.abs(Math.sin(now / 420)) * this.half * 0.12
    const [x, base] = this.project(o.x + o.w / 2, o.y + o.d / 2, o.h + (o.gable ? 0.2 : 0.05))
    const r = Math.max(8, this.half * 0.21)
    const y = base - r * 2 - jump
    ctx.fillStyle = this.pal.accent
    ctx.beginPath()
    ctx.arc(x, y, r, Math.PI * 0.85, Math.PI * 0.15)
    ctx.lineTo(x, y + r * 1.9)
    ctx.closePath()
    ctx.fill()
    this.poly(ctx, [[x - r * 0.5, y + r * 0.42], [x - r * 0.5, y - r * 0.08], [x, y - r * 0.52], [x + r * 0.5, y - r * 0.08], [x + r * 0.5, y + r * 0.42]], '#ffffff')
  }

  private label(x: number, y: number, z: number, text: string, ink: string, paper: string) {
    const { ctx } = this
    const size = Math.max(11, Math.min(14, this.half * 0.3))
    ctx.font = `600 ${size}px "Golos Text Variable", system-ui, sans-serif`
    const [cx, cy] = this.project(x, y, z)
    const w = ctx.measureText(text).width + size
    ctx.fillStyle = paper
    ctx.beginPath()
    ctx.roundRect(cx - w / 2, cy - size * 0.8, w, size * 1.6, size * 0.4)
    ctx.moveTo(cx - 4, cy + size * 0.75)
    ctx.lineTo(cx, cy + size * 1.2)
    ctx.lineTo(cx + 4, cy + size * 0.75)
    ctx.fill()
    ctx.fillStyle = ink
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, cx, cy + 0.5)
  }

  // --- mouse and touch

  private houseAt(x: number, y: number): House | null {
    for (let i = this.sprites.length - 1; i >= 0; i--) {
      const s = this.sprites[i]!
      if (!s.house || x < s.x || y < s.y || x > s.x + s.w || y > s.y + s.h) continue
      const { x: hx, y: hy, w, d, h } = s.house
      const outline = [this.project(hx, hy, h), this.project(hx + w, hy, h), this.project(hx + w, hy), this.project(hx + w, hy + d), this.project(hx, hy + d), this.project(hx, hy + d, h)]
      if (inside(outline, x, y)) return s.house
    }
    return null
  }

  private listen() {
    const { canvas } = this
    const on = { signal: this.stop.signal }
    let from: { x: number; y: number; moved: boolean } | null = null
    canvas.addEventListener('pointerdown', (e) => {
      from = { x: e.clientX, y: e.clientY, moved: false }
    }, on)
    addEventListener('pointermove', (e) => {
      if (from) {
        const [dx, dy] = [e.clientX - from.x, e.clientY - from.y]
        if (!from.moved && Math.hypot(dx, dy) < 6) return
        from = { x: e.clientX, y: e.clientY, moved: true }
        this.panX += dx
        this.panY += dy
        this.dirty = true
      } else if (e.target === canvas && this.onHover) {
        this.onHover(this.houseAt(e.offsetX, e.offsetY), e.offsetX, e.offsetY)
      }
    }, on)
    addEventListener('pointerup', (e) => {
      const click = from && !from.moved && e.target === canvas
      from = null
      const house = click ? this.houseAt(e.offsetX, e.offsetY) : null
      if (house) this.onHouse?.(house)
    }, on)
    addEventListener('pointercancel', () => (from = null), on)
    canvas.addEventListener('pointerleave', () => this.onHover?.(null, 0, 0), on)
  }
}

function inside(polygon: [number, number][], x: number, y: number): boolean {
  let odd = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!
    const [xj, yj] = polygon[j]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd
  }
  return odd
}
