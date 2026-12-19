import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Case } from '@raahi/contracts';
import { api, ApiClientError } from '../api/client.ts';
import { formatAge, statusBadgeMeta } from '../utils/format.ts';

function isOverduePending(c: Case, nowMs: number): boolean {
  if (c.status !== 'PENDING') return false;
  return nowMs - Date.parse(c.updatedAt) >= 5 * 60_000;
}

function sortPriority(c: Case, nowMs: number): number {
  if (c.status === 'REVIEW') return 0;
  if (isOverduePending(c, nowMs)) return 1;
  if (c.status === 'OPEN') return 2;
  if (c.status === 'HELD') return 3;
  if (c.status === 'PENDING') return 4;
  if (c.status === 'EN_ROUTE') return 5;
  return 6;
}

export function DeskPage({ onSync }: { onSync: () => void }) {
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
          onSync();
        }
      } catch (err) {
        if (active) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to reach coordinator desk.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 5000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [onSync]);

  const nowMs = Date.now();
  const sorted = useMemo(
    () =>
      [...cases].sort((a, b) => {
        const diff = sortPriority(a, nowMs) - sortPriority(b, nowMs);
        if (diff !== 0) return diff;
        return Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
      }),
    [cases, nowMs]
  );

  const needsAttention = cases.filter(
    (c) => c.status === 'REVIEW' || c.status === 'OPEN' || isOverduePending(c, nowMs)
  ).length;
  const awaitingShelter = cases.filter((c) => c.status === 'PENDING').length;
  const inTransit = cases.filter((c) => c.status === 'EN_ROUTE').length;

  return (
    <div className="stack-md">
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-value tabular">{needsAttention}</div>
          <div className="kpi-label">Needs attention</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-value tabular">{awaitingShelter}</div>
          <div className="kpi-label">Awaiting shelter</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-value tabular">{inTransit}</div>
          <div className="kpi-label">In transit</div>
        </div>
      </div>

      <section className="panel stack-md">
        <div className="row-between">
          <h1 style={{ margin: 0, fontSize: '1.375rem' }}>Coordination queue</h1>
          <span className="muted">Sorted: Review · Overdue · Oldest open</span>
        </div>

        {error && <div className="banner banner-red">{error}</div>}
        {loading && <p className="muted">Loading cases...</p>}
        {!loading && sorted.length === 0 && (
          <p className="muted">No open requests</p>
        )}

        <div className="stack-sm">
          {sorted.map((c) => {
            const meta = statusBadgeMeta(c.status);
            const overdue = isOverduePending(c, nowMs);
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
                  background: c.status === 'REVIEW' ? 'var(--red-bg)' : 'var(--bg-panel)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }} className="tabular">
                    {c.id} · {c.zone} · {c.adults + c.children} people ({c.adults}A, {c.children}C)
                    {c.stepFree ? ' · Step-free' : ''}
                  </div>
                  <div className="muted">
                    Age: {formatAge(c.updatedAt, nowMs)}
                    {c.shelterId ? ` · Target: Shelter ${c.shelterId}` : ''}
                    {overdue ? ' · Overdue (>5 min)' : ''}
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
    </div>
  );
}
