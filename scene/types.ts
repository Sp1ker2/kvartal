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
export interface Courier {
  id: number
  name: string
  x: number
  y: number
  state: CourierState
  order?: string
  route?: number[]
  eta?: number | null
}

/** What the dispatcher sends once a second. */
export interface Snapshot {
  couriers: Courier[]
  closed: number[]
  waiting: { order: string; node: number; handovers: number }[]
}
