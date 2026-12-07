import { READING_SLOTS, type Reading, type ReadingSlot } from '../api/types.ts'
import { daysBetween } from './dates.ts'

export interface Margins {
  top: number
  right: number
  bottom: number
  left: number
}

export interface ChartPoint {
  reading: Reading
  x: number
  y: number
}

/** Round step sizes (1, 2, 5 × 10ⁿ) so axis labels read naturally. */
function niceStep(span: number, targetTicks: number): number {
  const raw = span / targetTicks
  const power = 10 ** Math.floor(Math.log10(raw))
  const fraction = raw / power
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return nice * power
}

/**
 * Y axis for the values on screen: a rounded range that contains every value
 * with a little room, plus its tick marks. It follows the data only; no
 * target range or threshold is drawn.
 */
export function valueScale(values: number[]): { min: number; max: number; ticks: number[] } {
  const lowest = Math.min(...values)
  const highest = Math.max(...values)
  const step = niceStep(Math.max(highest - lowest, 20), 6)

  const min = Math.max(0, Math.floor((lowest - step / 2) / step) * step)
  const max = Math.ceil((highest + step / 2) / step) * step

  const ticks: number[] = []
  for (let tick = min; tick <= max; tick += step) ticks.push(tick)

  return { min, max, ticks }
}

/** How many days to skip between x-axis labels so they never crowd. */
export function dayLabelStep(bandWidth: number): number {
  const minSpacing = 30
  return [1, 2, 3, 5, 7, 10].find((step) => bandWidth * step >= minSpacing) ?? 10
}

/**
 * Places readings on a calendar axis: one band per day from `from` to `to`.
 * Within its day a reading sits in its time-of-day position (morning on the
 * left, after dinner on the right), so same-day readings do not overlap and
 * the left-to-right order is chronological. Days without readings stay empty.
 */
export function layoutPoints(params: {
  readings: Reading[]
  from: string
  to: string
  width: number
  height: number
  margins: Margins
  yMin: number
  yMax: number
}): { points: ChartPoint[]; dayCount: number; bandWidth: number } {
  const { readings, from, to, width, height, margins, yMin, yMax } = params

  const dayCount = daysBetween(from, to) + 1
  const plotWidth = width - margins.left - margins.right
  const plotHeight = height - margins.top - margins.bottom
  const bandWidth = plotWidth / dayCount

  const points = sortChronologically(readings).map((reading) => {
    const day = daysBetween(from, reading.date)
    const slotIndex = READING_SLOTS.indexOf(reading.slot)
    // Keep a 10% gutter on each side of the band between neighbouring days.
    const x = margins.left + (day + 0.1 + ((slotIndex + 0.5) / READING_SLOTS.length) * 0.8) * bandWidth
    const y = margins.top + plotHeight - ((reading.value - yMin) / (yMax - yMin)) * plotHeight

    return { reading, x, y }
  })

  return { points, dayCount, bandWidth }
}

export function sortChronologically(readings: Reading[]): Reading[] {
  return [...readings].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      READING_SLOTS.indexOf(a.slot) - READING_SLOTS.indexOf(b.slot),
  )
}

export function slotIndex(slot: ReadingSlot): number {
  return READING_SLOTS.indexOf(slot)
}
