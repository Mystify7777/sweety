import { useEffect, useState } from 'react'
import { errorMessage, isAbortError } from '../api/http.ts'
import { listAllReadings } from '../api/readings.ts'
import { getReportsForDate } from '../api/reports.ts'
import type { Reading, ReportSummary, User } from '../api/types.ts'
import AppHeader, { type View } from '../components/AppHeader.tsx'
import EmptyState from '../components/EmptyState.tsx'
import ErrorState from '../components/ErrorState.tsx'
import GlucoseTrendChart from '../components/GlucoseTrendChart.tsx'
import LoadingState from '../components/LoadingState.tsx'
import { getClientTimeZone, MIN_DATE, todayIn } from '../lib/dates.ts'
import {
  PERIODS,
  formatPeriodRange,
  reportDateProblem,
  summaryStats,
  type PeriodKey,
} from '../lib/reports.ts'

type Load =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; summary: ReportSummary; readings: Reading[] }

interface ReportsPageProps {
  user: User
  onNavigate: (view: View) => void
  onLogout: () => void
}

export default function ReportsPage({ user, onNavigate, onLogout }: ReportsPageProps) {
  // "Today" in the user's zone: the latest day that can be selected. The
  // server applies the same rule from the X-Timezone header the client sends.
  const today = todayIn(getClientTimeZone())

  const [period, setPeriod] = useState<PeriodKey>('monthToDate')
  // What is typed in the date field, and the last valid date, which is the one
  // the report on screen is for. A half-typed or future date never fetches.
  const [dateInput, setDateInput] = useState(today)
  const [reportDate, setReportDate] = useState(today)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  const dateProblem = reportDateProblem(dateInput, today)

  function changeDate(value: string) {
    setDateInput(value)
    if (reportDateProblem(value, today) === null) setReportDate(value)
  }

  useEffect(() => {
    const controller = new AbortController()
    setLoad({ status: 'loading' })

    async function run() {
      // The report supplies every period's exact dates and figures, all
      // decided by the server from the selected date. The day's own readings
      // come with the daily report; longer periods use the existing list API.
      const reports = await getReportsForDate(reportDate, controller.signal)
      const summary = reports[period]
      const readings =
        period === 'today'
          ? reports.today.readings
          : await listAllReadings({ from: summary.from, to: summary.to, slot: '' }, controller.signal)

      if (!controller.signal.aborted) {
        setLoad({ status: 'ready', summary, readings })
      }
    }

    run().catch((error: unknown) => {
      if (isAbortError(error) || controller.signal.aborted) return
      setLoad({ status: 'error', message: errorMessage(error) })
    })

    return () => controller.abort()
  }, [period, reportDate, attempt])

  const emptyTitle = PERIODS.find((p) => p.key === period)!.emptyTitle

  return (
    <div className="page">
      <AppHeader user={user} view="reports" onNavigate={onNavigate} onLogout={onLogout} />

      <main>
        <div className="toolbar">
          <h2>Glucose trend</h2>
        </div>

        <section className="filters report-date" aria-label="Report date">
          <label>
            Report date
            <input
              type="date"
              min={MIN_DATE}
              max={today}
              value={dateInput}
              aria-invalid={dateProblem !== null}
              aria-describedby={dateProblem ? 'report-date-problem' : undefined}
              onChange={(e) => changeDate(e.target.value)}
            />
          </label>
        </section>
        {dateProblem && (
          <p id="report-date-problem" className="field-error report-date-problem" role="alert">
            {dateProblem}
          </p>
        )}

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
                <h3>{formatPeriodRange(load.summary.from, load.summary.to)}</h3>
              </div>

              <dl className="stats" aria-label="Summary for this period">
                {summaryStats(load.summary).map((stat) => (
                  <div className="stat" key={stat.key}>
                    <dt>{stat.label}</dt>
                    <dd>
                      {stat.value}
                      {stat.unit && <span className="stat-unit"> {stat.unit}</span>}
                    </dd>
                  </div>
                ))}
              </dl>

              {load.readings.length === 0 ? (
                <EmptyState
                  title={emptyTitle}
                  message="Readings you add for this period will appear here."
                >
                  <button type="button" className="primary" onClick={() => onNavigate('readings')}>
                    Go to readings
                  </button>
                </EmptyState>
              ) : (
                <GlucoseTrendChart
                  readings={load.readings}
                  from={load.summary.from}
                  to={load.summary.to}
                />
              )}
            </>
          )}
        </section>
      </main>
    </div>
  )
}
