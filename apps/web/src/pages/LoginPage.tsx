import { useState, type FormEvent } from 'react';
import { api, ApiClientError } from '../api/client.ts';
import type { Session } from '@raahi/contracts';

export function LoginPage({ onLogin }: { onLogin: (s: Session) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const session = await api.login(username.trim(), password);
      onLogin(session);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Unable to reach server. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="main-content" style={{ maxWidth: 460, margin: '32px auto' }}>
      <section className="panel stack-md">
        <div>
          <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Sign in to Raahi</h1>
          <p className="muted" style={{ marginTop: 6 }}>
            Training demonstration only. Use your assigned synthetic demo account.
          </p>
        </div>

        {error && (
          <div className="banner banner-red" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="stack-md">
          <div className="field">
            <label htmlFor="username">Username</label>
            <input
              id="username"
              name="username"
              className="input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              className="input"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      </section>
    </main>
  );
}
