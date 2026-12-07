import { useEffect, useState } from 'react'
import { errorMessage, isAbortError } from '../api/http.ts'
import { listAllReadings } from '../api/readings.ts'
import { getReports } from '../api/reports.ts'
import type { Reading, ReportSummary, User } from '../api/types.ts'
import AppHeader, { type View } from '../components/AppHeader.tsx'
import EmptyState from '../components/EmptyState.tsx'
import ErrorState from '../components/ErrorState.tsx'
import GlucoseTrendChart from '../components/GlucoseTrendChart.tsx'
import LoadingState from '../components/LoadingState.tsx'
import { formatDisplayDate } from '../lib/dates.ts'

type PeriodKey = 'monthToDate' | 'previousMonth'

const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: 'monthToDate', label: 'Month to date' },
  { key: 'previousMonth', label: 'Previous month' },
]

type Load =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; range: Pick<ReportSummary, 'from' | 'to'>; readings: Reading[] }

interface ReportsPageProps {
  user: User
  onNavigate: (view: View) => void
  onLogout: () => void
}

export default function ReportsPage({ user, onNavigate, onLogout }: ReportsPageProps) {
  const [period, setPeriod] = useState<PeriodKey>('monthToDate')
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoad({ status: 'loading' })

    async function run() {
      // The report supplies the period's exact dates (decided by the server in
      // the client's time zone); the readings come from the existing list API.
      const reports = await getReports(controller.signal)
      const { from, to } = reports[period]
      const readings = await listAllReadings({ from, to, slot: '' }, controller.signal)

      if (!controller.signal.aborted) {
        setLoad({ status: 'ready', range: { from, to }, readings })
      }
    }

    run().catch((error: unknown) => {
      if (isAbortError(error) || controller.signal.aborted) return
      setLoad({ status: 'error', message: errorMessage(error) })
    })

    return () => controller.abort()
  }, [period, attempt])

  const periodLabel = PERIODS.find((p) => p.key === period)!.label.toLowerCase()

  return (
    <div className="page">
      <AppHeader user={user} view="reports" onNavigate={onNavigate} onLogout={onLogout} />

      <main>
        <div className="toolbar">
          <h2>Glucose trend</h2>
        </div>

        <div className="tabs period-tabs" role="group" aria-label="Reporting period">
          {PERIODS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className={period === key ? 'tab active' : 'tab'}
              aria-pressed={period === key}
              onClick={() => setPeriod(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <section className="card" aria-busy={load.status === 'loading'}>
          {load.status === 'loading' && <LoadingState label="Loading your readings…" />}

          {load.status === 'error' && (
            <ErrorState
              title="Couldn’t load the report"
              message={load.message}
              onRetry={() => setAttempt((n) => n + 1)}
            />
          )}

          {load.status === 'ready' && (
            <>
              <div className="chart-header">
                <h3>
                  {formatDisplayDate(load.range.from)} – {formatDisplayDate(load.range.to)}
                </h3>
                {load.readings.length > 0 && <p>{summaryLine(load.readings)}</p>}
              </div>

              {load.readings.length === 0 ? (
                <EmptyState
                  title={`No readings in ${periodLabel}`}
                  message="Readings you add for this period will appear here."
                >
                  <button type="button" className="primary" onClick={() => onNavigate('readings')}>
                    Go to readings
                  </button>
                </EmptyState>
              ) : (
                <GlucoseTrendChart
                  readings={load.readings}
                  from={load.range.from}
                  to={load.range.to}
                />
              )}
            </>
          )}
        </section>
      </main>
    </div>
  )
}

function summaryLine(readings: Reading[]): string {
  const values = readings.map((r) => r.value)
  const count = readings.length

  return `${count} reading${count === 1 ? '' : 's'} · ${Math.min(...values)}–${Math.max(...values)} mg/dL`
}
