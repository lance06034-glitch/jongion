import type { Gray } from './segment.ts'

export function toGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number, px: number): Gray {
  const data = new Uint8Array(w * h)
  for (let i = 0, j = 0; j < data.length; i += 4, j++) {
    const a = rgba[i + 3]
    const y = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8
    data[j] = a === 255 ? y : 255 - (((255 - y) * a) / 255 | 0)
  }
  return { w, h, px, data }
}
