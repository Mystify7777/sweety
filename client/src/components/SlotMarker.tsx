import type { ReadingSlot } from '../api/types.ts'

/**
 * Each time of day has its own color AND shape, so the chart never relies on
 * color alone: circle, square, diamond, triangle.
 */
export default function SlotMarker({ slot, r }: { slot: ReadingSlot; r: number }) {
  const className = `slot-marker slot-${slot}`

  switch (slot) {
    case 'MORNING':
      return <circle className={className} r={r} />
    case 'AFTER_BREAKFAST':
      return <rect className={className} x={-r} y={-r} width={r * 2} height={r * 2} rx={1} />
    case 'AFTER_LUNCH': {
      const d = r * 1.3
      return <polygon className={className} points={`0,${-d} ${d},0 0,${d} ${-d},0`} />
    }
    case 'AFTER_DINNER': {
      const d = r * 1.25
      return <polygon className={className} points={`0,${-d} ${d},${d * 0.8} ${-d},${d * 0.8}`} />
    }
  }
}
