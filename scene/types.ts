export interface City {
  width: number
  height: number
  nodes: { id: number; x: number; y: number }[]
  edges: { id: number; a: number; b: number; wide: boolean; bridge?: string }[]
  water: [number, number][]
  parks: [number, number][]
  shops: Shop[]
  houses: House[]
  trees: { x: number; y: number }[]
}

interface Box {
  id: number
  node: number
  x: number
  y: number
  w: number
  d: number
  h: number
}
export type Shop = Box
export interface House extends Box {
  address: string
  tone: number
  gable: boolean
}

export type CourierState = 'free' | 'to_parcel' | 'to_customer' | 'lost'
/** One of the orders of a courier, in the sequence of doors. */
export interface Carried {
  order: string // a short tag
  picked: boolean
  eta: number | null // seconds; null: the house is cut off
  before: number // doors of other customers before this one
  until: number // the first points of the route that lead to this door
}
export interface Courier {
  id: number
  name: string
  x: number
  y: number
  state: CourierState
  route?: number[] // through all stops
  orders?: Carried[]
}

/** What the dispatcher sends once a second. */
export interface Snapshot {
  couriers: Courier[]
  closed: number[]
  waiting: { order: string; node: number; handovers: number }[]
}
