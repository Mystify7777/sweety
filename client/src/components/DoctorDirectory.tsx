import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { createPatientRequest, searchDoctors, type Assignment, type DoctorSummary } from '../api/doctor.ts'
import { errorMessage, isAbortError } from '../api/http.ts'
import EmptyState from './EmptyState.tsx'
import ErrorState from './ErrorState.tsx'

const MIN_QUERY_LENGTH = 2
const SKELETON_KEYS = ['one', 'two', 'three', 'four', 'five', 'six'] as const
const MALFORMED_RESPONSE_MESSAGE = 'The server returned an unexpected response. Please try again.'

type Load =
  | { status: 'loading' }
  | { status: 'error'; message: string; query: string }
  | { status: 'ready'; doctors: DoctorSummary[]; query: string }

interface DoctorDirectoryProps {
  assignments: Assignment[]
  /** Re-fetch relationship data after a request is sent. */
  onRequested: () => Promise<boolean>
}

// Doctors the patient already has a live relationship with can't be requested again.
function relationshipLabel(assignments: Assignment[], doctorId: string): string | null {
  const live = assignments.find((a) => a.doctor?.id === doctorId && (a.status === 'PENDING' || a.status === 'ACTIVE'))
  if (!live) return null
  return live.status === 'ACTIVE' ? 'Relationship active' : 'Request pending'
}

export default function DoctorDirectory({ assignments, onRequested }: DoctorDirectoryProps) {
  const [input, setInput] = useState('')
  const [inputError, setInputError] = useState('')
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [requesting, setRequesting] = useState<ReadonlySet<string>>(new Set())
  const [requestedDoctorIds, setRequestedDoctorIds] = useState<ReadonlySet<string>>(new Set())
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null)

  // Only the most recent search may update the screen: earlier ones are aborted
  // and, if they still resolve, ignored via the sequence number.
  const latestSearch = useRef(0)
  const controller = useRef<AbortController | null>(null)
  // Synchronous guard: state updates are async, so two quick clicks could both
  // pass a state-based check before the button re-renders as disabled.
  const inFlight = useRef(new Set<string>())

  const runSearch = useCallback(async (query: string) => {
    controller.current?.abort()
    const abort = new AbortController()
    controller.current = abort
    const sequence = ++latestSearch.current

    setLoad({ status: 'loading' })
    try {
      const result = await searchDoctors(query, abort.signal)
      if (sequence !== latestSearch.current) return
      if (!Array.isArray(result?.doctors)) {
        setLoad({ status: 'error', message: MALFORMED_RESPONSE_MESSAGE, query })
        return
      }
      setLoad({ status: 'ready', doctors: result.doctors, query })
    } catch (cause) {
      if (isAbortError(cause) || sequence !== latestSearch.current) return
      setLoad({ status: 'error', message: errorMessage(cause), query })
    }
  }, [])

  useEffect(() => {
    void runSearch('')
    return () => {
      latestSearch.current += 1
      controller.current?.abort()
    }
  }, [runSearch])

  function submit(event: FormEvent) {
    event.preventDefault()
    const query = input.trim()
    if (query.length > 0 && query.length < MIN_QUERY_LENGTH) {
      setInputError(`Enter at least ${MIN_QUERY_LENGTH} characters, or clear the box to see all doctors.`)
      return
    }
    setInputError('')
    setNotice(null)
    void runSearch(query)
  }

  function clear() {
    setInput('')
    setInputError('')
    setNotice(null)
    void runSearch('')
  }

  async function requestRelationship(doctor: DoctorSummary) {
    if (inFlight.current.has(doctor.id)) return
    inFlight.current.add(doctor.id)
    setRequesting(new Set(inFlight.current))
    setNotice(null)
    try {
      try {
        await createPatientRequest(doctor.id)
      } catch (cause) {
        setNotice({ kind: 'error', text: errorMessage(cause) })
        return
      }

      // The request itself succeeded. A failing refresh must not turn that
      // into an error, so it only adds a note to the success message.
      setRequestedDoctorIds((current) => new Set(current).add(doctor.id))
      const sent = `Request sent to ${doctor.professionalName}.`
      setNotice({ kind: 'success', text: sent })
      if (!await onRequested()) {
        setNotice({ kind: 'success', text: `${sent} Your relationship list could not be refreshed; reload the page to see its latest status.` })
      }
    } finally {
      inFlight.current.delete(doctor.id)
      setRequesting(new Set(inFlight.current))
    }
  }

  const loading = load.status === 'loading'
  const activeQuery = load.status === 'loading' ? '' : load.query

  return (
    <section className="card section-card doctor-directory" aria-labelledby="doctor-directory-title">
      <h3 id="doctor-directory-title">Find a doctor</h3>
      <form className="inline-form" onSubmit={submit} role="search">
        <input
          type="search"
          aria-label="Doctor professional name"
          placeholder="Search by professional name"
          value={input}
          maxLength={100}
          aria-invalid={inputError ? true : undefined}
          aria-describedby={inputError ? 'doctor-search-error' : undefined}
          onChange={(event) => setInput(event.target.value)}
        />
        <button type="submit">Search</button>
        {(activeQuery || input) && <button type="button" className="secondary" onClick={clear}>Clear</button>}
      </form>
      {inputError && <p id="doctor-search-error" className="field-error" role="alert">{inputError}</p>}
      {notice && <p className={notice.kind === 'success' ? 'notice success-text' : 'notice error-text'} role={notice.kind === 'success' ? 'status' : 'alert'}>{notice.text}</p>}

      <div className="doctor-results" aria-busy={loading}>
        {load.status === 'loading' && (
          <>
            <span className="visually-hidden" role="status">Loading doctors…</span>
            <ul className="doctor-grid" aria-hidden="true">
              {SKELETON_KEYS.map((key) => (
                <li key={key} className="doctor-card doctor-card-skeleton">
                  <span className="skeleton-line skeleton-title" />
                  <span className="skeleton-line" />
                  <span className="skeleton-line skeleton-short" />
                  <span className="skeleton-line skeleton-button" />
                </li>
              ))}
            </ul>
          </>
        )}

        {load.status === 'error' && (
          <ErrorState
            title="Search failed"
            message={load.message}
            onRetry={() => void runSearch(load.query)}
          />
        )}

        {load.status === 'ready' && load.doctors.length === 0 && (
          load.query
            ? <EmptyState title="No matching doctors" message={`No approved doctors match “${load.query}”. Check the spelling or try a shorter name.`}>
                <button type="button" className="secondary" onClick={clear}>Show all doctors</button>
              </EmptyState>
            : <EmptyState title="No approved doctors available" message="No doctors have been approved yet. Please check back later." />
        )}

        {load.status === 'ready' && load.doctors.length > 0 && (
          <ul className="doctor-grid">
            {load.doctors.map((doctor) => {
              const existing = relationshipLabel(assignments, doctor.id)
              const requested = requestedDoctorIds.has(doctor.id)
              const sending = requesting.has(doctor.id)
              return (
                <li className="doctor-card" key={doctor.id}>
                  <h4>{doctor.professionalName}</h4>
                  <dl>
                    <div><dt>Qualification</dt><dd>{doctor.qualification}</dd></div>
                    <div><dt>Issuing council</dt><dd>{doctor.issuingCouncil}</dd></div>
                    <div><dt>Registration no.</dt><dd>{doctor.registrationNumber}</dd></div>
                  </dl>
                  <button
                    type="button"
                    disabled={sending || existing !== null || requested}
                    aria-label={existing ?? (requested ? 'Request pending' : `Request relationship with ${doctor.professionalName}`)}
                    onClick={() => void requestRelationship(doctor)}
                  >
                    {existing ?? (requested ? 'Request pending' : sending ? 'Sending…' : 'Request relationship')}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </section>
  )
}
