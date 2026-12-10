// One icon per layer, defined once. The interface draws it as inline SVG, the globe rasterises
// the same outline to a canvas (point sprite, selected marker) or builds its marker geometry
// from the same points. Nothing here loads an image: no files, no requests.
import type { LayerId } from './types'

/** Icons live in a 24 x 24 box, y down, filled with the even-odd rule (so a ring is two circles). */
export const ICON_BOX = 24

export type IconPart =
  | { poly: ReadonlyArray<readonly [number, number]> }
  | { circle: readonly [cx: number, cy: number, r: number] }

export const ICONS: Record<LayerId, ReadonlyArray<IconPart>> = {
  // A small body (diamond) between two solar panels.
  satellites: [
    { poly: [[12, 7], [17, 12], [12, 17], [7, 12]] },
    { poly: [[1.2, 7.5], [5.4, 7.5], [5.4, 16.5], [1.2, 16.5]] },
    { poly: [[18.6, 7.5], [22.8, 7.5], [22.8, 16.5], [18.6, 16.5]] },
  ],
  // A dart. The nose is at the top of the box: "up" is the heading.
  aircraft: [{ poly: [[12, 2], [5.8, 20], [12, 16.2], [18.2, 20]] }],
  // A ring around the epicentre.
  quakes: [{ circle: [12, 12, 10.4] }, { circle: [12, 12, 8.6] }, { circle: [12, 12, 2] }],
}

function partPath(part: IconPart): string {
  if ('poly' in part) return `M${part.poly.map(([x, y]) => `${x} ${y}`).join('L')}Z`
  const [cx, cy, r] = part.circle
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`
}

/** The outline as SVG path data. The same string feeds <path d> and Path2D. */
export function iconPath(layer: LayerId): string {
  return ICONS[layer].map(partPath).join('')
}

/** Inline SVG for the interface. Takes its colour from the surrounding text colour. */
export function LayerIcon({ layer, size = 16, className }: { layer: LayerId; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox={`0 0 ${ICON_BOX} ${ICON_BOX}`} aria-hidden className={className}>
      <path d={iconPath(layer)} fill="currentColor" fillRule="evenodd" />
    </svg>
  )
}

/** The outline filled white on a transparent square canvas, for a three.js CanvasTexture. */
export function iconCanvas(layer: LayerId, px = 64): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = px
  const g = canvas.getContext('2d')
  if (g) {
    g.scale(px / ICON_BOX, px / ICON_BOX)
    g.fillStyle = '#fff'
    g.fill(new Path2D(iconPath(layer)), 'evenodd')
  }
  return canvas
}

/**
 * The first polygon of the outline about the centre of the box, in units where the box is
 * 2.4 wide: x to the right, y towards the top (the heading, for the aircraft dart).
 */
export function iconPolygon(layer: LayerId): Array<[number, number]> {
  const part = ICONS[layer].find((p) => 'poly' in p)
  if (!part || !('poly' in part)) return []
  const half = ICON_BOX / 2
  return part.poly.map(([x, y]) => [(x - half) / 10, (half - y) / 10])
}

/** Radii of the outline's circles as shares of the box's half-width, largest first. */
export function iconRadii(layer: LayerId): number[] {
  return ICONS[layer]
    .flatMap((p) => ('circle' in p ? [p.circle[2] / (ICON_BOX / 2)] : []))
    .sort((a, b) => b - a)
}
