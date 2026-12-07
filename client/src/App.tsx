import { useState } from 'react'
import type { User } from './api/types.ts'
import { useAuth } from './auth/AuthContext.tsx'
import type { View } from './components/AppHeader.tsx'
import ErrorState from './components/ErrorState.tsx'
import LoadingState from './components/LoadingState.tsx'
import AuthPage from './pages/AuthPage.tsx'
import ReadingsPage from './pages/ReadingsPage.tsx'
import ReportsPage from './pages/ReportsPage.tsx'

// Two signed-in screens, no router: a view switch is all the app needs.
function SignedIn({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [view, setView] = useState<View>('readings')

  return view === 'reports' ? (
    <ReportsPage user={user} onNavigate={setView} onLogout={onLogout} />
  ) : (
    <ReadingsPage user={user} onNavigate={setView} onLogout={onLogout} />
  )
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
