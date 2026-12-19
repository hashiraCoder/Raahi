import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Case } from '@raahi/contracts';
import { api, ApiClientError } from '../api/client.ts';
import { formatAge, statusBadgeMeta } from '../utils/format.ts';

export function MyCasesPage({ offline }: { offline: boolean }) {
  const [cases, setCases] = useState<Case[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await api.listCases();
        if (active) {
          setCases(res.items);
          setError(null);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load cases.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const nowMs = Date.now();

  return (
    <section className="panel stack-md">
      <div className="row-between">
        <h1 style={{ margin: 0, fontSize: '1.375rem' }}>My reported cases</h1>
        <Link to="/report" className="btn btn-primary" aria-disabled={offline}>
          New request
        </Link>
      </div>

      {error && <div className="banner banner-red">{error}</div>}
      {loading && <p className="muted">Loading your cases...</p>}
      {!loading && cases.length === 0 && (
        <p className="muted">No cases reported in this session yet.</p>
      )}

      <div className="stack-sm">
        {cases.map((c) => {
          const meta = statusBadgeMeta(c.status);
          return (
            <Link
              key={c.id}
              to={`/cases/${c.id}`}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                padding: 14,
                border: '1px solid var(--border)',
                borderRadius: 8,
                textDecoration: 'none',
                color: 'inherit',
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }} className="tabular">
                  {c.id} · {c.adults + c.children} people ({c.adults}A, {c.children}C)
                </div>
                <div className="muted">
                  {c.zone} · Updated {formatAge(c.updatedAt, nowMs)}
                  {c.shelterId ? ` · Shelter ${c.shelterId}` : ''}
                </div>
              </div>
              <span className={meta.cls}>
                <span>{meta.icon}</span>
                <span>{meta.label}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
