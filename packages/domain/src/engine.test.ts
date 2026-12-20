import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Intake, Site } from '@raahi/contracts';
import { DomainError } from './errors.js';
import {
  available,
  evaluateCandidate,
  isSiteFresh,
  rankCandidates,
  reserveSite,
  finishSiteHold,
  refreshSiteCounts,
  groupSize,
} from './engine.js';
import {
  createCaseRecord,
  requestShelter,
  acceptRequest,
  departCase,
  expireHold,
  revokeHold,
  acknowledgeReview,
  admitCase,
  cancelCase,
} from './transitions.js';

const demo = JSON.parse(
  readFileSync(new URL('../../../Raahi_Antigravity_SDLC/Raahi/contracts/demo.json', import.meta.url), 'utf8')
) as { clock: string; intake: Intake; sites: Site[] };

const t = demo.clock;
const g = demo.intake;
const siteD = demo.sites[3]!;
const siteE = demo.sites[4]!;

function hasCode(code: string) {
  return (err: unknown): boolean => err instanceof DomainError && err.code === code;
}

test('rankCandidates orders REQUESTABLE then UNVERIFIED then excluded by distance', () => {
  const ranked = rankCandidates(g, demo.sites, t);
  assert.deepEqual(
    ranked.map((c) => [c.site.id, c.reason]),
    [
      ['D', 'REQUESTABLE'],
      ['E', 'REQUESTABLE'],
      ['C', 'UNVERIFIED'],
      ['A', 'FAMILY_REQUIRED'],
      ['B', 'NO_SPACE'],
    ]
  );
});

test('groupSize enforces consent, adult >= 1, total <= 20', () => {
  assert.equal(groupSize(g), 3);
  assert.throws(() => groupSize({ ...g, consent: false }), hasCode('REVIEW'));
  assert.throws(() => groupSize({ ...g, adults: 0 }), hasCode('REVIEW'));
  assert.throws(() => groupSize({ ...g, adults: 10, children: 11 }), hasCode('REVIEW'));
});

test('freshness boundary at 30 minutes', () => {
  assert.equal(evaluateCandidate(g, siteD, '2026-12-19T18:05:00.000Z'), 'REQUESTABLE');
  assert.equal(evaluateCandidate(g, siteD, '2026-12-19T18:05:01.000Z'), 'UNVERIFIED');
  assert.equal(evaluateCandidate(g, { ...siteD, reportedAt: null }, t), 'UNVERIFIED');
});

test('full happy path: create -> request -> accept -> depart -> admit', () => {
  const { caseRecord: c1 } = createCaseRecord('case-1', g, t);
  assert.equal(c1.status, 'OPEN');

  const { nextCase: c2 } = requestShelter(c1, 1, siteD, t);
  assert.equal(c2.status, 'PENDING');
  assert.equal(c2.shelterId, 'D');

  const { nextCase: c3, nextSite: d2 } = acceptRequest(c2, 2, siteD, 1, 'hold-1', t);
  assert.equal(c3.status, 'HELD');
  assert.equal(available(d2!), 0);
  assert.equal(d2!.reserved, 3);

  const { nextCase: c4 } = departCase(c3, 3, 'hold-1', t);
  assert.equal(c4.status, 'EN_ROUTE');

  const { nextCase: c5, nextSite: d3 } = admitCase(c4, 4, d2!, 'hold-1', t);
  assert.equal(c5.status, 'ADMITTED');
  assert.equal(d3!.reserved, 0);
  assert.equal(d3!.occupied, 10);
  assert.equal(available(d3!), 0);
});

test('revoke before departure reopens case and pauses D, then rematch E', () => {
  const { caseRecord: c1 } = createCaseRecord('case-2', g, t);
  const { nextCase: c2 } = requestShelter(c1, 1, siteD, t);
  const { nextCase: c3, nextSite: d2 } = acceptRequest(c2, 2, siteD, 1, 'hold-2', t);

  const { nextCase: c4, nextSite: d3 } = revokeHold(c3, 3, d2!, 'hold-2', 'FACILITY_ISSUE', t);
  assert.equal(c4.status, 'OPEN');
  assert.equal(d3!.accepting, false);
  assert.equal(d3!.reserved, 0);

  const { nextCase: c5 } = requestShelter(c4, 4, siteE, t);
  const { nextCase: c6, nextSite: e2 } = acceptRequest(c5, 5, siteE, 1, 'hold-3', t);
  const { nextCase: c7 } = departCase(c6, 6, 'hold-3', t);
  const { nextCase: c8, nextSite: e3 } = admitCase(c7, 7, e2!, 'hold-3', t);
  assert.equal(c8.status, 'ADMITTED');
  assert.equal(e3!.occupied, 9);
  assert.equal(e3!.reserved, 0);
});

test('revoke en route transitions to REVIEW and blocks until acknowledged', () => {
  const { caseRecord: c1 } = createCaseRecord('case-3', g, t);
  const { nextCase: c2 } = requestShelter(c1, 1, siteD, t);
  const { nextCase: c3, nextSite: d2 } = acceptRequest(c2, 2, siteD, 1, 'hold-4', t);
  const { nextCase: c4 } = departCase(c3, 3, 'hold-4', t);

  const { nextCase: c5, nextSite: d3 } = revokeHold(c4, 4, d2!, 'hold-4', 'CAPACITY_LOSS', t);
  assert.equal(c5.status, 'REVIEW');
  assert.equal(d3!.reserved, 0);
  assert.throws(() => requestShelter(c5, 5, siteE, t), hasCode('INVALID_TRANSITION'));

  const { nextCase: c6 } = acknowledgeReview(c5, 5, t);
  assert.equal(c6.status, 'OPEN');
});

test('depart at exact expiry is rejected and expireHold releases once', () => {
  const { caseRecord: c1 } = createCaseRecord('case-4', g, t);
  const { nextCase: c2 } = requestShelter(c1, 1, siteD, t);
  const { nextCase: c3, nextSite: d2 } = acceptRequest(c2, 2, siteD, 1, 'hold-5', t, 15);
  const expiryIso = c3.expiresAt!;

  assert.throws(() => departCase(c3, 3, 'hold-5', expiryIso), hasCode('HOLD_EXPIRED'));
  const { nextCase: c4, nextSite: d3 } = expireHold(c3, d2!, expiryIso);
  assert.equal(c4.status, 'OPEN');
  assert.equal(available(d3!), 3);
  assert.throws(() => expireHold(c4, d3!, expiryIso), hasCode('NOT_DUE'));
});

test('cancel requires followUpConfirmed in EN_ROUTE and releases hold', () => {
  const { caseRecord: c1 } = createCaseRecord('case-5', g, t);
  const { nextCase: c2 } = requestShelter(c1, 1, siteD, t);
  const { nextCase: c3, nextSite: d2 } = acceptRequest(c2, 2, siteD, 1, 'hold-6', t);
  const { nextCase: c4 } = departCase(c3, 3, 'hold-6', t);

  assert.throws(
    () => cancelCase(c4, 4, 'VOLUNTEER', 'CONSENT_WITHDRAWN', true, t, d2),
    hasCode('FORBIDDEN')
  );
  assert.throws(
    () => cancelCase(c4, 4, 'COORDINATOR', 'CONSENT_WITHDRAWN', false, t, d2),
    hasCode('FOLLOWUP_REQUIRED')
  );
  const { nextCase: c5, nextSite: d3 } = cancelCase(
    c4,
    4,
    'COORDINATOR',
    'CONSENT_WITHDRAWN',
    true,
    t,
    d2
  );
  assert.equal(c5.status, 'CANCELLED');
  assert.equal(d3!.reserved, 0);
});

test('refreshSiteCounts rejects impossible occupied counts and stale versions', () => {
  const held = reserveSite(g, siteD, 1, t);
  assert.throws(() => refreshSiteCounts(held, 1, 7, true, t), hasCode('STALE_VERSION'));
  assert.throws(() => refreshSiteCounts(held, 2, 8, true, t), hasCode('INVALID_STOCK'));
  const refreshed = refreshSiteCounts(held, 2, 6, true, t);
  assert.equal(refreshed.occupied, 6);
  assert.equal(refreshed.version, 3);
});

test('finishSiteHold rejects invalid actions and premature admit', () => {
  const held = reserveSite(g, siteD, 1, t);
  assert.throws(() => finishSiteHold(g, held, 'HELD', 'admit', t), hasCode('NOT_IN_TRANSIT'));
});

test('isSiteFresh rejects future, missing, and >30m reports including excluded sites', () => {
  const now = '2026-12-19T18:05:00Z';
  const staleArcade: Site = { ...demo.sites[0]!, reportedAt: '2026-12-19T17:27:00Z' }; // 38m old
  assert.equal(isSiteFresh(staleArcade, now, 30), false);
  assert.equal(evaluateCandidate(g, staleArcade, now, 30), 'FAMILY_REQUIRED');
  assert.equal(isSiteFresh({ reportedAt: null }, now, 30), false);
  assert.equal(isSiteFresh({ reportedAt: '2026-12-19T18:06:00Z' }, now, 30), false);
});

test('case consentAt and requestedAt remain separate across reassignment', () => {
  const tCreate = '2026-12-19T17:36:00Z';
  const tReq = '2026-12-19T17:42:00Z';
  const tWithdraw = '2026-12-19T17:44:00Z';
  const { caseRecord: c1 } = createCaseRecord('c-clock', g, tCreate);
  assert.equal(c1.consentAt, tCreate);
  assert.equal(c1.requestedAt, undefined);

  const { nextCase: c2 } = requestShelter(c1, 1, siteD, tReq);
  assert.equal(c2.consentAt, tCreate);
  assert.equal(c2.requestedAt, tReq);

  const { nextCase: c3 } = acceptRequest(c2, 2, siteD, 1, 'h-clock', tWithdraw);
  assert.equal(c3.consentAt, tCreate);
  assert.equal(c3.requestedAt, undefined);
});

test('dynamic matching produces distinct outcomes across group sizes, stepFree, zones, and stock', () => {
  const now = demo.clock;
  const multiSites: Site[] = [
    ...demo.sites.map((s) => ({ ...s, zone: 'KASHMERE_GATE' as const })),
    {
      id: 'KG_STAIRS',
      label: 'Kashmere Gate Stairs Only',
      zone: 'KASHMERE_GATE',
      family: true,
      stepFree: false,
      accepting: true,
      capacity: 6,
      occupied: 2,
      reserved: 0,
      reportedAt: '2026-12-19T17:35:00Z',
      distanceM: 500,
      version: 1,
    },
    {
      id: 'AV_1',
      label: 'Anand Vihar 1',
      zone: 'ANAND_VIHAR',
      family: true,
      stepFree: true,
      accepting: true,
      capacity: 16,
      occupied: 10,
      reserved: 0,
      reportedAt: '2026-12-19T17:35:00Z',
      distanceM: 450,
      version: 1,
    },
    {
      id: 'DWK_1',
      label: 'Dwarka Paused',
      zone: 'DWARKA',
      family: true,
      stepFree: true,
      accepting: false,
      capacity: 12,
      occupied: 4,
      reserved: 0,
      reportedAt: '2026-12-19T17:35:00Z',
      distanceM: 700,
      version: 1,
    },
    {
      id: 'ROH_1',
      label: 'Rohini Adult Only',
      zone: 'ROHINI',
      family: false,
      stepFree: true,
      accepting: true,
      capacity: 20,
      occupied: 10,
      reserved: 0,
      reportedAt: '2026-12-19T17:35:00Z',
      distanceM: 600,
      version: 1,
    },
  ];

  // 1 adult in Kashmere Gate -> A (Arcade) is REQUESTABLE
  const singleAdult = rankCandidates(
    { zone: 'KASHMERE_GATE', adults: 1, children: 0, stepFree: false },
    multiSites,
    now
  );
  assert.equal(singleAdult[0]?.site.id, 'A');
  assert.equal(singleAdult[0]?.reason, 'REQUESTABLE');

  // 1 adult + 2 children requiring stepFree in Kashmere Gate -> D is REQUESTABLE, KG_STAIRS excluded (ACCESS_REQUIRED)
  const stepFreeFamily = rankCandidates(
    { zone: 'KASHMERE_GATE', adults: 1, children: 2, stepFree: true },
    multiSites,
    now
  );
  assert.equal(stepFreeFamily[0]?.site.id, 'D');
  assert.equal(stepFreeFamily[0]?.reason, 'REQUESTABLE');
  assert.equal(stepFreeFamily.find((c) => c.site.id === 'KG_STAIRS')?.reason, 'ACCESS_REQUIRED');

  // 5 adults in Kashmere Gate -> A has 12 free (REQUESTABLE), D has only 3 free (NO_SPACE)
  const fiveAdults = rankCandidates(
    { zone: 'KASHMERE_GATE', adults: 5, children: 0, stepFree: false },
    multiSites,
    now
  );
  assert.equal(fiveAdults[0]?.site.id, 'A');
  assert.equal(fiveAdults.find((c) => c.site.id === 'D')?.reason, 'NO_SPACE');

  // Large family (2 adults + 15 children = 17) in Kashmere Gate -> NO_SPACE at all sites
  const largeFamily = rankCandidates(
    { zone: 'KASHMERE_GATE', adults: 2, children: 15, stepFree: false },
    multiSites,
    now
  );
  assert.equal(largeFamily.some((c) => c.reason === 'REQUESTABLE'), false);

  // Different supported zone (ANAND_VIHAR) -> AV_1 REQUESTABLE
  const anandVihar = rankCandidates(
    { zone: 'ANAND_VIHAR', adults: 2, children: 2, stepFree: true },
    multiSites,
    now
  );
  assert.equal(anandVihar.length, 1);
  assert.equal(anandVihar[0]?.site.id, 'AV_1');
  assert.equal(anandVihar[0]?.reason, 'REQUESTABLE');

  // DWARKA -> paused shelter, no eligible shelter
  const dwarka = rankCandidates(
    { zone: 'DWARKA', adults: 1, children: 0, stepFree: false },
    multiSites,
    now
  );
  assert.equal(dwarka[0]?.reason, 'PAUSED');

  // ROHINI -> family with children excluded by FAMILY_REQUIRED, 5 adults REQUESTABLE
  const rohiniFamily = rankCandidates(
    { zone: 'ROHINI', adults: 1, children: 1, stepFree: false },
    multiSites,
    now
  );
  assert.equal(rohiniFamily[0]?.reason, 'FAMILY_REQUIRED');
  const rohiniAdults = rankCandidates(
    { zone: 'ROHINI', adults: 5, children: 0, stepFree: false },
    multiSites,
    now
  );
  assert.equal(rohiniAdults[0]?.reason, 'REQUESTABLE');

  // Reservation conflict when site version is stale
  const siteDNow = multiSites.find((s) => s.id === 'D')!;
  assert.throws(
    () => reserveSite({ adults: 1, children: 2, stepFree: false }, siteDNow, siteDNow.version - 1, now),
    (err: unknown) => err instanceof DomainError && err.code === 'STALE_VERSION'
  );
});
