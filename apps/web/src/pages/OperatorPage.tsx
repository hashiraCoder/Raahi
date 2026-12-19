import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Case, DeclineReasonCode, RevokeReasonCode, Site } from '@raahi/contracts';
import { api, ApiClientError, newIdempotencyKey } from '../api/client.ts';
import { formatAge, formatIstTime, statusBadgeMeta } from '../utils/format.ts';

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
  const [declineReason, setDeclineReason] = useState<Record<string, DeclineReasonCode>>({});
  const [revokeReason, setRevokeReason] = useState<Record<string, RevokeReasonCode>>({});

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
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [load]);

  async function handleRefreshSite(e: FormEvent) {
    e.preventDefault();
    if (!site || !refreshChecked) return;
    const key = newIdempotencyKey();
    setBusyKey(key);
    setError(null);
    setNotice(null);
    try {
      await api.refreshSite(
        site.id,
        {
          siteVersion: site.version,
          occupied: Number.parseInt(occupiedInput, 10),
          accepting: acceptingInput,
          checked: true,
        },
        key
      );
      setRefreshChecked(false);
      setNotice('Shelter headcount and intake status updated.');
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
  const pending = cases.filter((c) => c.status === 'PENDING');
  const activeHolds = cases.filter((c) => c.status === 'HELD' || c.status === 'EN_ROUTE');
  const nowMs = Date.now();

  return (
    <div className="stack-md">
      <section className="panel stack-md">
        <div className="row-between">
          <div>
            <h1 style={{ margin: 0, fontSize: '1.375rem' }}>{site.label}</h1>
            <p className="muted" style={{ marginTop: 4 }}>
              Capacity {site.capacity} · Last verified {formatAge(site.reportedAt, nowMs)} (
              {formatIstTime(site.reportedAt)} IST)
            </p>
          </div>
          <span className={site.accepting ? 'badge badge-teal' : 'badge badge-red'}>
            {site.accepting ? '✓ Accepting requests' : '× Intake paused'}
          </span>
        </div>

        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-value tabular">{site.occupied}</div>
            <div className="kpi-label">Occupied</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-value tabular">{site.reserved}</div>
            <div className="kpi-label">Reserved</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-value tabular">{freeSpaces}</div>
            <div className="kpi-label">Available</div>
          </div>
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

        <form onSubmit={handleRefreshSite} className="stack-sm">
          <h2 style={{ margin: 0, fontSize: '1.125rem' }}>Update headcount & status</h2>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="field">
              <label htmlFor="occupied-input">Occupied beds</label>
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
            <div className="field" style={{ justifyContent: 'flex-end' }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={acceptingInput}
                  onChange={(e) => setAcceptingInput(e.target.checked)}
                />
                <span>Accepting new holds</span>
              </label>
            </div>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={refreshChecked}
              onChange={(e) => setRefreshChecked(e.target.checked)}
            />
            <span>I verified current physical headcount at {site.label}</span>
          </label>
          <div>
            <button
              type="submit"
              className="btn btn-secondary"
              disabled={offline || Boolean(busyKey) || !refreshChecked}
            >
              Save headcount
            </button>
          </div>
        </form>
      </section>

      <section className="panel stack-md">
        <h2 style={{ margin: 0, fontSize: '1.125rem' }}>Pending requests ({pending.length})</h2>
        {pending.length === 0 && <p className="muted">No pending requests for this shelter.</p>}
        {pending.map((c) => {
          const total = c.adults + c.children;
          const isChecked = Boolean(acceptChecked[c.id]);
          const reason = declineReason[c.id] ?? 'FULL';
          return (
            <div
              key={c.id}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: 14,
              }}
              className="stack-sm"
            >
              <div className="row-between">
                <strong className="tabular">
                  {c.id} · {total} people ({c.adults}A, {c.children}C)
                  {c.stepFree ? ' · Step-free required' : ''}
                </strong>
                <span className="muted">Requested {formatAge(c.updatedAt, nowMs)}</span>
              </div>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={(e) =>
                    setAcceptChecked((prev) => ({ ...prev, [c.id]: e.target.checked }))
                  }
                />
                <span>Current headcount checked: {freeSpaces} free spaces available</span>
              </label>
              <div className="row-between">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={offline || Boolean(busyKey) || !isChecked || !site.accepting}
                  onClick={() =>
                    runCaseAction(`Confirmed ${total} spaces for 15 min for ${c.id}.`, async (key) => {
                      await api.acceptCase(
                        c.id,
                        { caseVersion: c.version, siteVersion: site.version, checked: true },
                        key
                      );
                    })
                  }
                >
                  Confirm {total} spaces for 15 min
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
                        [c.id]: e.target.value as DeclineReasonCode,
                      }))
                    }
                  >
                    <option value="FULL">Full</option>
                    <option value="INCOMPATIBLE">Incompatible</option>
                    <option value="PAUSED">Paused</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={offline || Boolean(busyKey)}
                    onClick={() =>
                      runCaseAction(`Declined request ${c.id}.`, async (key) => {
                        await api.declineCase(
                          c.id,
                          { caseVersion: c.version, reasonCode: reason },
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
        <h2 style={{ margin: 0, fontSize: '1.125rem' }}>
          Active holds & arrivals ({activeHolds.length})
        </h2>
        {activeHolds.length === 0 && <p className="muted">No active holds at this shelter.</p>}
        {activeHolds.map((c) => {
          const meta = statusBadgeMeta(c.status);
          const total = c.adults + c.children;
          const rReason = revokeReason[c.id] ?? 'FACILITY_ISSUE';
          return (
            <div
              key={c.id}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 8,
                padding: 14,
              }}
              className="stack-sm"
            >
              <div className="row-between">
                <strong className="tabular">
                  {c.id} · {total} people · Hold {c.holdId}
                </strong>
                <span className={meta.cls}>
                  <span>{meta.icon}</span>
                  <span>{meta.label}</span>
                </span>
              </div>
              <div className="row-between">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={offline || Boolean(busyKey) || c.status !== 'EN_ROUTE' || !c.holdId}
                  onClick={() =>
                    runCaseAction(
                      `Arrival confirmed for ${c.id}. Occupied updated.`,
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
                  Confirm arrival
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
                        [c.id]: e.target.value as RevokeReasonCode,
                      }))
                    }
                  >
                    <option value="FACILITY_ISSUE">Facility issue (pauses intake)</option>
                    <option value="CAPACITY_LOSS">Capacity loss (pauses intake)</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={offline || Boolean(busyKey) || !c.holdId}
                    onClick={() =>
                      runCaseAction(
                        `Revoked hold ${c.holdId} and paused ${site.label}.`,
                        async (key) => {
                          await api.revokeCase(
                            c.id,
                            {
                              caseVersion: c.version,
                              holdId: c.holdId!,
                              reasonCode: rReason,
                            },
                            key
                          );
                        }
                      )
                    }
                  >
                    Revoke hold
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
