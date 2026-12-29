/** Time and chance come from outside, so a test can replay any day of the city. */
export interface World {
  now(): number // milliseconds
  random(): number // 0 to 1
}

export const real: World = { now: () => Date.now(), random: () => Math.random() }

export const pick = <T>(w: World, list: readonly T[]): T | undefined => list[Math.floor(w.random() * list.length)]

export function sample<T>(w: World, list: readonly T[], n: number): T[] {
  const left = [...list]
  return Array.from({ length: Math.min(n, left.length) }, () => left.splice(Math.floor(w.random() * left.length), 1)[0]!)
}

export function uuid(w: World): string {
  const bytes = Array.from({ length: 16 }, () => Math.floor(w.random() * 256))
  bytes[6] = (bytes[6]! & 15) | 64
  bytes[8] = (bytes[8]! & 63) | 128
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

/** An error that is safe to show, as in services/internal/web. */
export class Fail extends Error {
  constructor(public status: number, public code: string, public details?: unknown) {
    super(code)
  }
}
