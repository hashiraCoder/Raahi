import type { Candidate, CandidateReason, Site, Zone } from '@raahi/contracts';
import { DomainError } from './errors.js';

export interface GroupRequirements {
  zone?: Zone;
  adults: number;
  children: number;
  stepFree: boolean;
  consent?: boolean;
}

export function available(site: Pick<Site, 'capacity' | 'occupied' | 'reserved'>): number {
  const { capacity, occupied, reserved } = site;
  if (
    ![capacity, occupied, reserved].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    occupied + reserved > capacity
  ) {
    throw new DomainError('INVALID_STOCK', 'Invalid shelter stock counters', 409);
  }
  return capacity - occupied - reserved;
}

export function groupSize(group: GroupRequirements): number {
  if (
    (group.consent !== undefined && group.consent !== true) ||
    !Number.isInteger(group.adults) ||
    group.adults < 1 ||
    !Number.isInteger(group.children) ||
    group.children < 0 ||
    group.adults + group.children > 20 ||
    typeof group.stepFree !== 'boolean'
  ) {
    throw new DomainError('REVIEW', 'Invalid group requirements or missing consent', 422);
  }
  return group.adults + group.children;
}

export function isSiteFresh(
  site: Pick<Site, 'reportedAt'>,
  nowIso: string,
  freshMinutes = 30
): boolean {
  const nowMs = Date.parse(nowIso);
  const reportedMs = site.reportedAt ? Date.parse(site.reportedAt) : Number.NaN;
  const ageMs = nowMs - reportedMs;
  return Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= freshMinutes * 60_000;
}

export function evaluateCandidate(
  group: GroupRequirements,
  site: Site,
  nowIso: string,
  freshMinutes = 30
): CandidateReason {
  const n = groupSize(group);

  if (site.accepting !== true) return 'PAUSED';
  if (group.children > 0 && site.family !== true) return 'FAMILY_REQUIRED';
  if (group.stepFree && site.stepFree !== true) return 'ACCESS_REQUIRED';
  if (!isSiteFresh(site, nowIso, freshMinutes)) {
    return 'UNVERIFIED';
  }
  return available(site) >= n ? 'REQUESTABLE' : 'NO_SPACE';
}

const REASON_ORDER: Record<CandidateReason, number> = {
  REQUESTABLE: 0,
  UNVERIFIED: 1,
  NO_SPACE: 2,
  ACCESS_REQUIRED: 2,
  FAMILY_REQUIRED: 2,
  PAUSED: 2,
};

export function rankCandidates(
  group: GroupRequirements,
  sites: readonly Site[],
  nowIso: string,
  freshMinutes = 30
): Candidate[] {
  const zoneFiltered = group.zone
    ? sites.filter((site) => (site.zone ?? 'KASHMERE_GATE') === group.zone)
    : sites;
  return zoneFiltered
    .map((site) => ({
      site,
      reason: evaluateCandidate(group, site, nowIso, freshMinutes),
    }))
    .sort((a, b) => {
      const rankDiff = REASON_ORDER[a.reason] - REASON_ORDER[b.reason];
      if (rankDiff !== 0) return rankDiff;
      const distDiff = a.site.distanceM - b.site.distanceM;
      if (distDiff !== 0) return distDiff;
      return a.site.id.localeCompare(b.site.id);
    });
}

export function reserveSite(
  group: GroupRequirements,
  site: Site,
  expectedSiteVersion: number,
  nowIso: string,
  freshMinutes = 30
): Site {
  if (site.version !== expectedSiteVersion) {
    throw new DomainError('STALE_VERSION', 'Shelter was updated by another team', 409);
  }
  const status = evaluateCandidate(group, site, nowIso, freshMinutes);
  if (status !== 'REQUESTABLE') {
    throw new DomainError(status, `Shelter is not requestable: ${status}`, 409);
  }
  const next: Site = {
    ...site,
    reserved: site.reserved + groupSize(group),
    version: expectedSiteVersion + 1,
  };
  available(next);
  return next;
}

export type FinishHoldAction = 'expire' | 'admit' | 'cancel' | 'revoke';

export function finishSiteHold(
  group: GroupRequirements,
  site: Site,
  caseStatus: string,
  action: FinishHoldAction,
  nowIso?: string,
  expiresAt?: string
): Site {
  const n = groupSize(group);
  if ((caseStatus !== 'HELD' && caseStatus !== 'EN_ROUTE') || site.reserved < n) {
    throw new DomainError('INVALID_HOLD', 'No active reservation for this group', 409);
  }
  if (action === 'expire') {
    const delta = Date.parse(nowIso ?? '') - Date.parse(expiresAt ?? '');
    if (caseStatus !== 'HELD' || !Number.isFinite(delta) || delta < 0) {
      throw new DomainError('NOT_DUE', 'Hold has not expired yet', 409);
    }
  } else if (action === 'admit') {
    if (caseStatus !== 'EN_ROUTE') {
      throw new DomainError('NOT_IN_TRANSIT', 'Case must be EN_ROUTE to admit', 409);
    }
  }

  const next: Site = {
    ...site,
    version: site.version + 1,
    reserved: site.reserved - n,
    accepting: action === 'revoke' ? false : site.accepting,
    occupied: site.occupied + (action === 'admit' ? n : 0),
  };
  available(next);
  return next;
}

export function refreshSiteCounts(
  site: Site,
  expectedSiteVersion: number,
  occupied: number,
  accepting: boolean,
  nowIso: string
): Site {
  if (site.version !== expectedSiteVersion) {
    throw new DomainError('STALE_VERSION', 'Shelter was updated by another action', 409);
  }
  if (!Number.isSafeInteger(occupied) || occupied < 0 || occupied + site.reserved > site.capacity) {
    throw new DomainError(
      'INVALID_STOCK',
      'Occupied count plus reserved spaces cannot exceed capacity',
      409
    );
  }
  return {
    ...site,
    occupied,
    accepting,
    reportedAt: nowIso,
    version: expectedSiteVersion + 1,
  };
}
