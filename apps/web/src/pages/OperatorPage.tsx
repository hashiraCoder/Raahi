import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Case, DeclineReasonCode, RevokeReasonCode, Site } from '@raahi/contracts';
import { api, ApiClientError, newIdempotencyKey } from '../api/client.ts';
import {
  formatAge,
  formatCountdown,
  formatDurationMinutes,
  formatGroupBreakdown,
  formatGroupTitle,
  formatIstTime,
  statusBadgeMeta,
} from '../utils/format.ts';

export function OperatorPage({
  offline,
  onSync,
  onAnnounce,
}: {
  offline: boolean;
  onSync: () => void;
  onAnnounce: (msg: string) => void;
}) {
  const [site, setSite] = useState<Site | null>(null);
  const [cases, setCases] = useState<Case[]>([]);
  const [occupiedInput, setOccupiedInput] = useState<string>('0');
  const [acceptingInput, setAcceptingInput] = useState<boolean>(true);
  const [refreshChecked, setRefreshChecked] = useState<boolean>(false);

  const [acceptChecked, setAcceptChecked] = useState<Record<string, boolean>>({});
  const [declineReason, setDeclineReason] = useState<Record<string, DeclineReasonCode | ''>>({});
  const [revokeReason, setRevokeReason] = useState<Record<string, RevokeReasonCode | ''>>({});

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [sitesRes, casesRes] = await Promise.all([api.listSites(), api.listCases()]);
      const assigned = sitesRes.items[0] ?? null;
      setSite(assigned);
      if (assigned) {
        setOccupiedInput((prev) => (busyKey ? prev : String(assigned.occupied)));
        setAcceptingInput((prev) => (busyKey ? prev : assigned.accepting));
      }
      setCases(casesRes.items);
      setError(null);
      onSync();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to reach shelter server.');
    }
  }, [busyKey, onSync]);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 5000);
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      clearInterval(tick);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  async function handleRefreshSite(e: FormEvent) {
    e.preventDefault();
    if (!site || !refreshChecked) return;
    const nextOccupied = Number.parseInt(occupiedInput, 10);
    if (
      !Number.isInteger(nextOccupied) ||
      nextOccupied < 0 ||
      nextOccupied + site.reserved > site.capacity
    ) {
      setError(
        `Invalid headcount: occupied (${occupiedInput}) + reserved (${site.reserved}) cannot exceed capacity (${site.capacity}).`
      );
      return;
    }

    const key = newIdempotencyKey();
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await api.refreshSite(
        site.id,
        {
          siteVersion: site.version,
          occupied: nextOccupied,
          accepting: acceptingInput,
          checked: true,
        },
        key
      );
      setRefreshChecked(false);
      const nextFree = site.capacity - nextOccupied - site.reserved;
      setNotice(
        `Headcount updated: ${nextOccupied} occupied, ${site.reserved} reserved, ${nextFree} free.`
      );
      onAnnounce('Shelter counts updated.');
      await load();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Could not update counts. Refreshing latest state.'
      );
      await load();
    } finally {
      setBusyKey(null);
    }
  }

  async function runCaseAction(label: string, fn: (key: string) => Promise<void>) {
    const key = newIdempotencyKey();
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await fn(key);
      setNotice(label);
      onAnnounce(label);
      await load();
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
      setBusyKey(null);
    }
  }

  if (!site) {
    return (
      <section className="panel">
        <p className="muted">{error ?? 'Loading assigned shelter...'}</p>
      </section>
    );
  }

  const freeSpaces = Math.max(0, site.capacity - site.occupied - site.reserved);
  const occPct = site.capacity > 0 ? (site.occupied / site.capacity) * 100 : 0;
  const resPct = site.capacity > 0 ? (site.reserved / site.capacity) * 100 : 0;
  const freePct = site.capacity > 0 ? (freeSpaces / site.capacity) * 100 : 0;

  const pending = cases.filter((c) => c.status === 'PENDING');
  const enRoute = cases.filter((c) => c.status === 'EN_ROUTE');
  const held = cases.filter((c) => c.status === 'HELD');
  const activeHolds = [...enRoute, ...held];

  return (
    <div className="stack-md">
      {/* Compact Top Summary & Segmented Capacity Bar */}
      <section className="panel stack-sm">
        <div className="row-between">
          <div>
            <h1 className="page-title">
              {site.label} · Shelter {site.id}
            </h1>
            <p className="muted tabular" style={{ margin: '4px 0 0' }}>
              Last verified {formatAge(site.reportedAt, nowMs)} ({formatIstTime(site.reportedAt)}{' '}
              IST) · {site.family ? 'Accepts families' : 'Adults only'} ·{' '}
              {site.stepFree ? 'Step-free' : 'Stairs'}
            </p>
          </div>
          <span className={site.accepting ? 'badge badge-teal' : 'badge badge-red'}>
            {site.accepting ? '✓ Accepting requests' : '× Intake paused'}
          </span>
        </div>

        <div
          className="capacity-bar"
          role="img"
          aria-label={`Capacity ${site.capacity}: ${site.occupied} occupied, ${site.reserved} reserved, ${freeSpaces} free`}
        >
          <div className="cap-occ" style={{ width: `${occPct}%` }} />
          <div className="cap-res" style={{ width: `${resPct}%` }} />
          <div className="cap-free" style={{ width: `${freePct}%` }} />
        </div>

        <div className="row-between tabular" style={{ fontSize: '0.875rem', fontWeight: 600 }}>
          <span>Occupied: {site.occupied}</span>
          <span style={{ color: 'var(--amber)' }}>Reserved: {site.reserved}</span>
          <span style={{ color: 'var(--teal)' }}>Free: {freeSpaces}</span>
          <span className="muted">Total capacity: {site.capacity}</span>
        </div>
      </section>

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

      <div className="operator-grid">
        {/* Left Column: Actionable Requests & Holds ABOVE Maintenance */}
        <div className="stack-md">
          <section className="panel stack-md">
            <div className="row-between">
              <h2 className="section-title">Incoming requests ({pending.length})</h2>
              <span className="meta-sm">Confirm or decline with current headcount</span>
            </div>

            {pending.length === 0 && (
              <div className="panel-subtle">
                <span className="muted">No pending requests for {site.label}.</span>
              </div>
            )}

            {pending.map((c) => {
              const total = c.adults + c.children;
              const isChecked = Boolean(acceptChecked[c.id]);
              const reason = declineReason[c.id] ?? '';
              const enoughSpace = freeSpaces >= total;
              return (
                <div
                  key={c.id}
                  className="panel-subtle stack-sm"
                  style={{ borderColor: 'var(--amber-border)', background: 'var(--bg-panel)' }}
                >
                  <div className="row-between">
                    <div>
                      <strong>{formatGroupTitle(c)}</strong>{' '}
                      <span className="meta-sm tabular">Ref {c.id}</span>
                    </div>
                    <span className="badge badge-amber tabular">
                      Waiting {formatDurationMinutes(c.requestedAt ?? c.updatedAt, nowMs)}
                    </span>
                  </div>
                  <div className="muted tabular">
                    {formatGroupBreakdown(c)} · {c.stepFree ? 'Step-free required' : 'Standard access OK'}
                  </div>

                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={(e) =>
                        setAcceptChecked((prev) => ({ ...prev, [c.id]: e.target.checked }))
                      }
                    />
                    <span>
                      Current headcount checked: <strong>{freeSpaces} free spaces</strong> available
                      {!enoughSpace ? ` (need ${total})` : ''}
                    </span>
                  </label>

                  <div className="row-between">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={
                        offline || Boolean(busyKey) || !isChecked || !site.accepting || !enoughSpace
                      }
                      onClick={() =>
                        runCaseAction(
                          `Confirmed ${total} spaces for 15 min for ${c.id}.`,
                          async (key) => {
                            await api.acceptCase(
                              c.id,
                              { caseVersion: c.version, siteVersion: site.version, checked: true },
                              key
                            );
                          }
                        )
                      }
                    >
                      Confirm {total} {total === 1 ? 'space' : 'spaces'} for 15 min
                    </button>

                    <div className="row-gap">
                      <select
                        aria-label={`Decline reason for ${c.id}`}
                        className="select"
                        style={{ width: 'auto' }}
                        value={reason}
                        onChange={(e) =>
                          setDeclineReason((prev) => ({
                            ...prev,
                            [c.id]: e.target.value as DeclineReasonCode | '',
                          }))
                        }
                      >
                        <option value="">Decline reason...</option>
                        <option value="FULL">Not enough space (reopens case)</option>
                        <option value="INCOMPATIBLE">Cannot meet needs (reopens case)</option>
                        <option value="PAUSED">Intake paused (reopens case)</option>
                      </select>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={offline || Boolean(busyKey) || !reason}
                        onClick={() =>
                          runCaseAction(`Declined request ${c.id}.`, async (key) => {
                            await api.declineCase(
                              c.id,
                              { caseVersion: c.version, reasonCode: reason as DeclineReasonCode },
                              key
                            );
                          })
                        }
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </section>

          <section className="panel stack-md">
            <div className="row-between">
              <h2 className="section-title">
                Active holds & expected arrivals ({activeHolds.length})
              </h2>
              <span className="meta-sm">Arrival enabled only after departure</span>
            </div>

            {activeHolds.length === 0 && (
              <div className="panel-subtle">
                <span className="muted">No active holds or expected arrivals.</span>
              </div>
            )}

            {activeHolds.map((c) => {
              const meta = statusBadgeMeta(c.status);
              const total = c.adults + c.children;
              const rReason = revokeReason[c.id] ?? '';
              return (
                <div
                  key={c.id}
                  className="panel-subtle stack-sm"
                  style={{ borderColor: 'var(--teal)', background: 'var(--bg-panel)' }}
                >
                  <div className="row-between">
                    <div>
                      <strong>{formatGroupTitle(c)}</strong>{' '}
                      <span className="meta-sm tabular">Hold {c.holdId}</span>
                    </div>
                    <span className={meta.cls}>
                      <span aria-hidden="true">{meta.icon}</span>
                      <span>{meta.label}</span>
                    </span>
                  </div>

                  <div className="muted tabular">
                    {formatGroupBreakdown(c)} ·{' '}
                    {c.status === 'HELD'
                      ? `Expires in ${formatCountdown(c.expiresAt, nowMs)} (${formatIstTime(c.expiresAt)} IST)`
                      : 'In transit — confirm arrival when all group members reach shelter'}
                  </div>

                  <div className="row-between">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={
                        offline || Boolean(busyKey) || c.status !== 'EN_ROUTE' || !c.holdId
                      }
                      onClick={() =>
                        runCaseAction(
                          `Arrival confirmed for ${c.id}. ${total} spaces moved from reserved to occupied.`,
                          async (key) => {
                            await api.admitCase(
                              c.id,
                              {
                                caseVersion: c.version,
                                holdId: c.holdId!,
                                arrivalConfirmed: true,
                              },
                              key
                            );
                          }
                        )
                      }
                    >
                      Confirm arrival ({total})
                    </button>

                    <div className="row-gap">
                      <select
                        aria-label={`Revoke reason for ${c.id}`}
                        className="select"
                        style={{ width: 'auto' }}
                        value={rReason}
                        onChange={(e) =>
                          setRevokeReason((prev) => ({
                            ...prev,
                            [c.id]: e.target.value as RevokeReasonCode | '',
                          }))
                        }
                      >
                        <option value="">Withdraw reason...</option>
                        <option value="FACILITY_ISSUE">
                          Facility issue (releases {total} & pauses intake)
                        </option>
                        <option value="CAPACITY_LOSS">
                          Capacity loss (releases {total} & pauses intake)
                        </option>
                      </select>
                      <button
                        type="button"
                        className="btn btn-danger-outline"
                        disabled={offline || Boolean(busyKey) || !c.holdId || !rReason}
                        onClick={() =>
                          runCaseAction(
                            `Withdrew confirmation ${c.holdId}; ${total} spaces released and ${site.label} paused.`,
                            async (key) => {
                              await api.revokeCase(
                                c.id,
                                {
                                  caseVersion: c.version,
                                  holdId: c.holdId!,
                                  reasonCode: rReason as RevokeReasonCode,
                                },
                                key
                              );
                            }
                          )
                        }
                      >
                        Withdraw confirmation
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
        </div>

        {/* Right Column: Secondary Maintenance (Headcount & Intake Status) */}
        <aside className="panel stack-md">
          <div>
            <h2 className="section-title">Update headcount & intake</h2>
            <p className="meta-sm" style={{ margin: '4px 0 0' }}>
              Keep physical occupied beds accurate. Reserved holds ({site.reserved}) cannot be
              overwritten.
            </p>
          </div>

          <form onSubmit={handleRefreshSite} className="stack-sm">
            <div className="field">
              <label htmlFor="occupied-input">
                Occupied beds (0 – {site.capacity - site.reserved})
              </label>
              <input
                id="occupied-input"
                type="number"
                min={0}
                max={site.capacity - site.reserved}
                className="input tabular"
                value={occupiedInput}
                onChange={(e) => setOccupiedInput(e.target.value)}
              />
            </div>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={acceptingInput}
                onChange={(e) => setAcceptingInput(e.target.checked)}
              />
              <span>Accepting new shelter requests</span>
            </label>

            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={refreshChecked}
                onChange={(e) => setRefreshChecked(e.target.checked)}
              />
              <span>I verified current physical headcount at {site.label}</span>
            </label>

            <button
              type="submit"
              className="btn btn-secondary"
              disabled={offline || Boolean(busyKey) || !refreshChecked}
            >
              Save headcount
            </button>
          </form>
        </aside>
      </div>
    </div>
  );
}
