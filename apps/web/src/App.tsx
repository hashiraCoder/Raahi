import { useCallback, useEffect, useState } from 'react';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import type { Session } from '@raahi/contracts';
import { api } from './api/client.ts';
import { CaseDetailPage } from './pages/CaseDetailPage.tsx';
import { DeskPage } from './pages/DeskPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { MyCasesPage } from './pages/MyCasesPage.tsx';
import { OperatorPage } from './pages/OperatorPage.tsx';
import { ReportPage } from './pages/ReportPage.tsx';
import { formatIstTime } from './utils/format.ts';

function defaultRouteFor(session: Session): string {
  if (session.role === 'VOLUNTEER') return '/report';
  if (session.role === 'OPERATOR') return '/operator';
  return '/desk';
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [checking, setChecking] = useState(true);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [lastSyncIso, setLastSyncIso] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const markSync = useCallback(() => {
    setLastSyncIso(new Date().toISOString());
    setOffline(false);
  }, []);

  useEffect(() => {
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    api
      .getSession()
      .then((s) => {
        setSession(s);
        setLastSyncIso(new Date().toISOString());
      })
      .catch(() => setSession(null))
      .finally(() => setChecking(false));

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  async function handleLogout() {
    try {
      await api.logout();
    } finally {
      setSession(null);
    }
  }

  return (
    <BrowserRouter>
      <div className="demo-strip">
        Training demo · simulated cases · no emergency response
      </div>

      <header className="app-header">
        <div className="brand">
          <span>Raahi</span>
          {session && (
            <span className="badge badge-teal">
              {session.role}
              {session.siteId ? ` · Shelter ${session.siteId}` : ''}
            </span>
          )}
        </div>
        <div className="header-meta">
          {lastSyncIso && (
            <span className="muted tabular">Synced {formatIstTime(lastSyncIso)} IST</span>
          )}
          {offline && <span className="badge badge-red">Offline · writes disabled</span>}
          {session && (
            <button type="button" className="btn btn-secondary" onClick={handleLogout}>
              Sign out
            </button>
          )}
        </div>
      </header>

      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>

      {checking ? (
        <main className="main-content">
          <p className="muted">Checking session...</p>
        </main>
      ) : !session ? (
        <Routes>
          <Route path="/login" element={<LoginPage onLogin={(s) => setSession(s)} />} />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      ) : (
        <div className="shell-layout">
          <nav className="side-nav" aria-label="Primary">
            {session.role === 'VOLUNTEER' && (
              <>
                <NavLink to="/report" className="nav-link">
                  New request
                </NavLink>
                <NavLink to="/my-cases" className="nav-link">
                  My cases
                </NavLink>
              </>
            )}
            {session.role === 'COORDINATOR' && (
              <NavLink to="/desk" className="nav-link">
                Coordinator desk
              </NavLink>
            )}
            {session.role === 'OPERATOR' && (
              <NavLink to="/operator" className="nav-link">
                Shelter console
              </NavLink>
            )}
          </nav>

          <main className="main-content">
            <Routes>
              <Route
                path="/report"
                element={
                  session.role === 'VOLUNTEER' ? (
                    <ReportPage onAnnounce={setAnnouncement} />
                  ) : (
                    <Navigate to={defaultRouteFor(session)} replace />
                  )
                }
              />
              <Route
                path="/my-cases"
                element={
                  session.role === 'VOLUNTEER' ? (
                    <MyCasesPage offline={offline} />
                  ) : (
                    <Navigate to={defaultRouteFor(session)} replace />
                  )
                }
              />
              <Route
                path="/desk"
                element={
                  session.role === 'COORDINATOR' ? (
                    <DeskPage onSync={markSync} />
                  ) : (
                    <Navigate to={defaultRouteFor(session)} replace />
                  )
                }
              />
              <Route
                path="/cases/:id"
                element={
                  <CaseDetailPage
                    role={session.role}
                    offline={offline}
                    onSync={markSync}
                    onAnnounce={setAnnouncement}
                  />
                }
              />
              <Route
                path="/operator"
                element={
                  session.role === 'OPERATOR' ? (
                    <OperatorPage
                      offline={offline}
                      onSync={markSync}
                      onAnnounce={setAnnouncement}
                    />
                  ) : (
                    <Navigate to={defaultRouteFor(session)} replace />
                  )
                }
              />
              <Route path="*" element={<Navigate to={defaultRouteFor(session)} replace />} />
            </Routes>
          </main>
        </div>
      )}
    </BrowserRouter>
  );
}
