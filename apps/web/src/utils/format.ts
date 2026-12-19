import type { CaseStatus } from '@raahi/contracts';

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

export function formatAge(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return 'Unknown';
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return 'Unknown';
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

export function formatCountdown(expiresAt: string | undefined, nowMs: number): string {
  if (!expiresAt) return '00:00';
  const remainingSec = Math.max(0, Math.floor((Date.parse(expiresAt) - nowMs) / 1000));
  const m = Math.floor(remainingSec / 60);
  const s = remainingSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function statusBadgeMeta(status: CaseStatus): { label: string; icon: string; cls: string } {
  switch (status) {
    case 'OPEN':
      return { label: 'Open', icon: '○', cls: 'badge' };
    case 'PENDING':
      return { label: 'Awaiting shelter', icon: '◷', cls: 'badge badge-amber' };
    case 'HELD':
      return { label: 'Space held', icon: '✓', cls: 'badge badge-teal' };
    case 'EN_ROUTE':
      return { label: 'In transit', icon: '→', cls: 'badge badge-teal' };
    case 'REVIEW':
      return { label: 'Needs review', icon: '!', cls: 'badge badge-red' };
    case 'ADMITTED':
      return { label: 'Admitted', icon: '★', cls: 'badge badge-teal' };
    case 'CANCELLED':
      return { label: 'Cancelled', icon: '×', cls: 'badge' };
  }
}

export function reasonLabel(reason: string): string {
  switch (reason) {
    case 'REQUESTABLE':
      return 'Verified & available';
    case 'UNVERIFIED':
      return 'Stale or missing report · check with operator';
    case 'NO_SPACE':
      return 'Insufficient free space';
    case 'ACCESS_REQUIRED':
      return 'No step-free access';
    case 'FAMILY_REQUIRED':
      return 'Not family-compatible';
    case 'PAUSED':
      return 'Paused by operator';
    default:
      return reason;
  }
}
