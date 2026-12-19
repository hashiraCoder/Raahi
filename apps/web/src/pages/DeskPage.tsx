import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Case, Site } from '@raahi/contracts';
import { api, ApiClientError } from '../api/client.ts';
import { ShelterNetworkDiagram } from '../components/ShelterNetworkDiagram.tsx';
import {
  formatDurationMinutes,
  formatGroupBreakdown,
  formatGroupTitle,
  formatIstDateTime,
  getSitePublishableAvailability,
  statusBadgeMeta,
} from '../utils/format.ts';

type QueueFilter = 'all' | 'attention' | 'awaiting' | 'transit';

function isOverduePending(c: Case, nowMs: number): boolean {
  if (c.status !== 'PENDING') return false;
  const pendingSince = c.requestedAt ?? c.updatedAt;
  return nowMs - Date.parse(pendingSince) >= 5 * 60_000;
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

function nextActionHint(c: Case, overdue: boolean): string {
  switch (c.status) {
    case 'REVIEW':
      return 'Confirm human follow-up before rematching';
    case 'OPEN':
      return 'Compare shelters and request space';
    case 'PENDING':
      return overdue
        ? `Overdue at Shelter ${c.shelterId} · withdraw or switch`
        : `Waiting for Shelter ${c.shelterId} operator`;
    case 'HELD':
      return `Recheck consent & record departure to Shelter ${c.shelterId}`;
    case 'EN_ROUTE':
      return `Awaiting arrival confirmation at Shelter ${c.shelterId}`;
    case 'ADMITTED':
      return `Admitted at Shelter ${c.shelterId}`;
    case 'CANCELLED':
      return 'Closed';
  }
}

export function DeskPage({ onSync }: { onSync: () => void }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialFilter = (searchParams.get('filter') as QueueFilter) || 'all';
  const [filter, setFilter] = useState<QueueFilter>(
    ['all', 'attention', 'awaiting', 'transit'].includes(initialFilter) ? initialFilter : 'all'
  );
  const [cases, setCases] = useState<Case[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [casesRes, sitesRes] = await Promise.all([api.listCases(), api.listSites()]);
        if (active) {
          setCases(casesRes.items);
          setSites(sitesRes.items);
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

  function updateFilter(next: QueueFilter) {
    setFilter(next);
    if (next === 'all') {
      setSearchParams({}, { replace: true });
    } else {
      setSearchParams({ filter: next }, { replace: true });
    }
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const sorted = useMemo(
    () =>
      [...cases].sort((a, b) => {
        const diff = sortPriority(a, nowMs) - sortPriority(b, nowMs);
        if (diff !== 0) return diff;
        return Date.parse(a.consentAt) - Date.parse(b.consentAt);
      }),
    [cases, nowMs]
  );

  const filtered = useMemo(() => {
    return sorted.filter((c) => {
      if (filter === 'attention') {
        return c.status === 'REVIEW' || c.status === 'OPEN' || isOverduePending(c, nowMs);
      }
      if (filter === 'awaiting') return c.status === 'PENDING';
      if (filter === 'transit') return c.status === 'EN_ROUTE';
      return true;
    });
  }, [sorted, filter, nowMs]);

  const attentionCount = cases.filter(
    (c) => c.status === 'REVIEW' || c.status === 'OPEN' || isOverduePending(c, nowMs)
  ).length;
  const awaitingCases = cases.filter((c) => c.status === 'PENDING');
  const awaitingPeople = awaitingCases.reduce((sum, c) => sum + c.adults + c.children, 0);
  const transitCases = cases.filter((c) => c.status === 'EN_ROUTE');

  // Count actual admissions only (never holds)
  const admittedCases = cases.filter((c) => c.status === 'ADMITTED');
  const admittedPeople = admittedCases.reduce((sum, c) => sum + c.adults + c.children, 0);

  // Verified free spaces only from fresh, accepting shelters
  let verifiedFreeSpaces = 0;
  let freshAcceptingCount = 0;
  let outdatedCount = 0;
  for (const s of sites) {
    const avail = getSitePublishableAvailability(s, nowMs);
    if (!avail.fresh) {
      outdatedCount += 1;
    } else if (s.accepting && avail.free !== null) {
      verifiedFreeSpaces += avail.free;
      freshAcceptingCount += 1;
    }
  }

  const summaryParts: string[] = [];
  if (attentionCount > 0) {
    summaryParts.push(`${attentionCount} ${attentionCount === 1 ? 'case needs' : 'cases need'} review`);
  }
  if (awaitingCases.length > 0) {
    summaryParts.push(`${awaitingCases.length} awaiting shelter reply`);
  }
  if (outdatedCount > 0) {
    summaryParts.push(
      `${outdatedCount} ${outdatedCount === 1 ? 'shelter report is' : 'shelter reports are'} outdated`
    );
  }
  const summaryText =
    summaryParts.length > 0
      ? summaryParts.join(' · ')
      : 'All active shelters verified · No open requests';

  const selectedCase =
    filtered.find((c) => c.id === selectedCaseId) ??
    filtered[0] ??
    sorted[0] ??
    null;

  return (
    <div className="stack-md">
      <div className="row-between">
        <div>
          <h1 className="page-title">Winter night outreach · Delhi</h1>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            {summaryText}
          </p>
        </div>
        <div className="meta-sm tabular">{formatIstDateTime(nowIso)} IST</div>
      </div>

      <div className="kpi-strip">
        <div className="kpi-card">
          <div className="kpi-value tabular">{attentionCount}</div>
          <div className="kpi-label">Needs attention</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-value tabular">{awaitingCases.length}</div>
          <div className="kpi-label">
            Awaiting shelter ({awaitingPeople} {awaitingPeople === 1 ? 'person' : 'people'})
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-value tabular">{admittedPeople}</div>
          <div className="kpi-label">
            Admitted tonight ({admittedCases.length} {admittedCases.length === 1 ? 'case' : 'cases'})
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-value tabular">{verifiedFreeSpaces}</div>
          <div className="kpi-label">
            Verified free ({freshAcceptingCount} fresh · {outdatedCount} outdated)
          </div>
        </div>
      </div>

      <div className="desk-grid">
        <section className="panel stack-md">
          <div className="row-between">
            <h2 className="section-title">Coordination queue</h2>
            <div className="row-gap" role="group" aria-label="Queue filters">
              <button
                type="button"
                className={`filter-chip ${filter === 'all' ? 'active' : ''}`}
                onClick={() => updateFilter('all')}
              >
                All ({cases.length})
              </button>
              <button
                type="button"
                className={`filter-chip ${filter === 'attention' ? 'active' : ''}`}
                onClick={() => updateFilter('attention')}
              >
                Needs attention ({attentionCount})
              </button>
              <button
                type="button"
                className={`filter-chip ${filter === 'awaiting' ? 'active' : ''}`}
                onClick={() => updateFilter('awaiting')}
              >
                Awaiting ({awaitingCases.length})
              </button>
              <button
                type="button"
                className={`filter-chip ${filter === 'transit' ? 'active' : ''}`}
                onClick={() => updateFilter('transit')}
              >
                In transit ({transitCases.length})
              </button>
            </div>
          </div>

          {error && (
            <div className="banner banner-red" role="alert">
              {error}
            </div>
          )}
          {loading && <p className="muted">Loading cases...</p>}
          {!loading && cases.length === 0 && (
            <div className="panel-subtle">
              <strong>No open requests</strong>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Waiting for an outreach volunteer to submit a consented group request.
              </p>
            </div>
          )}
          {!loading && cases.length > 0 && filtered.length === 0 && (
            <div className="panel-subtle">
              <strong>No matches for this filter</strong>
              <p className="muted" style={{ margin: '4px 0 0' }}>
                Try selecting &ldquo;All&rdquo; to see all {cases.length} active or completed cases.
              </p>
            </div>
          )}

          <div className="stack-sm">
            {filtered.map((c) => {
              const meta = statusBadgeMeta(c.status);
              const overdue = isOverduePending(c, nowMs);
              const isSelected = selectedCase?.id === c.id;
              const openAge = formatDurationMinutes(c.consentAt, nowMs);
              const pendingAge =
                c.status === 'PENDING'
                  ? formatDurationMinutes(c.requestedAt ?? c.updatedAt, nowMs)
                  : null;

              return (
                <div
                  key={c.id}
                  className={`queue-row ${isSelected ? 'selected' : ''} ${
                    c.status === 'REVIEW' ? 'review' : ''
                  }`}
                  onClick={() => setSelectedCaseId(c.id)}
                >
                  <div className="stack-xs" style={{ flex: '1 1 260px' }}>
                    <div className="row-gap">
                      <strong>{formatGroupTitle(c)}</strong>
                      <span className="meta-sm tabular">Ref {c.id}</span>
                    </div>
                    <div className="muted tabular">
                      {formatGroupBreakdown(c)}
                      {c.stepFree ? ' · Step-free required' : ''}
                    </div>
                    <div className="meta-sm tabular">
                      Open for {openAge}
                      {pendingAge ? ` · Awaiting reply for ${pendingAge}` : ''}
                      {overdue ? ' · Overdue (>5 min)' : ''}
                    </div>
                    <div style={{ fontSize: '0.8125rem', fontWeight: 500 }}>
                      Next: {nextActionHint(c, overdue)}
                    </div>
                  </div>
                  <div className="row-gap">
                    <span className={meta.cls}>
                      <span aria-hidden="true">{meta.icon}</span>
                      <span>{meta.label}</span>
                    </span>
                    <Link
                      to={`/cases/${c.id}`}
                      className="btn btn-secondary btn-sm"
                      onClick={(e) => e.stopPropagation()}
                    >
                      Open →
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <ShelterNetworkDiagram sites={sites} selectedCase={selectedCase} nowMs={nowMs} />
      </div>
    </div>
  );
}
