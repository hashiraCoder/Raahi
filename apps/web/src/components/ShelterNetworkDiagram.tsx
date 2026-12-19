import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Case, Site } from '@raahi/contracts';
import { rankCandidates } from '@raahi/domain';
import {
  formatAge,
  formatDistance,
  formatGroupTitle,
  getSitePublishableAvailability,
  reasonLabel,
} from '../utils/format.ts';

interface Props {
  sites: Site[];
  selectedCase: Case | null;
  nowMs: number;
}

export function ShelterNetworkDiagram({ sites, selectedCase, nowMs }: Props) {
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(null);
  const nowIso = new Date(nowMs).toISOString();

  const evaluated = selectedCase
    ? rankCandidates(selectedCase, sites, nowIso, 30)
    : sites.map((site) => ({ site, reason: null as string | null }));

  const byId = new Map(evaluated.map((e) => [e.site.id, e]));
  const orderedByDistance = [...sites].sort(
    (a, b) => a.distanceM - b.distanceM || a.id.localeCompare(b.id)
  );

  const activeSiteId =
    selectedSiteId ??
    selectedCase?.shelterId ??
    evaluated.find((e) => e.reason === 'REQUESTABLE')?.site.id ??
    orderedByDistance[0]?.id ??
    null;

  const activeEntry = activeSiteId ? byId.get(activeSiteId) ?? null : null;
  const maxDist = Math.max(2200, ...orderedByDistance.map((s) => s.distanceM));

  return (
    <section className="panel stack-md" aria-label="Shelter network distance view">
      <div className="row-between">
        <div>
          <h2 className="section-title">
            {selectedCase ? `Network for ${formatGroupTitle(selectedCase)}` : 'Shelter network status'}
          </h2>
          <p className="meta-sm" style={{ margin: '2px 0 0' }}>
            Illustrative distances from zone · not directions
          </p>
        </div>
        {selectedCase && (
          <Link to={`/cases/${selectedCase.id}`} className="btn btn-primary btn-sm">
            Open case →
          </Link>
        )}
      </div>

      {/* Accessible SVG Distance Diagram */}
      <div
        style={{
          background: 'var(--bg-canvas)',
          border: '1px solid var(--border)',
          borderRadius: 10,
          padding: 12,
        }}
      >
        <svg
          viewBox="0 0 420 230"
          width="100%"
          role="img"
          aria-label="Illustrative distance diagram from Kashmere Gate to five shelters"
        >
          {/* Distance axis */}
          <line x1="180" y1="24" x2="280" y2="24" stroke="#9FB3C0" strokeWidth="2" />
          <circle cx="180" cy="24" r="5" fill="#102B36" />
          <text x="28" y="14" fontSize="10" fontWeight="700" fill="#102B36">
            Kashmere Gate (0 m)
          </text>
          <text x="392" y="14" fontSize="10" textAnchor="end" fill="#475D6C">
            Illustrative scale: 0 – 2.2 km
          </text>

          {orderedByDistance.map((site, idx) => {
            const entry = byId.get(site.id);
            const reason = entry?.reason ?? null;
            const avail = getSitePublishableAvailability(site, nowMs);
            const x = 185 + Math.round((site.distanceM / maxDist) * 90);
            const y = 56 + idx * 35;
            const isSelected = site.id === activeSiteId;

            let fill = '#475D6C';
            let badgeText = avail.fresh ? `${avail.free} free` : 'Outdated';
            if (reason === 'REQUESTABLE') {
              fill = '#00685D';
              badgeText = `${avail.free} free · Best fit`;
            } else if (reason === 'UNVERIFIED' || !avail.fresh) {
              fill = '#844600';
              badgeText = 'Outdated report';
            } else if (reason === 'FAMILY_REQUIRED') {
              fill = '#A3212C';
              badgeText = 'Adults only';
            } else if (reason === 'NO_SPACE') {
              fill = '#A3212C';
              badgeText = `Only ${avail.free} free`;
            } else if (reason === 'PAUSED' || !site.accepting) {
              fill = '#A3212C';
              badgeText = 'Paused';
            } else if (reason === 'ACCESS_REQUIRED') {
              fill = '#A3212C';
              badgeText = 'No step-free';
            }

            return (
              <g
                key={site.id}
                onClick={() => setSelectedSiteId(site.id)}
                style={{ cursor: 'pointer' }}
                role="button"
                tabIndex={0}
                aria-label={`${site.label}, ${formatDistance(site.distanceM)}, ${badgeText}`}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedSiteId(site.id);
                  }
                }}
              >
                <line
                  x1={x}
                  y1="24"
                  x2={x}
                  y2={y}
                  stroke={isSelected ? fill : '#CBD7DF'}
                  strokeWidth={isSelected ? '2' : '1'}
                  strokeDasharray={isSelected ? undefined : '3 3'}
                />
                <rect
                  x="28"
                  y={y - 13}
                  width="364"
                  height="28"
                  rx="7"
                  fill={isSelected ? '#FFFFFF' : 'rgba(255,255,255,0.65)'}
                  stroke={isSelected ? fill : '#D9E3E8'}
                  strokeWidth={isSelected ? '1.8' : '1'}
                />
                <circle cx={x} cy={y + 1} r="5.5" fill={fill} />
                <text x="38" y={y + 5} fontSize="11.5" fontWeight="700" fill="#102B36">
                  {site.label}
                </text>
                <text x="132" y={y + 5} fontSize="10.5" fill="#475D6C">
                  {formatDistance(site.distanceM)}
                </text>
                <text
                  x="382"
                  y={y + 5}
                  fontSize="10.5"
                  fontWeight="600"
                  textAnchor="end"
                  fill={fill}
                >
                  {badgeText}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Synchronized Detail Card */}
      {activeEntry && (
        <div className="panel-subtle stack-xs">
          <div className="row-between">
            <strong>
              {activeEntry.site.label} · {formatDistance(activeEntry.site.distanceM)}
            </strong>
            <span
              className={
                activeEntry.reason === 'REQUESTABLE'
                  ? 'badge badge-teal'
                  : activeEntry.reason === 'UNVERIFIED' ||
                      !getSitePublishableAvailability(activeEntry.site, nowMs).fresh
                    ? 'badge badge-amber'
                    : activeEntry.reason
                      ? 'badge badge-red'
                      : 'badge'
              }
            >
              {activeEntry.reason
                ? reasonLabel(activeEntry.reason)
                : activeEntry.site.accepting
                  ? 'Accepting'
                  : 'Paused'}
            </span>
          </div>
          <div className="muted tabular">
            {getSitePublishableAvailability(activeEntry.site, nowMs).text} · Reported{' '}
            {formatAge(activeEntry.site.reportedAt, nowMs)}
          </div>
          <div className="meta-sm">
            {activeEntry.site.family ? 'Accepts families' : 'Adults only'} ·{' '}
            {activeEntry.site.stepFree ? 'Step-free access' : 'Stairs only'}
          </div>
        </div>
      )}
    </section>
  );
}
