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

function roleLabel(session: Session): string {
  if (session.role === 'VOLUNTEER') return 'Outreach volunteer';
  if (session.role === 'COORDINATOR') return 'Coordinator';
  return session.siteId ? `Operator · Shelter ${session.siteId}` : 'Shelter operator';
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
        Training demo · Simulated cases · No emergency response
      </div>

      <header className="app-header">
        <div className="header-left">
          <NavLink to={session ? defaultRouteFor(session) : '/login'} className="brand">
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4 18C7 18 8 6 12 6C16 6 17 18 20 18"
                stroke="#38BDF8"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
              <circle cx="4" cy="18" r="2.5" fill="#F4F7FA" />
              <circle cx="12" cy="6" r="2.5" fill="#2DD4BF" />
              <circle cx="20" cy="18" r="2.5" fill="#F4F7FA" />
            </svg>
            <span>Raahi</span>
          </NavLink>

          {session && (
            <nav className="top-nav" aria-label="Primary">
              {session.role === 'VOLUNTEER' && (
                <>
                  <NavLink to="/report" className="top-nav-link">
                    New request
                  </NavLink>
                  <NavLink to="/my-cases" className="top-nav-link">
                    My cases
                  </NavLink>
                </>
              )}
              {session.role === 'COORDINATOR' && (
                <NavLink to="/desk" className="top-nav-link">
                  Coordinator desk
                </NavLink>
              )}
              {session.role === 'OPERATOR' && (
                <NavLink to="/operator" className="top-nav-link">
                  Shelter console
                </NavLink>
              )}
            </nav>
          )}
        </div>

        <div className="header-meta">
          {session && <span className="header-pill">{roleLabel(session)}</span>}
          {lastSyncIso && (
            <span className="header-sync tabular">Synced {formatIstTime(lastSyncIso)} IST</span>
          )}
          {offline && <span className="badge badge-red">Offline · writes disabled</span>}
          {session && (
            <button type="button" className="btn-header-out" onClick={handleLogout}>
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
          <Route
            path="/login"
            element={
              <LoginPage
                onLogin={(s) => {
                  setSession(s);
                  setLastSyncIso(new Date().toISOString());
                }}
              />
            }
          />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      ) : (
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
      )}
    </BrowserRouter>
  );
}
