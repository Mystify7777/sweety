import { describe, expect, it } from 'vitest'
import type { Reading, ReadingSlot } from '../api/types.ts'
import { dayLabelStep, layoutPoints, sortChronologically, valueScale } from './chart.ts'
import { daysBetween } from './dates.ts'

const reading = (id: string, date: string, slot: ReadingSlot, value: number): Reading => ({
  id,
  date,
  slot,
  value,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})

const margins = { top: 10, right: 10, bottom: 10, left: 10 }

describe('daysBetween', () => {
  it('counts calendar days across month, year, and leap-day boundaries', () => {
    expect(daysBetween('2026-12-01', '2026-12-07')).toBe(6)
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1)
    expect(daysBetween('2024-02-28', '2024-03-01')).toBe(2)
    expect(daysBetween('2026-03-01', '2026-03-31')).toBe(30)
  })
})

describe('valueScale', () => {
  it('contains every value and uses round tick steps', () => {
    const { min, max, ticks } = valueScale([92, 150, 229])

    expect(min).toBeLessThanOrEqual(92)
    expect(max).toBeGreaterThanOrEqual(229)
    expect(ticks[0]).toBe(min)
    expect(ticks.at(-1)).toBe(max)
    expect(ticks.every((tick) => tick % 10 === 0)).toBe(true)
  })

  it('handles a single value and never goes below zero', () => {
    const { min, max, ticks } = valueScale([101])

    expect(min).toBeLessThanOrEqual(101)
    expect(max).toBeGreaterThanOrEqual(101)
    expect(max).toBeGreaterThan(min)
    expect(ticks.length).toBeGreaterThanOrEqual(2)
    expect(valueScale([40, 45]).min).toBeGreaterThanOrEqual(0)
  })

  it('covers the extremes of the allowed range', () => {
    const { min, max } = valueScale([40, 600])

    expect(min).toBeLessThanOrEqual(40)
    expect(max).toBeGreaterThanOrEqual(600)
  })
})

describe('dayLabelStep', () => {
  it('labels every day when there is room and skips days when crowded', () => {
    expect(dayLabelStep(60)).toBe(1)
    expect(dayLabelStep(10)).toBeGreaterThan(1)
    expect(10 * dayLabelStep(10)).toBeGreaterThanOrEqual(30)
  })
})

describe('layoutPoints', () => {
  const base = { from: '2026-02-01', to: '2026-02-28', width: 600, height: 300, margins, yMin: 0, yMax: 300 }

  it('orders points chronologically: by date, then time of day', () => {
    const readings = [
      reading('c', '2026-02-10', 'MORNING', 100),
      reading('b', '2026-02-03', 'AFTER_DINNER', 140),
      reading('a', '2026-02-03', 'MORNING', 90),
    ]

    const { points } = layoutPoints({ ...base, readings })

    expect(points.map((p) => p.reading.id)).toEqual(['a', 'b', 'c'])
    const xs = points.map((p) => p.x)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
    expect(new Set(xs).size).toBe(3)
  })

  it('keeps each reading inside its own day band, leaving gap days empty', () => {
    const readings = [
      reading('1', '2026-02-01', 'MORNING', 100),
      reading('2', '2026-02-01', 'AFTER_DINNER', 110),
      reading('3', '2026-02-05', 'AFTER_LUNCH', 120),
      reading('4', '2026-02-28', 'AFTER_BREAKFAST', 130),
    ]

    const { points, bandWidth, dayCount } = layoutPoints({ ...base, readings })
    const bandOf = (x: number) => Math.floor((x - margins.left) / bandWidth)

    expect(dayCount).toBe(28)
    expect(points.map((p) => bandOf(p.x))).toEqual([0, 0, 4, 27])
    // Nothing is drawn for days 2–4 or 6–27.
    expect(new Set(points.map((p) => bandOf(p.x))).size).toBe(3)
  })

  it('places time of day left to right within a day', () => {
    const readings = (['MORNING', 'AFTER_BREAKFAST', 'AFTER_LUNCH', 'AFTER_DINNER'] as const).map(
      (slot, i) => reading(String(i), '2026-02-02', slot, 100),
    )

    const xs = layoutPoints({ ...base, readings }).points.map((p) => p.x)

    expect(xs).toEqual([...xs].sort((a, b) => a - b))
    expect(new Set(xs).size).toBe(4)
  })

  it('maps higher glucose to a higher position (smaller y) within the plot', () => {
    const { points } = layoutPoints({
      ...base,
      readings: [reading('lo', '2026-02-01', 'MORNING', 50), reading('hi', '2026-02-02', 'MORNING', 250)],
    })

    expect(points[1].y).toBeLessThan(points[0].y)
    expect(points[0].y).toBeLessThanOrEqual(base.height - margins.bottom)
    expect(points[1].y).toBeGreaterThanOrEqual(margins.top)
  })

  it('handles a period that spans a year boundary', () => {
    const { points, dayCount } = layoutPoints({
      ...base,
      from: '2026-12-25',
      to: '2027-01-05',
      readings: [reading('a', '2026-12-31', 'MORNING', 100), reading('b', '2027-01-01', 'MORNING', 100)],
    })

    expect(dayCount).toBe(12)
    expect(points[1].x).toBeGreaterThan(points[0].x)
  })
})

describe('sortChronologically', () => {
  it('does not mutate its input', () => {
    const input = [reading('b', '2026-02-02', 'MORNING', 1), reading('a', '2026-02-01', 'MORNING', 1)]
    const before = input.map((r) => r.id)

    sortChronologically(input)

    expect(input.map((r) => r.id)).toEqual(before)
  })
})
