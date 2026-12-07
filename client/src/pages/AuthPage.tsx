import { useState, type FormEvent } from 'react'
import { errorMessage } from '../api/http.ts'
import { useAuth } from '../auth/AuthContext.tsx'
import { TokenStorageError } from '../auth/tokenStorage.ts'
import { Field } from '../components/Field.tsx'
import StatusBanner from '../components/StatusBanner.tsx'
import ThemeToggle from '../components/ThemeToggle.tsx'

type Mode = 'login' | 'register'

const MAX_PASSWORD_BYTES = 72 // bcrypt limit enforced by the backend

interface Errors {
  name?: string
  email?: string
  password?: string
  confirmPassword?: string
}

function validate(mode: Mode, name: string, email: string, password: string, confirmPassword: string): Errors {
  const errors: Errors = {}

  if (mode === 'register' && !name.trim()) errors.name = 'Enter your name.'
  if (!/^\S+@\S+\.\S+$/.test(email.trim())) errors.email = 'Enter a valid email address.'

  if (!password) {
    errors.password = 'Enter your password.'
  } else if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    errors.password = `Password must be at most ${MAX_PASSWORD_BYTES} bytes.`
  } else if (mode === 'register' && password.length < 8) {
    // Only enforced at registration, like the backend, so login never reveals rules.
    errors.password = 'Password must be at least 8 characters.'
  }

  if (mode === 'register') {
    if (!confirmPassword) errors.confirmPassword = 'Confirm your password.'
    else if (password !== confirmPassword) errors.confirmPassword = 'Passwords do not match.'
  }

  return errors
}

export default function AuthPage({ notice }: { notice?: string }) {
  const { login, register } = useAuth()
  const [mode, setMode] = useState<Mode>('login')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const isRegister = mode === 'register'

  function switchMode(next: Mode) {
    if (submitting) return
    setMode(next)
    setErrors({})
    setFormError('')
    setPassword('')
    setConfirmPassword('')
    setShowPassword(false)
    setShowConfirmPassword(false)
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting) return

    const found = validate(mode, name, email, password, confirmPassword)
    setErrors(found)
    setFormError('')
    if (Object.keys(found).length > 0) return

    setSubmitting(true)
    try {
      if (isRegister) {
        await register({ name: name.trim(), email: email.trim(), password })
      } else {
        await login({ email: email.trim(), password })
      }
      // On success the provider switches the app to the readings view.
    } catch (error) {
      // The account exists but could not be kept signed in: registering again
      // would only say "already exists", so move to sign-in.
      if (isRegister && error instanceof TokenStorageError) {
        setMode('login')
        setPassword('')
        setConfirmPassword('')
        setShowPassword(false)
        setShowConfirmPassword(false)
        setErrors({})
      }
      setFormError(errorMessage(error))
      setSubmitting(false)
    }
  }

  return (
    <main className="auth-page">
      <ThemeToggle />
      <div className="card auth-card">
        <h1>Sweety</h1>
        <p className="subtitle">Track your blood glucose readings.</p>

        {notice && <StatusBanner kind="warning">{notice}</StatusBanner>}

        <div className="tabs" role="group" aria-label="Choose how to continue">
          <button
            type="button"
            className={!isRegister ? 'tab active' : 'tab'}
            aria-pressed={!isRegister}
            disabled={submitting}
            onClick={() => switchMode('login')}
          >
            Sign in
          </button>
          <button
            type="button"
            className={isRegister ? 'tab active' : 'tab'}
            aria-pressed={isRegister}
            disabled={submitting}
            onClick={() => switchMode('register')}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          {isRegister && (
            <Field id="name" label="Name" error={errors.name}>
              {(props) => (
                <input
                  {...props}
                  type="text"
                  autoComplete="name"
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </Field>
          )}

          <Field id="email" label="Email" error={errors.email}>
            {(props) => (
              <input
                {...props}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            )}
          </Field>

          <Field
            id="password"
            label="Password"
            error={errors.password}
            hint={isRegister ? 'At least 8 characters.' : undefined}
          >
            {(props) => (
              <div className="password-control">
                <input
                  {...props}
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={isRegister ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
            )}
          </Field>

          {isRegister && (
            <Field id="confirm-password" label="Confirm password" error={errors.confirmPassword}>
              {(props) => (
                <div className="password-control">
                  <input
                    {...props}
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    aria-label={showConfirmPassword ? 'Hide confirmation password' : 'Show confirmation password'}
                    aria-pressed={showConfirmPassword}
                    onClick={() => setShowConfirmPassword((visible) => !visible)}
                  >
                    {showConfirmPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
              )}
            </Field>
          )}

          {formError && <StatusBanner kind="error">{formError}</StatusBanner>}

          <button type="submit" className="primary full" disabled={submitting}>
            {submitting
              ? isRegister
                ? 'Creating account…'
                : 'Signing in…'
              : isRegister
                ? 'Create account'
                : 'Sign in'}
          </button>
        </form>
      </div>
    </main>
  )
}
