import { useEffect, useState } from 'react'
import { errorMessage } from '../api/http.ts'
import {
  getPatientReadings,
  getPatientReports,
  listAssignments,
  redeemInvitation,
  respondToAssignment,
  type Assignment,
} from '../api/doctor.ts'
import type { Reading, Reports, User } from '../api/types.ts'
import AppHeader, { type View } from '../components/AppHeader.tsx'
import GlucoseTrendChart from '../components/GlucoseTrendChart.tsx'

export default function DoctorDashboardPage({ user, onNavigate, onLogout }: { user: User; onNavigate: (view: View) => void; onLogout: () => void }) {
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [selected, setSelected] = useState<Assignment | null>(null)
  const [readings, setReadings] = useState<Reading[]>([])
  const [reports, setReports] = useState<Reports | null>(null)
  const [invitationCode, setInvitationCode] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  async function refresh() {
    try { setAssignments((await listAssignments()).assignments) } catch (cause) { setError(errorMessage(cause)) }
  }
  useEffect(() => { void refresh() }, [])

  useEffect(() => {
    if (!selected?.patientDetailsAvailable || !selected.patient?.id) { setReadings([]); setReports(null); return }
    let cancelled = false
    const patientId = selected.patient.id
    Promise.all([getPatientReadings(patientId), getPatientReports(patientId)]).then(([result, reportsResult]) => {
      if (!cancelled) { setReadings(result.readings); setReports(reportsResult) }
    }).catch((cause: unknown) => { if (!cancelled) setError(errorMessage(cause)) })
    return () => { cancelled = true }
  }, [selected, assignments])

  async function action(work: () => Promise<unknown>, success: string) {
    setBusy(true); setError(''); setMessage('')
    try { await work(); setMessage(success); await refresh() } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }

  const active = assignments.filter((item) => item.status === 'ACTIVE')
  const pending = assignments.filter((item) => item.status === 'PENDING')
  const orderedDates = readings.map((reading) => reading.date).sort()

  return (
    <div className="page">
      <AppHeader user={user} view="care" onNavigate={onNavigate} onLogout={onLogout} />
      <main>
        <div className="toolbar"><h2>Doctor dashboard</h2><span className="status-chip">Read-only patient data</span></div>
        {message && <p className="notice success-text" role="status">{message}</p>}
        {error && <p className="notice error-text" role="alert">{error}</p>}
        <section className="card section-card">
          <h3>Patient invitation</h3>
          <p className="muted">Enter a single-use code shared by a patient. They must accept before you can see their data.</p>
          <div className="inline-form"><input aria-label="Patient invitation code" value={invitationCode} onChange={(event) => setInvitationCode(event.target.value)} autoComplete="off" /><button disabled={busy || invitationCode.length < 32} onClick={() => void action(async () => { await redeemInvitation(invitationCode); setInvitationCode('') }, 'Request sent to the patient.')}>Send request</button></div>
        </section>
        <section className="card section-card">
          <h3>Requests</h3>
          {pending.length === 0 ? <p className="muted">No pending requests.</p> : pending.map((item) => <article className="record-row" key={item.id}>
            <div><strong>Patient request</strong><p>{item.patientDetailsAvailable ? item.patient?.name : 'Patient details are available after acceptance.'}</p><span className="status-chip">Pending</span></div>
            <div className="actions-row">
              {item.canRespond && <><button disabled={busy} onClick={() => void action(() => respondToAssignment(item.id, 'accept'), 'Assignment accepted.')}>Accept</button><button className="secondary" disabled={busy} onClick={() => void action(() => respondToAssignment(item.id, 'reject'), 'Request rejected.')}>Reject</button></>}
              {item.canCancel && <button className="secondary" disabled={busy} onClick={() => void action(() => respondToAssignment(item.id, 'cancel'), 'Request cancelled.')}>Cancel</button>}
            </div>
          </article>)}
        </section>
        <section className="card section-card">
          <h3>Assigned patients</h3>
          {active.length === 0 ? <p className="muted">Accepted assignments will appear here.</p> : <div className="record-list">{active.map((item) => <article className="record-row" key={item.id}>
            <button className="link-button" onClick={() => setSelected(item)}>{item.patient?.name ?? 'Assigned patient'}</button>
            <span>{item.patient?.age == null ? 'Age not shared' : `${item.patient.age} years`}</span>
            <span>{item.patient?.gender ? item.patient.gender.replaceAll('_', ' ').toLowerCase() : 'Gender not shared'}</span>
            {item.canEnd && <button className="secondary" onClick={() => void action(() => respondToAssignment(item.id, 'end'), 'Assignment ended.')}>End assignment</button>}
          </article>)}</div>}
        </section>
        {selected?.patientDetailsAvailable && selected.patient?.id && <section className="card section-card">
          <div className="toolbar"><div><h3>{selected.patient?.name}</h3><p className="muted">{selected.patient?.age == null ? 'Age not shared' : `${selected.patient.age} years`} · {selected.patient?.gender?.replaceAll('_', ' ').toLowerCase() ?? 'Gender not shared'}</p></div><button className="secondary" onClick={() => setSelected(null)}>Close</button></div>
          {readings.length === 0 ? <p className="muted">No recorded glucose readings.</p> : <><GlucoseTrendChart readings={readings} from={orderedDates[0] ?? ''} to={orderedDates.at(-1) ?? ''} /><p className="muted">Latest 100 readings shown. Patient data is read-only.</p></>}
          {reports && <div className="stats-grid">
            {[
              ['Today', reports.today.average, reports.today.count],
              ['Month to date', reports.monthToDate.average, reports.monthToDate.count],
              ['Previous month', reports.previousMonth.average, reports.previousMonth.count],
            ].map(([label, average, count]) => (
              <div className="stat-card" key={label}><span>{label}</span><strong>{average ?? '—'} mg/dL avg</strong><small>{count} readings</small></div>
            ))}
          </div>}
        </section>}
      </main>
    </div>
  )
}
