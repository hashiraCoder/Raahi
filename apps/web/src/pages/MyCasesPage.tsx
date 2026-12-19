import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Case } from '@raahi/contracts';
import { api, ApiClientError } from '../api/client.ts';
import {
  formatDurationMinutes,
  formatGroupBreakdown,
  formatGroupTitle,
  statusBadgeMeta,
} from '../utils/format.ts';

function volunteerStatusSummary(c: Case): string {
  switch (c.status) {
    case 'OPEN':
      return 'Submitted · Waiting for coordinator to select a shelter';
    case 'PENDING':
      return `Waiting for Shelter ${c.shelterId} to reply. No spaces reserved yet.`;
    case 'HELD':
      return `Shelter ${c.shelterId} confirmed spaces · Coordinator will confirm departure`;
    case 'EN_ROUTE':
      return `In transit to Shelter ${c.shelterId} · Waiting for arrival confirmation`;
    case 'REVIEW':
      return 'Hold changed · Coordinator will contact you with next step';
    case 'ADMITTED':
      return `Arrived and admitted at Shelter ${c.shelterId}`;
    case 'CANCELLED':
      return 'Case closed';
  }
}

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
    <div style={{ maxWidth: 820, margin: '0 auto' }} className="stack-md">
      <div className="row-between">
        <div>
          <h1 className="page-title">My reported cases</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Track progress for groups you submitted tonight.
          </p>
        </div>
        <Link to="/report" className="btn btn-primary" aria-disabled={offline}>
          New request
        </Link>
      </div>

      {error && (
        <div className="banner banner-red" role="alert">
          {error}
        </div>
      )}

      <section className="panel stack-md">
        {loading && <p className="muted">Loading your cases...</p>}
        {!loading && cases.length === 0 && (
          <div className="panel-subtle">
            <strong>No cases reported yet</strong>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Use &ldquo;New request&rdquo; when you meet a group seeking shelter tonight.
            </p>
          </div>
        )}

        <div className="stack-sm">
          {cases.map((c) => {
            const meta = statusBadgeMeta(c.status);
            return (
              <Link
                key={c.id}
                to={`/cases/${c.id}`}
                className="queue-row"
                style={{ textDecoration: 'none', color: 'inherit' }}
              >
                <div className="stack-xs">
                  <div className="row-gap">
                    <strong>{formatGroupTitle(c)}</strong>
                    <span className="meta-sm tabular">Ref {c.id}</span>
                  </div>
                  <div className="muted tabular">
                    {formatGroupBreakdown(c)} · Open for {formatDurationMinutes(c.consentAt, nowMs)}
                  </div>
                  <div style={{ fontSize: '0.875rem', fontWeight: 500 }}>
                    {volunteerStatusSummary(c)}
                  </div>
                </div>
                <span className={meta.cls}>
                  <span aria-hidden="true">{meta.icon}</span>
                  <span>{meta.label}</span>
                </span>
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
