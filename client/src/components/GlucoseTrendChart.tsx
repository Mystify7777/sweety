import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { READING_SLOTS, type Reading } from '../api/types.ts'
import { dayLabelStep, layoutPoints, valueScale, type ChartPoint } from '../lib/chart.ts'
import { formatWeekdayDate } from '../lib/dates.ts'
import { SLOT_LABELS } from '../lib/readings.ts'
import SlotMarker from './SlotMarker.tsx'

const MARGINS = { top: 26, right: 12, bottom: 30, left: 46 }
const TOOLTIP = { width: 176, height: 66 }
// How close (in px) a pointer must be to a reading to pick it. Generous so a
// fingertip can select small markers.
const HIT_RADIUS = 22

interface GlucoseTrendChartProps {
  readings: Reading[]
  /** First day of the period (`YYYY-MM-DD`). */
  from: string
  /** Last day of the period (`YYYY-MM-DD`). */
  to: string
}

function describe(reading: Reading): string {
  return `${formatWeekdayDate(reading.date)}, ${SLOT_LABELS[reading.slot]}, ${reading.value} mg/dL`
}

/**
 * Scatter chart of individual readings on a calendar axis. Nothing is
 * averaged or connected: one marker is one reading, and days without a marker
 * have no readings.
 */
export default function GlucoseTrendChart({ readings, from, to }: GlucoseTrendChartProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [hovered, setHovered] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(null)

  // Track the container's width so the chart is laid out in real pixels: text
  // stays readable on phones and nothing can overflow the page.
  useEffect(() => {
    const element = containerRef.current
    if (!element) return

    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)))
    observer.observe(element)
    setWidth(Math.floor(element.getBoundingClientRect().width))

    return () => observer.disconnect()
  }, [])

  const compact = width < 480
  const height = compact ? 280 : 340
  const markerRadius = compact ? 3.5 : 4.5

  const scale = useMemo(() => valueScale(readings.map((r) => r.value)), [readings])

  const layout = useMemo(
    () =>
      width > 0
        ? layoutPoints({
            readings,
            from,
            to,
            width,
            height,
            margins: MARGINS,
            yMin: scale.min,
            yMax: scale.max,
          })
        : null,
    [readings, from, to, width, height, scale],
  )

  const points = layout?.points ?? []
  const activeIndex = hovered ?? selected
  const active: ChartPoint | undefined = activeIndex === null ? undefined : points[activeIndex]

  function nearestIndex(
    svg: SVGSVGElement,
    pointer: { clientX: number; clientY: number },
  ): number | null {
    const box = svg.getBoundingClientRect()
    const x = pointer.clientX - box.left
    const y = pointer.clientY - box.top

    let best: number | null = null
    let bestDistance = HIT_RADIUS

    points.forEach((point, index) => {
      const distance = Math.hypot(point.x - x, point.y - y)
      if (distance <= bestDistance) {
        best = index
        bestDistance = distance
      }
    })

    return best
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (points.length === 0) return

    const last = points.length - 1
    const current = selected ?? -1
    let next: number | null | undefined

    if (event.key === 'ArrowRight') next = Math.min(last, current + 1)
    else if (event.key === 'ArrowLeft') next = Math.max(0, current === -1 ? 0 : current - 1)
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    else if (event.key === 'Escape') next = null
    else return

    event.preventDefault()
    setHovered(null)
    setSelected(next)
  }

  const plotBottom = height - MARGINS.bottom
  const plotRight = width - MARGINS.right
  const labelStep = layout ? dayLabelStep(layout.bandWidth) : 1

  const tooltipX = active
    ? active.x + 12 + TOOLTIP.width > width - 4
      ? Math.max(4, active.x - 12 - TOOLTIP.width)
      : active.x + 12
    : 0
  const tooltipY = active
    ? active.y - TOOLTIP.height - 10 < 4
      ? Math.min(height - TOOLTIP.height - 4, active.y + 12)
      : active.y - TOOLTIP.height - 10
    : 0

  return (
    <figure className="chart">
      <div
        ref={containerRef}
        className="chart-frame"
        tabIndex={0}
        role="group"
        aria-label={`Chart of ${readings.length} glucose readings. Use the left and right arrow keys to move between readings.`}
        onKeyDown={handleKeyDown}
        onBlur={() => setHovered(null)}
      >
        {layout && (
          <svg
            className="chart-svg"
            width={width}
            height={height}
            onPointerMove={(event) => setHovered(nearestIndex(event.currentTarget, event))}
            onPointerLeave={() => setHovered(null)}
            onClick={(event) => setSelected(nearestIndex(event.currentTarget, event))}
          >
            {/* y axis: mg/dL */}
            {scale.ticks.map((tick) => {
              const y = MARGINS.top + (plotBottom - MARGINS.top) * (1 - (tick - scale.min) / (scale.max - scale.min))
              return (
                <g key={tick}>
                  <line className="chart-grid" x1={MARGINS.left} x2={plotRight} y1={y} y2={y} />
                  <text className="chart-label" x={MARGINS.left - 8} y={y} textAnchor="end" dominantBaseline="middle">
                    {tick}
                  </text>
                </g>
              )
            })}
            <text className="chart-unit" x={MARGINS.left - 8} y={10} textAnchor="end">
              mg/dL
            </text>

            {/* x axis: calendar days (day of month) */}
            <line className="chart-axis" x1={MARGINS.left} x2={plotRight} y1={plotBottom} y2={plotBottom} />
            {Array.from({ length: layout.dayCount }, (_, day) => {
              if (day % labelStep !== 0) return null
              const x = MARGINS.left + (day + 0.5) * layout.bandWidth
              const dayOfMonth = Number(
                new Date(Date.parse(`${from}T00:00:00Z`) + day * 86_400_000).getUTCDate(),
              )
              return (
                <g key={day}>
                  <line className="chart-axis" x1={x} x2={x} y1={plotBottom} y2={plotBottom + 4} />
                  <text className="chart-label" x={x} y={plotBottom + 18} textAnchor="middle">
                    {dayOfMonth}
                  </text>
                </g>
              )
            })}

            {/* readings: one marker each, never connected or averaged */}
            {points.map((point, index) => (
              <g
                key={point.reading.id}
                transform={`translate(${point.x} ${point.y})`}
                className={index === activeIndex ? 'chart-point is-active' : 'chart-point'}
              >
                {index === activeIndex && <circle className="chart-halo" r={markerRadius + 5} />}
                <SlotMarker slot={point.reading.slot} r={markerRadius} />
              </g>
            ))}

            {active && (
              <g className="chart-tooltip" transform={`translate(${tooltipX} ${tooltipY})`} pointerEvents="none">
                <rect width={TOOLTIP.width} height={TOOLTIP.height} rx={10} />
                <text x={12} y={20} className="tip-date">
                  {formatWeekdayDate(active.reading.date)}
                </text>
                <text x={12} y={38} className="tip-slot">
                  {SLOT_LABELS[active.reading.slot]}
                </text>
                <text x={12} y={57} className="tip-value">
                  {active.reading.value} <tspan className="tip-unit">mg/dL</tspan>
                </text>
              </g>
            )}
          </svg>
        )}
      </div>

      {/* Same details as the tooltip, for screen readers. */}
      <p className="visually-hidden" aria-live="polite">
        {active ? describe(active.reading) : ''}
      </p>

      <ul className="chart-legend" aria-label="Time of day">
        {READING_SLOTS.map((slot) => (
          <li key={slot}>
            <svg width="16" height="16" viewBox="-8 -8 16 16" aria-hidden="true">
              <SlotMarker slot={slot} r={4.5} />
            </svg>
            {SLOT_LABELS[slot]}
          </li>
        ))}
      </ul>

      <figcaption className="chart-note">
        Each marker is one reading, placed at its time of day. Days without a marker have no
        readings.
      </figcaption>
    </figure>
  )
}
