import { useState } from 'react'
import type { User } from './api/types.ts'
import { useAuth } from './auth/AuthContext.tsx'
import type { View } from './components/AppHeader.tsx'
import ErrorState from './components/ErrorState.tsx'
import LoadingState from './components/LoadingState.tsx'
import AuthPage from './pages/AuthPage.tsx'
import ReadingsPage from './pages/ReadingsPage.tsx'
import ReportsPage from './pages/ReportsPage.tsx'
import PatientProfilePage from './pages/PatientProfilePage.tsx'
import PatientCarePage from './pages/PatientCarePage.tsx'
import DoctorDashboardPage from './pages/DoctorDashboardPage.tsx'
import AdminDashboardPage from './pages/AdminDashboardPage.tsx'

// Two signed-in screens, no router: a view switch is all the app needs.
function SignedIn({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [currentUser, setCurrentUser] = useState(user)
  const [view, setView] = useState<View>(() => {
    if (user.role === 'DOCTOR') return 'care'
    if (user.role === 'ADMIN') return 'governance'
    try {
      const dismissed = localStorage.getItem(`sweety.profile-prompt-dismissed.${user.id}`) === '1'
      return !dismissed && (!user.gender || !user.dateOfBirth) ? 'profile' : 'readings'
    } catch {
      return !user.gender || !user.dateOfBirth ? 'profile' : 'readings'
    }
  })

  function dismissProfilePrompt() {
    try { localStorage.setItem(`sweety.profile-prompt-dismissed.${currentUser.id}`, '1') } catch { /* profile remains optional */ }
    setView('readings')
  }

  if (currentUser.role === 'ADMIN') return <AdminDashboardPage user={currentUser} onNavigate={setView} onLogout={onLogout} />
  if (currentUser.role === 'DOCTOR') return <DoctorDashboardPage user={currentUser} onNavigate={setView} onLogout={onLogout} />
  if (view === 'profile') return <PatientProfilePage user={currentUser} onUserUpdate={setCurrentUser} onNavigate={setView} onLogout={onLogout} onSkip={dismissProfilePrompt} />
  if (view === 'care') return <PatientCarePage user={currentUser} onNavigate={setView} onLogout={onLogout} />
  if (view === 'reports') return <ReportsPage user={currentUser} onNavigate={setView} onLogout={onLogout} />
  return <ReadingsPage user={currentUser} onNavigate={setView} onLogout={onLogout} />
}

function App() {
  const { state, logout, retry } = useAuth()

  switch (state.status) {
    case 'loading':
      return (
        <main className="center-message">
          <LoadingState label="Restoring your session…" />
        </main>
      )

    case 'error':
      return (
        <main className="center-message">
          <ErrorState title="Can’t reach Sweety" message={state.message} onRetry={retry}>
            <button type="button" onClick={logout}>
              Sign out
            </button>
          </ErrorState>
        </main>
      )

    case 'unauthenticated':
      return <AuthPage notice={state.notice} />

    case 'authenticated':
      return <SignedIn user={state.user} onLogout={logout} />
  }
}

export default App
