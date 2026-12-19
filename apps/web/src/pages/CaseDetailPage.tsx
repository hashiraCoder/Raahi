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
  formatIstTime,
  reasonLabel,
  statusBadgeMeta,
} from '../utils/format.ts';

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

  const [withdrawReason, setWithdrawReason] = useState<WithdrawReasonCode>('CHANGE');
  const [consentRechecked, setConsentRechecked] = useState(false);
  const [destinationConfirmed, setDestinationConfirmed] = useState(false);
  const [contactConfirmed, setContactConfirmed] = useState(false);
  const [nextStepAgreed, setNextStepAgreed] = useState(false);
  const [cancelReason, setCancelReason] = useState<CancelReasonCode>('CONSENT_WITHDRAWN');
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
  const isOverdue =
    caseData.status === 'PENDING' && nowMs - Date.parse(caseData.updatedAt) >= 5 * 60_000;
  const hasRequestable = candidates.some(
    (c) => c.reason === 'REQUESTABLE' || c.reason === 'UNVERIFIED'
  );
  const canVolunteerCancel =
    role === 'VOLUNTEER' && ['OPEN', 'PENDING', 'HELD'].includes(caseData.status);
  const canCoordinatorCancel =
    role === 'COORDINATOR' && !['ADMITTED', 'CANCELLED'].includes(caseData.status);

  return (
    <div className="stack-md">
      <div>
        <Link to={role === 'COORDINATOR' ? '/desk' : '/my-cases'} className="muted">
          ← Back to list
        </Link>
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
          <section className="panel stack-md" ref={statusRef} tabIndex={-1}>
            <div className="row-between">
              <div>
                <h1 style={{ margin: 0, fontSize: '1.375rem' }} className="tabular">
                  Case {caseData.id} · {totalPeople} people
                </h1>
                <p className="muted" style={{ marginTop: 4 }}>
                  {caseData.zone} · {caseData.adults} adults, {caseData.children} children ·{' '}
                  {caseData.stepFree ? 'Step-free required' : 'Standard access'} · Consent{' '}
                  {formatIstTime(caseData.consentAt)} IST
                </p>
              </div>
              <span className={meta.cls}>
                <span>{meta.icon}</span>
                <span>{meta.label}</span>
              </span>
            </div>

            {lastRevoke && caseData.status === 'OPEN' && (
              <div className="banner banner-amber" role="alert">
                Previous hold was revoked ({lastRevoke.reasonCode ?? 'FACILITY_ISSUE'}). Select an
                alternative shelter below.
              </div>
            )}

            {caseData.status === 'REVIEW' && (
              <div className="banner banner-red stack-sm" role="alert">
                <div>
                  <strong>Urgent: hold revoked en route.</strong> Further shelter requests are
                  blocked until coordinator confirms human contact with the outreach team.
                </div>
                {role === 'COORDINATOR' && (
                  <div className="stack-sm">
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
                )}
              </div>
            )}

            {caseData.status === 'PENDING' && (
              <div className="banner banner-amber stack-sm">
                <div>
                  Awaiting confirmation from <strong>Shelter {caseData.shelterId}</strong> · Waiting{' '}
                  {formatAge(caseData.updatedAt, nowMs)}
                  {isOverdue ? ' · Overdue (>5 min)' : ''}
                </div>
                {role === 'COORDINATOR' && (
                  <div className="row-gap">
                    <select
                      aria-label="Withdraw reason"
                      className="select"
                      style={{ width: 'auto' }}
                      value={withdrawReason}
                      onChange={(e) => setWithdrawReason(e.target.value as WithdrawReasonCode)}
                    >
                      <option value="CHANGE">Change destination</option>
                      <option value="TIMEOUT">Operator timeout</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={offline || busy}
                      onClick={() =>
                        runAction('Request withdrawn; case reopened.', async (key) => {
                          await api.withdrawCase(
                            caseData.id,
                            { caseVersion: caseData.version, reasonCode: withdrawReason },
                            key
                          );
                        })
                      }
                    >
                      Withdraw request
                    </button>
                  </div>
                )}
              </div>
            )}

            {caseData.status === 'HELD' && (
              <div className="banner banner-teal stack-sm">
                <div className="row-between">
                  <span>
                    <strong>Space held at Shelter {caseData.shelterId}</strong> (Hold{' '}
                    {caseData.holdId})
                  </span>
                  <strong className="tabular">
                    Expires in {formatCountdown(caseData.expiresAt, nowMs)}
                  </strong>
                </div>
                {role === 'COORDINATOR' && caseData.holdId && (
                  <div className="stack-sm">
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
                      <span>Destination Shelter {caseData.shelterId} confirmed</span>
                    </label>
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
                )}
              </div>
            )}

            {caseData.status === 'EN_ROUTE' && (
              <div className="banner banner-teal">
                <strong>In transit to Shelter {caseData.shelterId}</strong> · Admission pending
                operator confirmation (no automatic arrival).
              </div>
            )}

            {caseData.status === 'ADMITTED' && (
              <div className="banner banner-teal">
                <strong>Admitted at Shelter {caseData.shelterId}</strong> · Confirmed by receiving
                operator at {formatIstTime(caseData.updatedAt)} IST.
              </div>
            )}
          </section>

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
                  Candidates ({candidates.length})
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'activity'}
                className={`tab-btn ${tab === 'activity' ? 'active' : ''}`}
                onClick={() => setTab('activity')}
              >
                Activity ({events.length})
              </button>
            </div>

            {tab === 'candidates' && role === 'COORDINATOR' && (
              <div className="stack-md">
                <div className="row-between">
                  <span className="muted">
                    Deterministic ranking: Requestable → Unverified → Excluded
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={suggestBusy || offline}
                    onClick={handleSuggest}
                  >
                    {suggestBusy ? 'Checking...' : 'Assistant check'}
                  </button>
                </div>

                {suggestion && (
                  <div className="banner banner-teal">
                    {suggestion.siteId
                      ? `Assistant suggests Shelter ${suggestion.siteId} (${suggestion.reasons.join(', ')})`
                      : `Manual mode / no automated pick (${suggestion.reasons.join(', ')})`}
                  </div>
                )}

                {caseData.status === 'OPEN' && !hasRequestable && (
                  <div className="banner banner-amber">
                    No confirmed option. Keep this case open and contact your coordinator lead.
                  </div>
                )}

                {candidates.map(({ site, reason }) => {
                  const free = site.capacity - site.occupied - site.reserved;
                  const isRequestable = reason === 'REQUESTABLE';
                  const isUnverified = reason === 'UNVERIFIED';
                  const canRequest =
                    caseData.status === 'OPEN' && (isRequestable || isUnverified);
                  return (
                    <div
                      key={site.id}
                      style={{
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                        padding: 14,
                      }}
                      className="stack-sm"
                    >
                      <div className="row-between">
                        <div>
                          <strong>{site.label}</strong> ·{' '}
                          <span className="tabular">{site.distanceM} m</span>
                        </div>
                        <span
                          className={
                            isRequestable
                              ? 'badge badge-teal'
                              : isUnverified
                                ? 'badge badge-amber'
                                : 'badge badge-red'
                          }
                        >
                          {reasonLabel(reason)}
                        </span>
                      </div>
                      <div className="muted tabular">
                        {isUnverified
                          ? `Availability: Unknown · check with operator (Reported ${formatAge(
                              site.reportedAt,
                              nowMs
                            )})`
                          : `Available: ${free} / ${site.capacity} · Reported ${formatAge(
                              site.reportedAt,
                              nowMs
                            )}`}{' '}
                        · {site.family ? 'Family OK' : 'Adults only'} ·{' '}
                        {site.stepFree ? 'Step-free' : 'Stairs'}
                      </div>
                      <div>
                        <button
                          type="button"
                          className={isRequestable ? 'btn btn-primary' : 'btn btn-secondary'}
                          disabled={offline || busy || !canRequest}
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
                            ? `Request ${totalPeople} spaces`
                            : isUnverified
                              ? 'Ask to verify'
                              : `Excluded (${reason})`}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {tab === 'activity' && (
              <div className="stack-sm">
                {events.map((ev, idx) => (
                  <div
                    key={`${ev.at}-${idx}`}
                    style={{
                      borderBottom: '1px solid var(--border)',
                      paddingBottom: 10,
                    }}
                  >
                    <div className="row-between">
                      <strong>
                        {ev.role} · {ev.action}
                        {ev.reasonCode ? ` (${ev.reasonCode})` : ''}
                      </strong>
                      <span className="muted tabular">{formatIstTime(ev.at)} IST</span>
                    </div>
                    <div className="muted">
                      {ev.from ?? 'none'} → {ev.to}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="panel stack-md">
          <h2 style={{ margin: 0, fontSize: '1.125rem' }}>Case controls</h2>
          <div className="muted tabular">
            Version {caseData.version} · Updated {formatIstTime(caseData.updatedAt)} IST
          </div>

          {(canVolunteerCancel || canCoordinatorCancel) && (
            <div className="stack-sm">
              <div className="field">
                <label htmlFor="cancel-reason">Close / cancel reason</label>
                <select
                  id="cancel-reason"
                  className="select"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value as CancelReasonCode)}
                >
                  <option value="CONSENT_WITHDRAWN">Consent withdrawn</option>
                  <option value="OTHER_SUPPORT">Found other support</option>
                  <option value="DECLINED">Group declined</option>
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
              <button
                type="button"
                className="btn btn-danger"
                disabled={
                  offline ||
                  busy ||
                  ((caseData.status === 'EN_ROUTE' || caseData.status === 'REVIEW') &&
                    !followUpConfirmed)
                }
                onClick={() =>
                  runAction('Case cancelled.', async (key) => {
                    await api.cancelCase(
                      caseData.id,
                      {
                        caseVersion: caseData.version,
                        reasonCode: cancelReason,
                        followUpConfirmed,
                      },
                      key
                    );
                  })
                }
              >
                Cancel case
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
