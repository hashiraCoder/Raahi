import { SUPPORTED_ZONES, type Case, type CaseEvent, type CaseStatus, type Site } from '@raahi/contracts';
import { isSiteFresh } from '@raahi/domain';

export function formatIstTime(iso: string | null | undefined): string {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatIstDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unknown';
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDurationMinutes(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return 'unknown';
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return 'under 1 min';
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
}

export function formatAge(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return 'Unknown';
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 'Unknown';
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${hrs}h ago` : `${hrs}h ${rem}m ago`;
}

export function formatCountdown(expiresAt: string | undefined, nowMs: number): string {
  if (!expiresAt) return '00:00';
  const remainingSec = Math.max(0, Math.floor((Date.parse(expiresAt) - nowMs) / 1000));
  const m = Math.floor(remainingSec / 60);
  const s = remainingSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatZone(zone: string): string {
  const found = SUPPORTED_ZONES.find((z) => z.id === zone);
  return found ? found.label : zone;
}

export function formatDistance(distanceM: number): string {
  if (distanceM < 1000) return `${distanceM} m`;
  return `${(distanceM / 1000).toFixed(1)} km`;
}

export function formatGroupTitle(c: Pick<Case, 'adults' | 'children' | 'zone'>): string {
  const total = c.adults + c.children;
  const noun = c.children > 0 ? `Family of ${total}` : `Group of ${total}`;
  return `${noun} · ${formatZone(c.zone)}`;
}

export function formatGroupBreakdown(c: Pick<Case, 'adults' | 'children'>): string {
  const adultText = c.adults === 1 ? '1 adult' : `${c.adults} adults`;
  if (c.children === 0) return adultText;
  const childText = c.children === 1 ? '1 child' : `${c.children} children`;
  return `${adultText} · ${childText}`;
}

export function getSitePublishableAvailability(
  site: Site,
  nowMs: number,
  freshMinutes = 30
): { fresh: boolean; free: number | null; text: string } {
  const nowIso = new Date(nowMs).toISOString();
  const fresh = isSiteFresh(site, nowIso, freshMinutes);
  if (!fresh) {
    return {
      fresh: false,
      free: null,
      text: 'Availability unknown · report outdated',
    };
  }
  const free = Math.max(0, site.capacity - site.occupied - site.reserved);
  return {
    fresh: true,
    free,
    text: `${free} of ${site.capacity} spaces free`,
  };
}

export function statusBadgeMeta(status: CaseStatus): { label: string; icon: string; cls: string } {
  switch (status) {
    case 'OPEN':
      return { label: 'Needs match', icon: '○', cls: 'badge' };
    case 'PENDING':
      return { label: 'Awaiting shelter', icon: '◷', cls: 'badge badge-amber' };
    case 'HELD':
      return { label: 'Spaces held', icon: '✓', cls: 'badge badge-teal' };
    case 'EN_ROUTE':
      return { label: 'In transit', icon: '→', cls: 'badge badge-teal' };
    case 'REVIEW':
      return { label: 'Needs review', icon: '!', cls: 'badge badge-red' };
    case 'ADMITTED':
      return { label: 'Arrived', icon: '★', cls: 'badge badge-teal' };
    case 'CANCELLED':
      return { label: 'Closed', icon: '×', cls: 'badge' };
  }
}

export function reasonLabel(reason: string): string {
  switch (reason) {
    case 'REQUESTABLE':
      return 'Verified & suitable';
    case 'UNVERIFIED':
      return 'Report outdated · verify first';
    case 'NO_SPACE':
      return 'Not enough free spaces';
    case 'ACCESS_REQUIRED':
      return 'No step-free access';
    case 'FAMILY_REQUIRED':
      return 'Adults only';
    case 'PAUSED':
      return 'Intake paused';
    default:
      return reason;
  }
}

export function formatEventSummary(
  ev: CaseEvent,
  groupSize: number,
  siteLabels: Record<string, string>
): { title: string; detail?: string } {
  const siteName = ev.shelterId ? siteLabels[ev.shelterId] ?? `Shelter ${ev.shelterId}` : 'shelter';
  switch (ev.action) {
    case 'create':
      return {
        title: 'Volunteer submitted a request',
        detail: `Group of ${groupSize} recorded with explicit consent`,
      };
    case 'request':
      return {
        title: `Coordinator requested ${groupSize} ${groupSize === 1 ? 'space' : 'spaces'} at ${siteName}`,
        detail: 'Waiting for shelter operator confirmation (no spaces reserved yet)',
      };
    case 'withdraw':
      return {
        title: `Coordinator withdrew request to ${siteName}`,
        detail:
          ev.reasonCode === 'TIMEOUT'
            ? 'Reason: Operator did not reply in time'
            : 'Reason: Switched to another option',
      };
    case 'decline':
      return {
        title: `${siteName} declined the request`,
        detail:
          ev.reasonCode === 'FULL'
            ? 'Reason: Not enough free spaces'
            : ev.reasonCode === 'PAUSED'
              ? 'Reason: Intake paused'
              : 'Reason: Group requirements cannot be met',
      };
    case 'accept':
      return {
        title: `${siteName} confirmed ${groupSize} ${groupSize === 1 ? 'space' : 'spaces'}`,
        detail: '15-minute reservation hold created',
      };
    case 'depart':
      return {
        title: `Coordinator confirmed departure to ${siteName}`,
        detail: 'Consent and destination rechecked; awaiting arrival confirmation',
      };
    case 'expire':
      return {
        title: `Hold at ${siteName} expired`,
        detail: `${groupSize} ${groupSize === 1 ? 'space' : 'spaces'} released automatically; case reopened`,
      };
    case 'revoke':
      return {
        title: `${siteName} withdrew its confirmation`,
        detail: `${groupSize} ${groupSize === 1 ? 'space' : 'spaces'} released · shelter paused for review`,
      };
    case 'acknowledge':
      return {
        title: 'Coordinator confirmed human follow-up',
        detail: 'Next step agreed; case reopened for matching',
      };
    case 'admit':
      return {
        title: `${siteName} confirmed arrival`,
        detail: `All ${groupSize} ${groupSize === 1 ? 'person' : 'people'} admitted · reserved converted to occupied`,
      };
    case 'cancel':
      return {
        title: `Case closed (${ev.role.toLowerCase()})`,
        detail:
          ev.reasonCode === 'CONSENT_WITHDRAWN'
            ? 'Reason: Group withdrew consent'
            : ev.reasonCode === 'OTHER_SUPPORT'
              ? 'Reason: Found other support'
              : 'Reason: Group declined shelter',
      };
    default:
      return { title: `${ev.role} · ${ev.action}` };
  }
}
