import { along, Rider, wayBetween } from '@scene/motion'
import { plural, uah } from '@scene/format'
import { expect, test } from 'vitest'

test('a turn goes through the corner', () => {
  expect(wayBetween([1.6, 2], [2, 2.5])).toEqual([[1.6, 2], [2, 2], [2, 2.5]])
  expect(wayBetween([3, 4.7], [3.4, 5])).toEqual([[3, 4.7], [3, 5], [3.4, 5]])
  expect(wayBetween([1, 2], [1.8, 2])).toEqual([[1, 2], [1.8, 2]])
})

test('position along the way', () => {
  const way = wayBetween([1.5, 2], [2, 2.5])
  expect(along(way, 0.5)).toMatchObject({ x: 2, y: 2 })
  expect(along(way, 0.75)).toMatchObject({ x: 2, y: 2.25, dx: 0, dy: 1 })
  expect(along(way, 9)).toMatchObject({ x: 2, y: 2.5 })
  expect(along([[4, 4]], 0.5)).toMatchObject({ x: 4, y: 4 })
})

test('a rider glides between reports and jumps after a long pause', () => {
  const info = { id: 1, name: 'Оленка', state: 'free' as const, x: 0, y: 0 }
  const rider = new Rider(info)
  rider.report({ ...info, x: 1 }, 0)
  rider.move(500, 1000)
  expect(rider.x).toBeCloseTo(0.5)
  rider.report({ ...info, x: 9 }, 600)
  rider.move(601, 1000)
  expect(rider.x).toBe(9)
})

test('money and words', () => {
  expect(uah(123450).replace(/\s/g, ' ')).toBe('1 234,50 ₴')
  expect(uah(24000).replace(/\s/g, ' ')).toBe('240 ₴')
  expect([1, 3, 5, 11, 21, 112].map((n) => plural(n, 'а', 'б', 'в')).join('')).toBe('абввав')
})
