import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, errorMessage, isAbortError } from '../api/http.ts'
import {
  createReading,
  deleteReading,
  listAllReadings,
  listReadings,
  updateReading,
} from '../api/readings.ts'
import {
  READING_SLOTS,
  type Reading,
  type ReadingFilters,
  type ReadingInput,
  type ReadingList,
  type ReadingPatch,
  type ReadingSlot,
  type User,
} from '../api/types.ts'
import EmptyState from '../components/EmptyState.tsx'
import ErrorState from '../components/ErrorState.tsx'
import LoadingState from '../components/LoadingState.tsx'
import ReadingForm from '../components/ReadingForm.tsx'
import ReadingsTable from '../components/ReadingsTable.tsx'
import StatusBanner, { type BannerKind } from '../components/StatusBanner.tsx'
import ThemeToggle from '../components/ThemeToggle.tsx'
import { downloadCsv, readingsCsvFilename, readingsToCsv } from '../lib/csv.ts'
import { getClientTimeZone, isValidCalendarDate, MIN_DATE, todayIn } from '../lib/dates.ts'
import { SLOT_LABELS } from '../lib/readings.ts'

const PAGE_SIZE = 20
const NO_FILTERS: ReadingFilters = { from: '', to: '', slot: '' }

type FormState = null | { mode: 'create' } | { mode: 'edit'; reading: Reading }
type Notice = null | { kind: BannerKind; text: string }

function filterProblem(filters: ReadingFilters): string {
  const { from, to } = filters

  if ((from && !isValidCalendarDate(from)) || (to && !isValidCalendarDate(to))) {
    return `Enter dates on or after ${MIN_DATE}.`
  }
  if (from && to && from > to) return '“From” must not be after “To”.'
  return ''
}

export default function ReadingsPage({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [filters, setFilters] = useState<ReadingFilters>(NO_FILTERS)
  const [offset, setOffset] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)

  const [data, setData] = useState<ReadingList | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const [form, setForm] = useState<FormState>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const exportController = useRef<AbortController | null>(null)

  const problem = useMemo(() => filterProblem(filters), [filters])
  const filtersActive = Boolean(filters.from || filters.to || filters.slot)

  useEffect(() => {
    if (problem) {
      // Never keep showing results for filters that are no longer valid.
      setData(null)
      setLoadError('')
      setLoading(false)
      return
    }

    const controller = new AbortController()
    setLoading(true)
    setLoadError('')

    listReadings({ filters, limit: PAGE_SIZE, offset, signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        const { total } = result.pagination

        // The page we asked for no longer exists (e.g. its last reading was
        // deleted): move to the last page that does.
        if (result.readings.length === 0 && total > 0 && offset > 0) {
          setOffset((Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE)
          return
        }

        setData(result)
        setLoading(false)
      })
      .catch((error: unknown) => {
        if (isAbortError(error) || controller.signal.aborted) return
        setLoadError(errorMessage(error))
        setLoading(false)
      })

    // Aborting drops stale responses when filters/page change quickly.
    return () => controller.abort()
  }, [filters, offset, reloadKey, problem])

  // Stop an export that is still running if the page goes away (e.g. logout).
  useEffect(() => () => exportController.current?.abort(), [])

  function changeFilters(next: Partial<ReadingFilters>) {
    setFilters({ ...filters, ...next })
    setOffset(0)
  }

  const reload = () => setReloadKey((n) => n + 1)

  function clearFilters() {
    setFilters(NO_FILTERS)
    setOffset(0)
  }

  function openCreate() {
    setNotice(null)
    setForm({ mode: 'create' })
  }

  // Exports every reading matching the active filters, not just the page on
  // screen, by fetching the remaining pages through the same list endpoint.
  async function handleExport() {
    if (exporting || problem) return

    const controller = new AbortController()
    exportController.current = controller
    setExporting(true)
    setNotice(null)

    try {
      const readings = await listAllReadings(filters, controller.signal)

      if (readings.length === 0) {
        setNotice({ kind: 'warning', text: 'There are no readings to export for these filters.' })
        return
      }

      downloadCsv(readingsCsvFilename(todayIn(getClientTimeZone())), readingsToCsv(readings))
      setNotice({
        kind: 'success',
        text: `Exported ${readings.length} reading${readings.length === 1 ? '' : 's'}.`,
      })
    } catch (error) {
      if (isAbortError(error)) return
      setNotice({ kind: 'error', text: `Export failed. ${errorMessage(error)}` })
    } finally {
      if (!controller.signal.aborted) setExporting(false)
    }
  }

  async function handleCreate(input: ReadingInput) {
    await createReading(input)
    setForm(null)
    setNotice({ kind: 'success', text: 'Reading added.' })
    setOffset(0)
    reload()
  }

  async function handleUpdate(reading: Reading, input: ReadingInput) {
    // Send only what changed. The backend applies its future-date check to
    // `date` only when it is sent, so unrelated edits never trip over it.
    const patch: ReadingPatch = {}
    if (input.date !== reading.date) patch.date = input.date
    if (input.slot !== reading.slot) patch.slot = input.slot
    if (input.value !== reading.value) patch.value = input.value

    if (Object.keys(patch).length === 0) {
      setForm(null)
      setNotice({ kind: 'success', text: 'No changes to save.' })
      return
    }

    try {
      await updateReading(reading.id, patch)
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) reload()
      throw error
    }
    setForm(null)
    setNotice({ kind: 'success', text: 'Reading updated.' })
    reload()
  }

  async function handleDelete(reading: Reading) {
    setBusyId(reading.id)
    setNotice(null)
    try {
      await deleteReading(reading.id)
      setNotice({ kind: 'success', text: 'Reading deleted.' })
      reload()
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setNotice({ kind: 'warning', text: 'That reading was already deleted.' })
        reload()
      } else {
        setNotice({ kind: 'error', text: errorMessage(error) })
      }
    } finally {
      setBusyId(null)
    }
  }

  const pagination = data?.pagination
  const from = pagination && pagination.total > 0 ? pagination.offset + 1 : 0
  const to = pagination ? pagination.offset + (data?.readings.length ?? 0) : 0

  return (
    <div className="page">
      <header className="topbar">
        <h1>Sweety</h1>
        <div className="topbar-user">
          <span>{user.name}</span>
          <ThemeToggle />
          <button type="button" onClick={onLogout}>
            Log out
          </button>
        </div>
      </header>

      <main>
        <div className="toolbar">
          <h2>Your readings</h2>
          {loading && data && <LoadingState inline label="Updating…" />}
          <button type="button" disabled={exporting || Boolean(problem)} onClick={handleExport}>
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          {!form && (
            <button
              type="button"
              className="primary"
              onClick={openCreate}
            >
              Add reading
            </button>
          )}
        </div>

        {notice && (
          <StatusBanner kind={notice.kind} onDismiss={() => setNotice(null)}>
            {notice.text}
          </StatusBanner>
        )}

        {form?.mode === 'create' && (
          <ReadingForm onSubmit={handleCreate} onCancel={() => setForm(null)} />
        )}
        {form?.mode === 'edit' && (
          <ReadingForm
            key={form.reading.id}
            reading={form.reading}
            onSubmit={(input) => handleUpdate(form.reading, input)}
            onCancel={() => setForm(null)}
          />
        )}

        <section className="filters" aria-label="Filter readings">
          <label>
            From
            <input
              type="date"
              min={MIN_DATE}
              value={filters.from}
              onChange={(e) => changeFilters({ from: e.target.value })}
            />
          </label>
          <label>
            To
            <input
              type="date"
              min={MIN_DATE}
              value={filters.to}
              onChange={(e) => changeFilters({ to: e.target.value })}
            />
          </label>
          <label>
            Time of day
            <select
              value={filters.slot}
              onChange={(e) => changeFilters({ slot: e.target.value as ReadingSlot | '' })}
            >
              <option value="">All</option>
              {READING_SLOTS.map((slot) => (
                <option key={slot} value={slot}>
                  {SLOT_LABELS[slot]}
                </option>
              ))}
            </select>
          </label>
          {filtersActive && (
            <button type="button" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </section>

        {problem ? (
          <StatusBanner kind="warning">{problem}</StatusBanner>
        ) : (
          <section aria-busy={loading}>
            {loadError ? (
              <ErrorState
                title="Couldn’t load your readings"
                message={loadError}
                onRetry={reload}
              />
            ) : !data ? (
              <LoadingState label="Loading your readings…" />
            ) : data.readings.length === 0 ? (
              filtersActive ? (
                <EmptyState
                  title="No matching readings"
                  message="Nothing was recorded for these filters."
                >
                  <button type="button" onClick={clearFilters}>
                    Clear filters
                  </button>
                </EmptyState>
              ) : (
                <EmptyState
                  title="No readings yet"
                  message="Add your first reading to start tracking."
                >
                  {!form && (
                    <button type="button" className="primary" onClick={openCreate}>
                      Add reading
                    </button>
                  )}
                </EmptyState>
              )
            ) : (
              <div className={loading ? 'table-wrap is-loading' : 'table-wrap'}>
                <ReadingsTable
                  readings={data.readings}
                  busyId={busyId}
                  onEdit={(reading) => {
                    setNotice(null)
                    setForm({ mode: 'edit', reading })
                  }}
                  onDelete={handleDelete}
                />
              </div>
            )}
          </section>
        )}

        {!problem && !loadError && pagination && pagination.total > 0 && (
          <nav className="pagination" aria-label="Pagination">
            <button
              type="button"
              disabled={loading || pagination.offset === 0}
              onClick={() => setOffset(Math.max(0, pagination.offset - PAGE_SIZE))}
            >
              Previous
            </button>
            <span>
              {from}–{to} of {pagination.total}
            </span>
            <button
              type="button"
              disabled={loading || pagination.offset + PAGE_SIZE >= pagination.total}
              onClick={() => setOffset(pagination.offset + PAGE_SIZE)}
            >
              Next
            </button>
          </nav>
        )}
      </main>
    </div>
  )
}
