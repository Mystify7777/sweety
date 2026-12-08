import { useEffect, useState } from 'react'
import { errorMessage } from '../api/http.ts'
import {
  adminApplications,
  adminAssignments,
  adminAuditEvents,
  adminDecideApplication,
  adminDoctors,
  adminRevokeAssignment,
  adminSetDoctorStatus,
} from '../api/doctor.ts'
import type { User } from '../api/types.ts'
import AppHeader, { type View } from '../components/AppHeader.tsx'

type Data = Awaited<ReturnType<typeof adminApplications>> &
  Awaited<ReturnType<typeof adminDoctors>> &
  Awaited<ReturnType<typeof adminAssignments>> &
  Awaited<ReturnType<typeof adminAuditEvents>>

export default function AdminDashboardPage({ user, onNavigate, onLogout }: { user: User; onNavigate: (view: View) => void; onLogout: () => void }) {
  const [applications, setApplications] = useState<Data['applications']>([])
  const [doctors, setDoctors] = useState<Data['doctors']>([])
  const [assignments, setAssignments] = useState<Data['assignments']>([])
  const [events, setEvents] = useState<Data['events']>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function refresh() {
    try {
      const [appData, doctorData, assignmentData, auditData] = await Promise.all([
        adminApplications(), adminDoctors(), adminAssignments(), adminAuditEvents(),
      ])
      setApplications(appData.applications)
      setDoctors(doctorData.doctors)
      setAssignments(assignmentData.assignments)
      setEvents(auditData.events)
    } catch (cause) { setError(errorMessage(cause)) }
  }
  useEffect(() => { void refresh() }, [])

  async function action(work: () => Promise<unknown>, success: string) {
    setBusy(true); setError(''); setMessage('')
    try { await work(); setMessage(success); await refresh() } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }

  return (
    <div className="page">
      <AppHeader user={user} view="governance" onNavigate={onNavigate} onLogout={onLogout} />
      <main>
        <div className="toolbar"><h2>Platform governance</h2><span className="status-chip">Health data is not available in administration</span></div>
        {message && <p className="notice success-text" role="status">{message}</p>}
        {error && <p className="notice error-text" role="alert">{error}</p>}
        <section className="card section-card">
          <h3>Doctor applications</h3>
          {applications.length === 0 ? <p className="muted">No applications are waiting for review.</p> : applications.map((application) => <article className="record-row" key={application.id}>
            <div><strong>{application.professionalName}</strong><p>{application.user.name} · {application.user.email}</p><p>{application.qualification} · {application.issuingCouncil} · {application.registrationNumber}</p>{application.supportingDetails && <p>{application.supportingDetails}</p>}</div>
            <div className="actions-row"><button disabled={busy} onClick={() => void action(() => adminDecideApplication(application.id, 'approve'), 'Doctor approved.')}>Approve</button><button className="secondary" disabled={busy} onClick={() => void action(() => adminDecideApplication(application.id, 'reject'), 'Application rejected.')}>Reject</button></div>
          </article>)}
        </section>
        <section className="card section-card">
          <h3>Doctors</h3>
          {doctors.map((doctor) => <article className="record-row" key={doctor.id}>
            <div><strong>{doctor.doctorApplication.professionalName}</strong><p>{doctor.name} · {doctor.email} · {doctor.doctorProfile.status.toLowerCase()}</p><p>{doctor.doctorApplication.qualification} · {doctor.doctorApplication.registrationNumber}</p></div>
            <button className="secondary" disabled={busy} onClick={() => void action(() => adminSetDoctorStatus(doctor.id, doctor.doctorProfile.status === 'ACTIVE' ? 'suspend' : 'reinstate'), doctor.doctorProfile.status === 'ACTIVE' ? 'Doctor suspended; active relationships ended.' : 'Doctor reinstated.')}>{doctor.doctorProfile.status === 'ACTIVE' ? 'Suspend' : 'Reinstate'}</button>
          </article>)}
        </section>
        <section className="card section-card">
          <h3>Assignment governance</h3>
          <p className="muted">Patients are represented by account IDs here. Glucose data and patient age/gender are excluded.</p>
          {assignments.map((assignment) => <article className="record-row" key={assignment.id}>
            <div><strong>{assignment.doctor.name}</strong><p>Patient account {assignment.patientId} · {assignment.status.toLowerCase()}</p></div>
            {assignment.status === 'ACTIVE' && <button className="secondary" disabled={busy} onClick={() => void action(() => adminRevokeAssignment(assignment.id), 'Assignment revoked.')}>Revoke</button>}
          </article>)}
        </section>
        <section className="card section-card">
          <h3>Recent audit events</h3>
          {events.map((event) => <article className="record-row compact" key={event.id}><div><strong>{event.action.replaceAll('_', ' ').toLowerCase()}</strong><p>{event.targetType} {event.targetId} · {new Date(event.createdAt).toLocaleString()}</p></div></article>)}
        </section>
      </main>
    </div>
  )
}
