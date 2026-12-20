import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  CancelReasonCode,
  Candidate,
  Case,
  CaseEvent,
  Role,
  SuggestResponse,
  WithdrawReasonCode,
} from '@raahi/contracts';
import { api, ApiClientError, newIdempotencyKey } from '../api/client.ts';
import {
  formatAge,
  formatCountdown,
  formatDistance,
  formatDurationMinutes,
  formatEventSummary,
  formatGroupBreakdown,
  formatGroupTitle,
  formatIstTime,
  getSitePublishableAvailability,
  reasonLabel,
  statusBadgeMeta,
} from '../utils/format.ts';

function ProgressTracker({ status }: { status: Case['status'] }) {
  const steps = [
    { key: 'OPEN', label: 'Submitted' },
    { key: 'PENDING', label: 'Requested' },
    { key: 'HELD', label: 'Spaces held' },
    { key: 'EN_ROUTE', label: 'In transit' },
    { key: 'ADMITTED', label: 'Arrived' },
  ];
  const order = ['OPEN', 'PENDING', 'HELD', 'EN_ROUTE', 'ADMITTED'];
  const currentIdx = order.indexOf(status);

  return (
    <div className="progress-steps" aria-label="Case progress">
      {steps.map((s, idx) => {
        let cls = 'progress-step';
        if (status === 'REVIEW' && s.key === 'OPEN') {
          cls += ' alert';
        } else if (status === 'CANCELLED') {
          cls += '';
        } else if (idx < currentIdx || status === 'ADMITTED') {
          cls += ' done';
        } else if (idx === currentIdx) {
          cls += ' current';
        }
        return (
          <span key={s.key} className={cls}>
            {s.label}
          </span>
        );
      })}
      {status === 'REVIEW' && <span className="progress-step alert">Review required</span>}
      {status === 'CANCELLED' && <span className="progress-step">Closed</span>}
    </div>
  );
}

export function CaseDetailPage({
  role,
  offline,
  onSync,
  onAnnounce,
}: {
  role: Role;
  offline: boolean;
  onSync: () => void;
  onAnnounce: (msg: string) => void;
}) {
  const { id } = useParams<{ id: string }>();
  const [tab, setTab] = useState<'candidates' | 'activity'>(
    role === 'COORDINATOR' ? 'candidates' : 'activity'
  );
  const [caseData, setCaseData] = useState<Case | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [events, setEvents] = useState<CaseEvent[]>([]);
  const [suggestion, setSuggestion] = useState<SuggestResponse | null>(null);
  const [suggestBusy, setSuggestBusy] = useState(false);

  const [withdrawReason, setWithdrawReason] = useState<WithdrawReasonCode | ''>('');
  const [consentRechecked, setConsentRechecked] = useState(false);
  const [destinationConfirmed, setDestinationConfirmed] = useState(false);
  const [contactConfirmed, setContactConfirmed] = useState(false);
  const [nextStepAgreed, setNextStepAgreed] = useState(false);

  // Secondary cancellation flow with blank required reason & confirmation
  const [showCancelFlow, setShowCancelFlow] = useState(false);
  const [cancelReason, setCancelReason] = useState<CancelReasonCode | ''>('');
  const [followUpConfirmed, setFollowUpConfirmed] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const statusRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const c = await api.getCase(id);
      setCaseData(c);
      const evRes = await api.getEvents(id);
      setEvents(evRes.items);
      if (role === 'COORDINATOR') {
        const candRes = await api.getCandidates(id);
        setCandidates(candRes.items);
      }
      setError(null);
      onSync();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Confirmation unavailable. Check status before trying again.'
      );
    }
  }, [id, role, onSync]);

  useEffect(() => {
    load();
    const pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 5000);
    const tickTimer = setInterval(() => setNowMs(Date.now()), 1000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(pollTimer);
      clearInterval(tickTimer);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  async function runAction(label: string, fn: (key: string) => Promise<void>) {
    const key = newIdempotencyKey();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn(key);
      setNotice(label);
      onAnnounce(label);
      setSuggestion(null);
      setWithdrawReason('');
      setShowCancelFlow(false);
      setCancelReason('');
      await load();
      statusRef.current?.focus();
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        setError("Another team updated this shelter. We've refreshed the available spaces.");
      } else if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Confirmation unavailable. Check status before trying again.');
      }
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function handleSuggest() {
    if (!caseData) return;
    setSuggestBusy(true);
    try {
      const res = await api.suggest(caseData.id, caseData.version);
      setSuggestion(res);
    } catch {
      setSuggestion({
        siteId: null,
        caseVersion: caseData.version,
        reasons: ['MANUAL_MODE'],
        provider: 'manual',
        modelId: null,
        fallback: true,
        fallbackReason: 'REQUEST_FAILED',
      });
    } finally {
      setSuggestBusy(false);
    }
  }

  if (!caseData) {
    return (
      <section className="panel">
        <p className="muted">{error ?? 'Loading case details...'}</p>
      </section>
    );
  }

  const totalPeople = caseData.adults + caseData.children;
  const meta = statusBadgeMeta(caseData.status);
  const lastRevoke = [...events].reverse().find((e) => e.action === 'revoke');
  const pendingSince = caseData.requestedAt ?? caseData.updatedAt;
  const isOverdue =
    caseData.status === 'PENDING' && nowMs - Date.parse(pendingSince) >= 5 * 60_000;

  const siteLabels: Record<string, string> = {};
  for (const c of candidates) {
    siteLabels[c.site.id] = c.site.label;
  }

  const targetCandidate = caseData.shelterId
    ? candidates.find((c) => c.site.id === caseData.shelterId) ?? null
    : null;
  const targetSiteName = targetCandidate?.site.label ?? (caseData.shelterId ? `Shelter ${caseData.shelterId}` : 'shelter');

  const requestableCandidates = candidates.filter((c) => c.reason === 'REQUESTABLE');
  const bestCandidate = requestableCandidates[0] ?? null;
  const hasRequestableOrUnverified = candidates.some(
    (c) => c.reason === 'REQUESTABLE' || c.reason === 'UNVERIFIED'
  );

  const canVolunteerCancel =
    role === 'VOLUNTEER' && ['OPEN', 'PENDING', 'HELD'].includes(caseData.status);
  const canCoordinatorCancel =
    role === 'COORDINATOR' && !['ADMITTED', 'CANCELLED'].includes(caseData.status);

  const revokedBeforeAdmission = events.some((e) => e.action === 'revoke');

  return (
    <div className="stack-md">
      <div className="row-between">
        <Link to={role === 'COORDINATOR' ? '/desk' : '/my-cases'} className="muted">
          ← Back to {role === 'COORDINATOR' ? 'coordinator desk' : 'my cases'}
        </Link>
        <span className="meta-sm tabular">
          Ref {caseData.id} · Updated {formatIstTime(caseData.updatedAt)} IST
        </span>
      </div>

      {error && (
        <div className="banner banner-red" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="banner banner-teal" role="status">
          {notice}
        </div>
      )}

      <div className="case-grid">
        <div className="stack-md">
          {/* Case Summary & Next-Action Panel */}
          <section className="panel stack-md" ref={statusRef} tabIndex={-1}>
            <div className="row-between">
              <div>
                <h1 className="page-title">{formatGroupTitle(caseData)}</h1>
                <p className="muted tabular" style={{ margin: '4px 0 0' }}>
                  {formatGroupBreakdown(caseData)} ·{' '}
                  {caseData.stepFree ? 'Step-free required' : 'Standard access OK'} · Open for{' '}
                  {formatDurationMinutes(caseData.consentAt, nowMs)}
                </p>
              </div>
              <span className={meta.cls}>
                <span aria-hidden="true">{meta.icon}</span>
                <span>{meta.label}</span>
              </span>
            </div>

            <ProgressTracker status={caseData.status} />

            {/* OPEN state */}
            {caseData.status === 'OPEN' && lastRevoke && (
              <div className="banner banner-amber stack-xs" role="alert">
                <strong>
                  {lastRevoke.shelterId ? siteLabels[lastRevoke.shelterId] ?? `Shelter ${lastRevoke.shelterId}` : 'Previous shelter'} withdrew its confirmation.
                </strong>
                <div>
                  All {totalPeople} {totalPeople === 1 ? 'space was' : 'spaces were'} released and that
                  shelter is paused for review. Select an alternative below.
                </div>
              </div>
            )}

            {caseData.status === 'OPEN' && role === 'COORDINATOR' && bestCandidate && (
              <div className="panel-subtle stack-sm" style={{ borderColor: 'var(--teal)' }}>
                <div className="row-between">
                  <div>
                    <div className="meta-sm" style={{ color: 'var(--teal)', fontWeight: 700 }}>
                      RECOMMENDED MATCH · WHY {bestCandidate.site.label.toUpperCase()}?
                    </div>
                    <strong style={{ fontSize: '1.0625rem' }}>{bestCandidate.site.label}</strong> ·{' '}
                    <span className="tabular">{formatDistance(bestCandidate.site.distanceM)}</span>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={offline || busy}
                    onClick={() =>
                      runAction(`Requested ${bestCandidate.site.label}.`, async (key) => {
                        await api.requestCase(
                          caseData.id,
                          { caseVersion: caseData.version, siteId: bestCandidate.site.id },
                          key
                        );
                      })
                    }
                  >
                    Request {totalPeople} {totalPeople === 1 ? 'space' : 'spaces'}
                  </button>
                </div>
                <div className="muted tabular">
                  {getSitePublishableAvailability(bestCandidate.site, nowMs).text} · Reported{' '}
                  {formatAge(bestCandidate.site.reportedAt, nowMs)} ·{' '}
                  {bestCandidate.site.family ? 'Accepts families' : 'Adults only'} ·{' '}
                  {bestCandidate.site.stepFree ? 'Step-free access' : 'Stairs'}
                </div>
              </div>
            )}

            {caseData.status === 'OPEN' && role === 'VOLUNTEER' && (
              <div className="panel-subtle">
                <strong>Waiting for coordinator</strong>
                <p className="muted" style={{ margin: '4px 0 0' }}>
                  Your request is in the coordinator queue. No spaces are reserved yet.
                </p>
              </div>
            )}

            {/* PENDING state */}
            {caseData.status === 'PENDING' && (
              <div className="banner banner-amber stack-sm">
                {role === 'VOLUNTEER' ? (
                  <>
                    <strong>Waiting for {targetSiteName} to reply. No spaces reserved yet.</strong>
                    <div className="tabular">
                      Awaiting reply for {formatDurationMinutes(pendingSince, nowMs)} · Next
                      responsible: Shelter operator at {targetSiteName}.
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <strong>Awaiting reply from {targetSiteName}</strong> · Awaiting reply for{' '}
                      <span className="tabular">{formatDurationMinutes(pendingSince, nowMs)}</span>
                      {isOverdue ? ' · Overdue (>5 min)' : ''}
                    </div>
                    {targetCandidate && (
                      <div className="tabular" style={{ fontSize: '0.875rem' }}>
                        {targetCandidate.reason === 'UNVERIFIED'
                          ? `Verification requested — ${targetSiteName}'s last report is ${formatAge(
                              targetCandidate.site.reportedAt,
                              nowMs
                            )}.`
                          : `Report age: ${formatAge(targetCandidate.site.reportedAt, nowMs)} · Operator at ${targetSiteName} must confirm or decline.`}
                      </div>
                    )}
                    <div className="row-gap" style={{ marginTop: 4 }}>
                      <select
                        aria-label="Withdraw reason"
                        className="select"
                        style={{ width: 'auto', minWidth: 220 }}
                        value={withdrawReason}
                        onChange={(e) => setWithdrawReason(e.target.value as WithdrawReasonCode | '')}
                      >
                        <option value="">Select reason to withdraw...</option>
                        <option value="TIMEOUT">Operator did not reply in time</option>
                        <option value="CHANGE">Switch to another shelter</option>
                      </select>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={offline || busy || !withdrawReason}
                        onClick={() =>
                          runAction('Request withdrawn; case reopened.', async (key) => {
                            await api.withdrawCase(
                              caseData.id,
                              {
                                caseVersion: caseData.version,
                                reasonCode: withdrawReason as WithdrawReasonCode,
                              },
                              key
                            );
                          })
                        }
                      >
                        Withdraw request
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* HELD state */}
            {caseData.status === 'HELD' && (
              <div className="banner banner-teal stack-sm">
                <div className="row-between">
                  <span>
                    <strong>
                      {totalPeople} {totalPeople === 1 ? 'space' : 'spaces'} held at {targetSiteName}
                    </strong>{' '}
                    <span className="meta-sm tabular">(Ref {caseData.holdId})</span>
                  </span>
                  <strong className="tabular">
                    Expires in {formatCountdown(caseData.expiresAt, nowMs)} (
                    {formatIstTime(caseData.expiresAt)} IST)
                  </strong>
                </div>
                {role === 'COORDINATOR' && caseData.holdId && (
                  <div className="stack-xs">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={consentRechecked}
                        onChange={(e) => setConsentRechecked(e.target.checked)}
                      />
                      <span>Group consent rechecked before departure</span>
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={destinationConfirmed}
                        onChange={(e) => setDestinationConfirmed(e.target.checked)}
                      />
                      <span>Destination {targetSiteName} confirmed</span>
                    </label>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={offline || busy || !consentRechecked || !destinationConfirmed}
                        onClick={() =>
                          runAction('Departure recorded; awaiting shelter arrival.', async (key) => {
                            await api.departCase(
                              caseData.id,
                              {
                                caseVersion: caseData.version,
                                holdId: caseData.holdId!,
                                consentRechecked: true,
                                destinationConfirmed: true,
                              },
                              key
                            );
                          })
                        }
                      >
                        Record departure
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* EN_ROUTE state */}
            {caseData.status === 'EN_ROUTE' && (
              <div className="banner banner-teal stack-xs">
                <strong>In transit to {targetSiteName}</strong>
                <div>
                  Arrival pending operator confirmation (no automatic arrival).
                  {caseData.followUpAt
                    ? ` Follow-up due by ${formatIstTime(caseData.followUpAt)} IST.`
                    : ''}
                </div>
              </div>
            )}

            {/* REVIEW state */}
            {caseData.status === 'REVIEW' && (
              <div className="banner banner-red stack-sm" role="alert">
                <div>
                  <strong>Urgent: hold revoked en route.</strong> Further shelter requests are
                  blocked until coordinator confirms human contact with the outreach team.
                </div>
                {role === 'COORDINATOR' && (
                  <div className="stack-xs">
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={contactConfirmed}
                        onChange={(e) => setContactConfirmed(e.target.checked)}
                      />
                      <span>Human contact confirmed with volunteer/group</span>
                    </label>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={nextStepAgreed}
                        onChange={(e) => setNextStepAgreed(e.target.checked)}
                      />
                      <span>Next step agreed before rematching</span>
                    </label>
                    <div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={offline || busy || !contactConfirmed || !nextStepAgreed}
                        onClick={() =>
                          runAction('Review acknowledged; case reopened.', async (key) => {
                            await api.acknowledgeCase(
                              caseData.id,
                              {
                                caseVersion: caseData.version,
                                contactConfirmed: true,
                                nextStepAgreed: true,
                              },
                              key
                            );
                          })
                        }
                      >
                        Acknowledge & reopen
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* ADMITTED state */}
            {caseData.status === 'ADMITTED' && (
              <div className="banner banner-teal stack-xs">
                <strong>
                  Arrival confirmed at {targetSiteName} · {totalPeople}{' '}
                  {totalPeople === 1 ? 'person' : 'people'} admitted
                </strong>
                <div className="tabular">
                  Confirmed by receiving operator at {formatIstTime(caseData.updatedAt)} IST.
                  {revokedBeforeAdmission
                    ? ' Recovered after an earlier shelter withdrawal.'
                    : ''}
                </div>
              </div>
            )}
          </section>

          {/* Candidates & Activity Tabs */}
          <section className="panel">
            <div className="tabs" role="tablist">
              {role === 'COORDINATOR' && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'candidates'}
                  className={`tab-btn ${tab === 'candidates' ? 'active' : ''}`}
                  onClick={() => setTab('candidates')}
                >
                  Shelters ({candidates.length})
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'activity'}
                className={`tab-btn ${tab === 'activity' ? 'active' : ''}`}
                onClick={() => setTab('activity')}
              >
                Timeline ({events.length})
              </button>
            </div>

            {tab === 'candidates' && role === 'COORDINATOR' && (
              <div className="stack-md">
                <div className="row-between">
                  <span className="muted">
                    Ranked: Verified & suitable → Outdated report → Excluded
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={suggestBusy || offline}
                    onClick={handleSuggest}
                  >
                    {suggestBusy ? 'Checking...' : 'Assistant check'}
                  </button>
                </div>

                {suggestion && suggestion.caseVersion === caseData.version && (
                  <div
                    className={`banner ${suggestion.fallback ? 'banner-amber' : 'banner-teal'} stack-xs`}
                  >
                    <div className="row-between">
                      <strong>
                        {suggestion.siteId
                          ? `Assistant suggests ${siteLabels[suggestion.siteId] ?? `Shelter ${suggestion.siteId}`} (${suggestion.reasons.join(', ')})`
                          : suggestion.fallback
                            ? `Fallback active (${suggestion.fallbackReason ?? suggestion.reasons.join(', ')})`
                            : `Manual mode (${suggestion.reasons.join(', ')})`}
                      </strong>
                      <span className="meta-sm tabular">
                        {suggestion.provider ?? 'manual'}
                        {suggestion.modelId ? ` · ${suggestion.modelId}` : ''}
                        {suggestion.latencyMs !== undefined ? ` · ${suggestion.latencyMs}ms` : ''}
                        {suggestion.cached ? ' · cached' : ''}
                      </span>
                    </div>
                    {suggestion.explanation && (
                      <div className="muted" style={{ fontSize: '0.875rem' }}>
                        {suggestion.explanation}
                      </div>
                    )}
                    <details style={{ fontSize: '0.8125rem' }}>
                      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                        Agent observability details ({suggestion.toolCalls?.length ?? 0} tool calls ·{' '}
                        {suggestion.candidatesEvaluated ?? candidates.length} candidates evaluated)
                      </summary>
                      <div className="stack-xs" style={{ marginTop: 8 }}>
                        <div className="tabular">
                          <strong>Provider:</strong> {suggestion.provider ?? 'manual'} ·{' '}
                          <strong>Orchestrator:</strong> {suggestion.orchestrator ?? 'deterministic'} ·{' '}
                          <strong>Model:</strong> {suggestion.modelId ?? 'none'}
                        </div>
                        <div className="tabular">
                          <strong>Evaluated at:</strong>{' '}
                          {suggestion.evaluatedAt ? `${formatIstTime(suggestion.evaluatedAt)} IST` : '—'} ·{' '}
                          <strong>Latency:</strong> {suggestion.latencyMs ?? 0} ms ·{' '}
                          <strong>Candidates:</strong>{' '}
                          {suggestion.candidatesEvaluated ?? candidates.length} ·{' '}
                          <strong>Fallback:</strong>{' '}
                          {suggestion.fallback
                            ? `Yes (${suggestion.fallbackReason ?? 'UNKNOWN'})`
                            : 'No'}
                        </div>
                        {suggestion.toolCalls && suggestion.toolCalls.length > 0 && (
                          <div>
                            <strong>Tool calls executed:</strong>
                            <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                              {suggestion.toolCalls.map((tc, i) => (
                                <li key={`${tc.toolName}-${i}`} className="tabular">
                                  <code>{tc.toolName}()</code> ({tc.durationMs}ms) — {tc.summary}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {suggestion.exclusions && suggestion.exclusions.length > 0 && (
                          <div>
                            <strong>Excluded / unverified shelters:</strong>
                            <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                              {suggestion.exclusions.map((ex) => (
                                <li key={ex.siteId}>
                                  {ex.label}: {reasonLabel(ex.reason)} ({ex.reason})
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    </details>
                  </div>
                )}

                {caseData.status === 'OPEN' && !hasRequestableOrUnverified && (
                  <div className="banner banner-amber">
                    No confirmed option. Keep this case open and contact your coordinator lead.
                  </div>
                )}

                {candidates.map(({ site, reason }) => {
                  const avail = getSitePublishableAvailability(site, nowMs);
                  const isRequestable = reason === 'REQUESTABLE';
                  const isUnverified = reason === 'UNVERIFIED';
                  const isCurrentTarget =
                    caseData.status === 'PENDING' && caseData.shelterId === site.id;
                  const canRequest =
                    caseData.status === 'OPEN' && (isRequestable || isUnverified);

                  return (
                    <div
                      key={site.id}
                      className="panel-subtle stack-xs"
                      style={{
                        borderColor: isCurrentTarget
                          ? 'var(--amber-border)'
                          : isRequestable && caseData.status === 'OPEN'
                            ? 'var(--teal)'
                            : 'var(--border)',
                        background: 'var(--bg-panel)',
                      }}
                    >
                      <div className="row-between">
                        <div>
                          <strong>{site.label}</strong> ·{' '}
                          <span className="tabular">{formatDistance(site.distanceM)}</span>
                        </div>
                        <span
                          className={
                            isRequestable
                              ? 'badge badge-teal'
                              : isUnverified || !avail.fresh
                                ? 'badge badge-amber'
                                : 'badge badge-red'
                          }
                        >
                          {reasonLabel(reason)}
                        </span>
                      </div>

                      <div className="muted tabular">
                        {avail.text} · Reported {formatAge(site.reportedAt, nowMs)} ·{' '}
                        {site.family ? 'Accepts families' : 'Adults only'} ·{' '}
                        {site.stepFree ? 'Step-free' : 'Stairs'}
                      </div>

                      {caseData.status === 'PENDING' && isRequestable && !isCurrentTarget && (
                        <div className="meta-sm" style={{ color: 'var(--amber)' }}>
                          To request {site.label}, first withdraw the active request to{' '}
                          {targetSiteName}.
                        </div>
                      )}

                      <div>
                        {canRequest ? (
                          <button
                            type="button"
                            className={isRequestable ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                            disabled={offline || busy}
                            onClick={() =>
                              runAction(`Requested ${site.label}.`, async (key) => {
                                await api.requestCase(
                                  caseData.id,
                                  { caseVersion: caseData.version, siteId: site.id },
                                  key
                                );
                              })
                            }
                          >
                            {isRequestable
                              ? `Request ${totalPeople} ${totalPeople === 1 ? 'space' : 'spaces'}`
                              : 'Ask to verify'}
                          </button>
                        ) : (
                          <span className="meta-sm">
                            {isCurrentTarget
                              ? 'Current pending request'
                              : caseData.status !== 'OPEN'
                                ? `Case is ${statusBadgeMeta(caseData.status).label.toLowerCase()}`
                                : reasonLabel(reason)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {tab === 'activity' && (
              <div className="stack-sm">
                {events.map((ev, idx) => {
                  const summary = formatEventSummary(ev, totalPeople, siteLabels);
                  return (
                    <div
                      key={`${ev.at}-${idx}`}
                      style={{
                        borderBottom: '1px solid var(--border)',
                        paddingBottom: 10,
                      }}
                    >
                      <div className="row-between">
                        <strong>{summary.title}</strong>
                        <span className="meta-sm tabular">{formatIstTime(ev.at)} IST</span>
                      </div>
                      {summary.detail && <div className="muted">{summary.detail}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        {/* Right Rail: Secondary Controls */}
        <aside className="panel stack-md">
          <h2 className="section-title">Case details</h2>
          <div className="stack-xs muted tabular">
            <div>Reference: {caseData.id}</div>
            <div>Consent recorded: {formatIstTime(caseData.consentAt)} IST</div>
            <div>Last update: {formatIstTime(caseData.updatedAt)} IST</div>
          </div>

          {(canVolunteerCancel || canCoordinatorCancel) && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 14 }} className="stack-sm">
              {!showCancelFlow ? (
                <button
                  type="button"
                  className="btn btn-danger-outline btn-sm"
                  onClick={() => setShowCancelFlow(true)}
                >
                  Close or cancel case
                </button>
              ) : (
                <div className="panel-subtle stack-sm" style={{ borderColor: 'var(--red-border)' }}>
                  <strong style={{ color: 'var(--red)' }}>Close or cancel this case</strong>
                  <p className="meta-sm" style={{ margin: 0 }}>
                    {caseData.status === 'HELD' || caseData.status === 'EN_ROUTE'
                      ? `This will permanently close the case and release ${totalPeople} held ${
                          totalPeople === 1 ? 'space' : 'spaces'
                        } at ${targetSiteName}.`
                      : 'This will permanently close the case and remove it from the active queue.'}
                  </p>
                  <div className="field">
                    <label htmlFor="cancel-reason">Reason (required)</label>
                    <select
                      id="cancel-reason"
                      className="select"
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value as CancelReasonCode | '')}
                    >
                      <option value="">Select a reason...</option>
                      <option value="CONSENT_WITHDRAWN">Group withdrew consent</option>
                      <option value="OTHER_SUPPORT">Found other support</option>
                      <option value="DECLINED">Group declined shelter</option>
                    </select>
                  </div>
                  {(caseData.status === 'EN_ROUTE' || caseData.status === 'REVIEW') && (
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={followUpConfirmed}
                        onChange={(e) => setFollowUpConfirmed(e.target.checked)}
                      />
                      <span>Human follow-up confirmed</span>
                    </label>
                  )}
                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setShowCancelFlow(false);
                        setCancelReason('');
                        setFollowUpConfirmed(false);
                      }}
                    >
                      Keep case open
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={
                        offline ||
                        busy ||
                        !cancelReason ||
                        ((caseData.status === 'EN_ROUTE' || caseData.status === 'REVIEW') &&
                          !followUpConfirmed)
                      }
                      onClick={() =>
                        runAction('Case closed.', async (key) => {
                          await api.cancelCase(
                            caseData.id,
                            {
                              caseVersion: caseData.version,
                              reasonCode: cancelReason as CancelReasonCode,
                              followUpConfirmed,
                            },
                            key
                          );
                        })
                      }
                    >
                      Confirm close
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
