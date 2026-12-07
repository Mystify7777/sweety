import { useAuth } from './auth/AuthContext.tsx'
import ErrorState from './components/ErrorState.tsx'
import LoadingState from './components/LoadingState.tsx'
import AuthPage from './pages/AuthPage.tsx'
import ReadingsPage from './pages/ReadingsPage.tsx'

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
      return <ReadingsPage user={state.user} onLogout={logout} />
  }
}

export default App
