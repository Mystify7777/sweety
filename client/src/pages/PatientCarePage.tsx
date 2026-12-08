import { useEffect, useState, type FormEvent } from 'react'
import {
  createInvitation,
  createPatientRequest,
  getMyDoctorApplication,
  listAssignments,
  respondToAssignment,
  revokeInvitation,
  searchDoctors,
  submitDoctorApplication,
  type Assignment,
  type DoctorSummary,
} from '../api/doctor.ts'
import { errorMessage } from '../api/http.ts'
import type { User } from '../api/types.ts'
import AppHeader, { type View } from '../components/AppHeader.tsx'

export default function PatientCarePage({ user, onNavigate, onLogout }: { user: User; onNavigate: (view: View) => void; onLogout: () => void }) {
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [application, setApplication] = useState<Awaited<ReturnType<typeof getMyDoctorApplication>>['application']>(null)
  const [doctors, setDoctors] = useState<DoctorSummary[]>([])
  const [search, setSearch] = useState('')
  const [applicationOpen, setApplicationOpen] = useState(false)
  const [invitation, setInvitation] = useState<{ id: string; code: string; expiresAt: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function refresh() {
    try {
      const [assignmentData, applicationData] = await Promise.all([listAssignments(), getMyDoctorApplication()])
      setAssignments(assignmentData.assignments)
      setApplication(applicationData.application)
    } catch (cause) { setError(errorMessage(cause)) }
  }
  useEffect(() => { void refresh() }, [])

  async function findDoctors(event: FormEvent) {
    event.preventDefault()
    setError(''); setMessage('')
    try { setDoctors((await searchDoctors(search)).doctors) } catch (cause) { setError(errorMessage(cause)) }
  }

  async function act(work: () => Promise<unknown>, success: string) {
    setBusy(true); setError(''); setMessage('')
    try { await work(); setMessage(success); await refresh() } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true); setError(''); setMessage('')
    try {
      await submitDoctorApplication({
        professionalName: String(form.get('professionalName') ?? ''),
        registrationNumber: String(form.get('registrationNumber') ?? ''),
        issuingCouncil: String(form.get('issuingCouncil') ?? ''),
        qualification: String(form.get('qualification') ?? ''),
        supportingDetails: String(form.get('supportingDetails') ?? ''),
      })
      setApplicationOpen(false); setMessage('Your doctor application is submitted for review.'); await refresh()
    } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }

  return (
    <div className="page">
      <AppHeader user={user} view="care" onNavigate={onNavigate} onLogout={onLogout} />
      <main>
        <div className="toolbar"><h2>Doctor care</h2>{application?.status !== 'PENDING_APPROVAL' && application?.status !== 'APPROVED' && <button className="secondary" onClick={() => setApplicationOpen((open) => !open)}>{application?.status === 'REJECTED' ? 'Resubmit doctor application' : 'Apply to be a doctor'}</button>}</div>
        {message && <p className="notice success-text" role="status">{message}</p>}
        {error && <p className="notice error-text" role="alert">{error}</p>}

        {application && <section className="card section-card">
          <h3>Your doctor application</h3>
          <p>Status: <span className="status-chip">{application.status.replaceAll('_', ' ').toLowerCase()}</span></p>
          {application.status === 'REJECTED' && application.canResubmitAt && <p className="muted">You can resubmit after {new Date(application.canResubmitAt).toLocaleString()}.</p>}
        </section>}

        {applicationOpen && <section className="card section-card">
          <h3>Doctor application</h3>
          <p className="muted">Applications are reviewed by a Sweety administrator. Supporting document uploads are not available yet.</p>
          <form className="stack-form" onSubmit={apply}>
            <label>Professional display name<input name="professionalName" required maxLength={120} /></label>
            <label>Medical registration number<input name="registrationNumber" required maxLength={120} /></label>
            <label>Issuing council<input name="issuingCouncil" required maxLength={160} /></label>
            <label>Qualification<input name="qualification" required maxLength={200} /></label>
            <label>Supporting details (optional)<textarea name="supportingDetails" maxLength={5000} rows={3} /></label>
            <button disabled={busy}>{busy ? 'Submitting…' : 'Submit application'}</button>
          </form>
        </section>}

        <section className="card section-card">
          <h3>Find a doctor</h3>
          <form className="inline-form" onSubmit={findDoctors}>
            <input aria-label="Doctor professional name" placeholder="Professional name" value={search} onChange={(event) => setSearch(event.target.value)} minLength={2} required />
            <button>Search</button>
          </form>
          {doctors.length === 0 ? <p className="muted">Search approved doctors by professional name.</p> : <div className="record-list">
            {doctors.map((doctor) => <article className="record-row" key={doctor.id}>
              <div><strong>{doctor.professionalName}</strong><p>{doctor.qualification} · {doctor.issuingCouncil} · {doctor.registrationNumber}</p></div>
              <button disabled={busy} onClick={() => void act(() => createPatientRequest(doctor.id), 'Request sent to the doctor.')}>Request</button>
            </article>)}
          </div>}
        </section>

        <section className="card section-card">
          <div className="toolbar"><h3>My doctor relationships</h3><button className="secondary" disabled={busy} onClick={() => void act(async () => { const next = await createInvitation(); setInvitation(next.invitation) }, 'Invitation created.')}>Create invitation code</button></div>
          <p className="muted">Share the single-use code with your doctor. It expires after 24 hours.</p>
          {invitation && <div className="invitation-box"><code>{invitation.code}</code><span>Expires {new Date(invitation.expiresAt).toLocaleString()}</span><button className="secondary" onClick={() => void act(() => revokeInvitation(invitation.id), 'Invitation revoked.')}>Revoke code</button></div>}
          {assignments.length === 0 ? <p className="muted">No doctor requests or relationships yet.</p> : <div className="record-list">
            {assignments.map((assignment) => <article className="record-row" key={assignment.id}>
              <div><strong>{assignment.doctor?.professionalName ?? 'Doctor request'}</strong><p>{assignment.doctor ? `${assignment.doctor.qualification} · ${assignment.doctor.issuingCouncil}` : ''}</p><span className="status-chip">{assignment.status.replaceAll('_', ' ').toLowerCase()}</span></div>
              <div className="actions-row">
                {assignment.canRespond && <><button disabled={busy} onClick={() => void act(() => respondToAssignment(assignment.id, 'accept'), 'Doctor relationship is active.')}>Accept</button><button className="secondary" disabled={busy} onClick={() => void act(() => respondToAssignment(assignment.id, 'reject'), 'Request rejected.')}>Reject</button></>}
                {assignment.canCancel && <button className="secondary" disabled={busy} onClick={() => void act(() => respondToAssignment(assignment.id, 'cancel'), 'Request cancelled.')}>Cancel</button>}
                {assignment.canEnd && <button className="secondary" disabled={busy} onClick={() => void act(() => respondToAssignment(assignment.id, 'end'), 'Relationship ended.')}>End relationship</button>}
              </div>
            </article>)}
          </div>}
        </section>
      </main>
    </div>
  )
}
