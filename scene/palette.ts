export interface Palette {
  road: string
  lane: string
  lot: string
  plate: string
  water: string
  ripple: string
  park: string
  tree: [string, string]
  walls: string[]
  roofs: string[]
  window: string
  lit: string | null
  shadow: string
  bridge: string
  rail: string
  accent: string
  ink: string
  paper: string
  free: string
  busy: string
  lost: string
}

export const day: Palette = {
  road: '#c3cdcf', lane: '#eef2f1', lot: '#e4eae4', plate: '#a3b0b2',
  water: '#7fb9cf', ripple: '#b5dbe6', park: '#a5c78f', tree: ['#5f9a5c', '#79b06c'],
  walls: ['#f4f1ea', '#e7b98f', '#d98a6c', '#b4cad1', '#efd486'],
  roofs: ['#c4543a', '#8d4a3a', '#a63f2c', '#54727c', '#c77b35'],
  window: '#5f7d8a', lit: null, shadow: 'rgba(24,48,52,.16)',
  bridge: '#d9b48a', rail: '#8d6a47', accent: '#d8432a', ink: '#17302f', paper: '#ffffff',
  free: '#4c7d86', busy: '#d8432a', lost: '#7b8587',
}

export const night: Palette = {
  road: '#26364a', lane: '#3d5069', lot: '#1a2737', plate: '#0f1926',
  water: '#14415f', ripple: '#2a6688', park: '#1c4038', tree: ['#1f5145', '#2a6553'],
  walls: ['#3a4c63', '#4a4559', '#523f4c', '#30495c', '#4d4a4a'],
  roofs: ['#6b3a3c', '#46343f', '#5b3036', '#294152', '#5e4634'],
  window: '#223144', lit: '#ffcf70', shadow: 'rgba(0,0,0,.28)',
  bridge: '#7a5f49', rail: '#ad8860', accent: '#ff7d55', ink: '#eef4f6', paper: '#1c2a3b',
  free: '#7fc0cc', busy: '#ff7d55', lost: '#8b99a8',
}

/** Mixes a #rrggbb colour with black (amount < 0) or white (amount > 0). */
export function shade(hex: string, amount: number): string {
  const to = amount < 0 ? 0 : 255
  const part = Math.abs(amount)
  const mix = [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - part) + to * part))
  return `rgb(${mix.join(',')})`
}
