import type {
  CancelReasonCode,
  Case,
  CaseEvent,
  DeclineReasonCode,
  Intake,
  RevokeReasonCode,
  Role,
  Site,
  WithdrawReasonCode,
} from '@raahi/contracts';
import { DomainError } from './errors.js';
import { evaluateCandidate, finishSiteHold, groupSize, reserveSite } from './engine.js';

export interface TransitionResult {
  nextCase: Case;
  nextSite?: Site;
  event: CaseEvent;
  previousShelterId?: string;
}

export function createCaseRecord(
  id: string,
  intake: Intake,
  nowIso: string
): { caseRecord: Case; event: CaseEvent } {
  groupSize(intake);
  const caseRecord: Case = {
    id,
    zone: intake.zone,
    adults: intake.adults,
    children: intake.children,
    stepFree: intake.stepFree,
    version: 1,
    status: 'OPEN',
    consentAt: nowIso,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'VOLUNTEER',
    action: 'create',
    at: nowIso,
    from: null,
    to: 'OPEN',
  };
  return { caseRecord, event };
}

function assertVersion(caseRecord: Case, expectedVersion: number): void {
  if (caseRecord.version !== expectedVersion) {
    throw new DomainError('STALE_VERSION', 'Case was updated elsewhere', 409);
  }
}

function assertNotTerminal(caseRecord: Case): void {
  if (caseRecord.status === 'ADMITTED' || caseRecord.status === 'CANCELLED') {
    throw new DomainError('TERMINAL_STATE', 'Completed cases cannot be modified', 409);
  }
}

export function requestShelter(
  caseRecord: Case,
  expectedVersion: number,
  site: Site,
  nowIso: string,
  freshMinutes = 30
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (caseRecord.status !== 'OPEN') {
    throw new DomainError('INVALID_TRANSITION', 'Case must be OPEN to request a shelter', 409);
  }
  const reason = evaluateCandidate(caseRecord, site, nowIso, freshMinutes);
  if (reason !== 'REQUESTABLE' && reason !== 'UNVERIFIED') {
    throw new DomainError(reason, `Shelter cannot be requested: ${reason}`, 409);
  }

  const nextCase: Case = {
    ...caseRecord,
    status: 'PENDING',
    shelterId: site.id,
    requestedAt: nowIso,
    version: caseRecord.version + 1,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'COORDINATOR',
    action: 'request',
    at: nowIso,
    from: 'OPEN',
    to: 'PENDING',
    shelterId: site.id,
  };
  return { nextCase, event };
}

export function withdrawRequest(
  caseRecord: Case,
  expectedVersion: number,
  reasonCode: WithdrawReasonCode,
  nowIso: string
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (caseRecord.status !== 'PENDING') {
    throw new DomainError('INVALID_TRANSITION', 'Case must be PENDING to withdraw', 409);
  }
  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: 'OPEN',
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'COORDINATOR',
    action: 'withdraw',
    at: nowIso,
    reasonCode,
    from: 'PENDING',
    to: 'OPEN',
    shelterId: caseRecord.shelterId,
  };
  return { nextCase, event, previousShelterId: caseRecord.shelterId };
}

export function declineRequest(
  caseRecord: Case,
  expectedVersion: number,
  reasonCode: DeclineReasonCode,
  nowIso: string
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (caseRecord.status !== 'PENDING') {
    throw new DomainError('INVALID_TRANSITION', 'Case must be PENDING to decline', 409);
  }
  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: 'OPEN',
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'OPERATOR',
    action: 'decline',
    at: nowIso,
    reasonCode,
    from: 'PENDING',
    to: 'OPEN',
    shelterId: caseRecord.shelterId,
  };
  return { nextCase, event, previousShelterId: caseRecord.shelterId };
}

export function acceptRequest(
  caseRecord: Case,
  expectedVersion: number,
  site: Site,
  expectedSiteVersion: number,
  holdId: string,
  nowIso: string,
  holdMinutes = 15,
  freshMinutes = 30
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (caseRecord.status !== 'PENDING' || caseRecord.shelterId !== site.id) {
    throw new DomainError('INVALID_TRANSITION', 'Case is not PENDING for this shelter', 409);
  }

  const nextSite = reserveSite(caseRecord, site, expectedSiteVersion, nowIso, freshMinutes);
  const expiresAt = new Date(Date.parse(nowIso) + holdMinutes * 60_000).toISOString();

  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    status: 'HELD',
    consentAt: caseRecord.consentAt,
    shelterId: caseRecord.shelterId,
    holdId,
    expiresAt,
    version: caseRecord.version + 1,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'OPERATOR',
    action: 'accept',
    at: nowIso,
    from: 'PENDING',
    to: 'HELD',
    shelterId: site.id,
  };
  return { nextCase, nextSite, event };
}

export function departCase(
  caseRecord: Case,
  expectedVersion: number,
  holdId: string,
  nowIso: string,
  followUpMinutes = 30
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (caseRecord.status !== 'HELD' || caseRecord.holdId !== holdId || !caseRecord.expiresAt) {
    throw new DomainError('INVALID_HOLD', 'Active hold does not match', 409);
  }
  if (Date.parse(nowIso) >= Date.parse(caseRecord.expiresAt)) {
    throw new DomainError('HOLD_EXPIRED', 'Hold has expired and must be re-requested', 409);
  }

  const followUpAt = new Date(Date.parse(nowIso) + followUpMinutes * 60_000).toISOString();
  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: 'EN_ROUTE',
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
    shelterId: caseRecord.shelterId,
    holdId: caseRecord.holdId,
    followUpAt,
  };
  const event: CaseEvent = {
    role: 'COORDINATOR',
    action: 'depart',
    at: nowIso,
    from: 'HELD',
    to: 'EN_ROUTE',
    shelterId: caseRecord.shelterId,
  };
  return { nextCase, event };
}

export function expireHold(
  caseRecord: Case,
  site: Site,
  nowIso: string
): TransitionResult {
  assertNotTerminal(caseRecord);
  if (caseRecord.status !== 'HELD' || !caseRecord.expiresAt) {
    throw new DomainError('NOT_DUE', 'Case is not in HELD status', 409);
  }
  const nextSite = finishSiteHold(
    caseRecord,
    site,
    'HELD',
    'expire',
    nowIso,
    caseRecord.expiresAt
  );
  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: 'OPEN',
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'SYSTEM',
    action: 'expire',
    at: nowIso,
    reasonCode: 'HOLD_EXPIRED',
    from: 'HELD',
    to: 'OPEN',
    shelterId: caseRecord.shelterId,
  };
  return { nextCase, nextSite, event, previousShelterId: caseRecord.shelterId };
}

export function revokeHold(
  caseRecord: Case,
  expectedVersion: number,
  site: Site,
  holdId: string,
  reasonCode: RevokeReasonCode,
  nowIso: string
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (
    (caseRecord.status !== 'HELD' && caseRecord.status !== 'EN_ROUTE') ||
    caseRecord.holdId !== holdId ||
    caseRecord.shelterId !== site.id
  ) {
    throw new DomainError('INVALID_HOLD', 'Active hold does not match this shelter', 409);
  }

  const nextSite = finishSiteHold(caseRecord, site, caseRecord.status, 'revoke', nowIso);
  const nextStatus = caseRecord.status === 'EN_ROUTE' ? 'REVIEW' : 'OPEN';
  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: nextStatus,
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'OPERATOR',
    action: 'revoke',
    at: nowIso,
    reasonCode,
    from: caseRecord.status,
    to: nextStatus,
    shelterId: site.id,
  };
  return { nextCase, nextSite, event, previousShelterId: site.id };
}

export function acknowledgeReview(
  caseRecord: Case,
  expectedVersion: number,
  nowIso: string
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (caseRecord.status !== 'REVIEW') {
    throw new DomainError('INVALID_TRANSITION', 'Case must be in REVIEW to acknowledge', 409);
  }
  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: 'OPEN',
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: 'COORDINATOR',
    action: 'acknowledge',
    at: nowIso,
    from: 'REVIEW',
    to: 'OPEN',
  };
  return { nextCase, event };
}

export function admitCase(
  caseRecord: Case,
  expectedVersion: number,
  site: Site,
  holdId: string,
  nowIso: string
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);
  if (
    caseRecord.status !== 'EN_ROUTE' ||
    caseRecord.holdId !== holdId ||
    caseRecord.shelterId !== site.id
  ) {
    throw new DomainError('INVALID_HOLD', 'Case must be EN_ROUTE with matching holdId', 409);
  }
  const nextSite = finishSiteHold(caseRecord, site, 'EN_ROUTE', 'admit', nowIso);
  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: 'ADMITTED',
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
    shelterId: caseRecord.shelterId,
    holdId: caseRecord.holdId,
  };
  const event: CaseEvent = {
    role: 'OPERATOR',
    action: 'admit',
    at: nowIso,
    from: 'EN_ROUTE',
    to: 'ADMITTED',
    shelterId: site.id,
  };
  return { nextCase, nextSite, event };
}

export function cancelCase(
  caseRecord: Case,
  expectedVersion: number,
  actorRole: Role,
  reasonCode: CancelReasonCode,
  followUpConfirmed: boolean,
  nowIso: string,
  site?: Site
): TransitionResult {
  assertNotTerminal(caseRecord);
  assertVersion(caseRecord, expectedVersion);

  const inTransitOrReview = caseRecord.status === 'EN_ROUTE' || caseRecord.status === 'REVIEW';
  if (inTransitOrReview) {
    if (actorRole !== 'COORDINATOR') {
      throw new DomainError('FORBIDDEN', 'Only coordinator can cancel after departure', 403);
    }
    if (!followUpConfirmed) {
      throw new DomainError(
        'FOLLOWUP_REQUIRED',
        'Human follow-up confirmation is required before cancelling after departure',
        422
      );
    }
  } else if (actorRole !== 'VOLUNTEER' && actorRole !== 'COORDINATOR') {
    throw new DomainError('FORBIDDEN', 'Only volunteer owner or coordinator can cancel', 403);
  }

  let nextSite: Site | undefined;
  if (caseRecord.status === 'HELD' || caseRecord.status === 'EN_ROUTE') {
    if (!site || site.id !== caseRecord.shelterId) {
      throw new DomainError('INVALID_HOLD', 'Linked shelter is required to release active hold', 409);
    }
    nextSite = finishSiteHold(caseRecord, site, caseRecord.status, 'cancel', nowIso);
  }

  const nextCase: Case = {
    zone: caseRecord.zone,
    adults: caseRecord.adults,
    children: caseRecord.children,
    stepFree: caseRecord.stepFree,
    id: caseRecord.id,
    version: caseRecord.version + 1,
    status: 'CANCELLED',
    consentAt: caseRecord.consentAt,
    updatedAt: nowIso,
  };
  const event: CaseEvent = {
    role: actorRole,
    action: 'cancel',
    at: nowIso,
    reasonCode,
    from: caseRecord.status,
    to: 'CANCELLED',
  };
  return { nextCase, nextSite, event, previousShelterId: caseRecord.shelterId };
}
