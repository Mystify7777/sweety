import { useState, type FormEvent } from 'react'
import { updatePatientProfile } from '../api/auth.ts'
import type { User } from '../api/types.ts'
import { errorMessage } from '../api/http.ts'
import AppHeader, { type View } from '../components/AppHeader.tsx'

interface PatientProfilePageProps {
  user: User
  onUserUpdate: (user: User) => void
  onNavigate: (view: View) => void
  onLogout: () => void
  onSkip?: () => void
}

const OPTIONS = [
  ['FEMALE', 'Female'],
  ['MALE', 'Male'],
  ['SELF_DESCRIBE', 'Self-describe'],
  ['PREFER_NOT_TO_SAY', 'Prefer not to say'],
] as const

export default function PatientProfilePage({ user, onUserUpdate, onNavigate, onLogout, onSkip }: PatientProfilePageProps) {
  const [gender, setGender] = useState(user.gender ?? '')
  const [description, setDescription] = useState(user.genderDescription ?? '')
  const [dateOfBirth, setDateOfBirth] = useState(user.dateOfBirth ?? '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const { profile } = await updatePatientProfile({
        gender: gender ? (gender as (typeof OPTIONS)[number][0]) : null,
        genderDescription: gender === 'SELF_DESCRIBE' ? (description.trim() || null) : null,
        dateOfBirth: dateOfBirth || null,
      })
      onUserUpdate({ ...user, ...profile })
      onSkip?.()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="page">
      <AppHeader user={user} view="profile" onNavigate={onNavigate} onLogout={onLogout} />
      <main className="narrow-content">
        <section className="card">
          <h2>Your profile</h2>
          <p className="subtitle">These details are optional. Assigned doctors can see your gender and age; your date of birth stays private.</p>
          <form className="stack-form" onSubmit={submit}>
            <label>
              Gender <span className="muted">(optional)</span>
              <select value={gender} onChange={(event) => setGender(event.target.value as typeof gender)}>
                <option value="">Choose not to share</option>
                {OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            {gender === 'SELF_DESCRIBE' && (
              <label>
                How would you describe your gender? <span className="muted">(optional)</span>
                <input maxLength={120} value={description} onChange={(event) => setDescription(event.target.value)} />
              </label>
            )}
            <label>
              Date of birth <span className="muted">(optional; age is calculated for doctors)</span>
              <input type="date" max={new Date().toISOString().slice(0, 10)} value={dateOfBirth} onChange={(event) => setDateOfBirth(event.target.value)} />
            </label>
            {error && <p role="alert" className="error-text">{error}</p>}
            <div className="actions-row">
              <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save profile'}</button>
              {onSkip && <button type="button" className="secondary" onClick={onSkip}>Skip for now</button>}
            </div>
          </form>
        </section>
      </main>
    </div>
  )
}
