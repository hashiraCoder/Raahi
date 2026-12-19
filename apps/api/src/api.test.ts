import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { loadShiftedDemoSites } from './scripts/seed.js';
import { MemoryRepository } from './storage/memory.js';
import { runExpirySweep } from './worker/expirer.js';

interface TestClient {
  baseUrl: string;
  cookie: string;
  csrfToken: string;
  login(username: string, password: string): Promise<{ status: number; body: Record<string, unknown> }>;
  req(
    method: string,
    path: string,
    body?: unknown,
    idempKey?: string
  ): Promise<{ status: number; body: Record<string, unknown> }>;
}

function makeClient(baseUrl: string): TestClient {
  const state: TestClient = {
    baseUrl,
    cookie: '',
    csrfToken: '',
    async login(username, password) {
      const res = await fetch(`${baseUrl}/api/v1/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) {
        state.cookie = setCookie.split(';')[0] ?? '';
      }
      const data = (await res.json()) as Record<string, unknown>;
      if (typeof data.csrfToken === 'string') {
        state.csrfToken = data.csrfToken;
      }
      return { status: res.status, body: data };
    },
    async req(method, path, body, idempKey) {
      const headers: Record<string, string> = {};
      if (state.cookie) headers['Cookie'] = state.cookie;
      if (state.csrfToken && method !== 'GET') headers['X-CSRF-Token'] = state.csrfToken;
      if (idempKey) headers['Idempotency-Key'] = idempKey;
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = (await res.json()) as Record<string, unknown>;
      return { status: res.status, body: data };
    },
  };
  return state;
}

async function startTestServer(initialNowMs = Date.now()) {
  let nowMs = initialNowMs;
  const repo = new MemoryRepository();
  await repo.seedDemoData(loadShiftedDemoSites(nowMs), true);
  const config = loadConfig({ STORAGE_ADAPTER: 'memory', AI_MODE: 'off' });
  const { app } = await createApp(config, {
    repo,
    now: () => new Date(nowMs).toISOString(),
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    repo,
    advanceMs(delta: number) {
      nowMs += delta;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('API T01-T03-T05-T07-T08-T11 end-to-end and idempotency', async () => {
  const srv = await startTestServer();
  try {
    const vol = makeClient(srv.baseUrl);
    const coord = makeClient(srv.baseUrl);
    const opD = makeClient(srv.baseUrl);
    const opE = makeClient(srv.baseUrl);

    assert.equal((await vol.login('volunteer', 'demo-volunteer-2026')).status, 200);
    assert.equal((await coord.login('coordinator', 'demo-coordinator-2026')).status, 200);
    assert.equal((await opD.login('operator_d', 'demo-operator-d-2026')).status, 200);
    assert.equal((await opE.login('operator_e', 'demo-operator-e-2026')).status, 200);

    // T01: 422 on missing consent / unknown field
    const bad = await vol.req(
      'POST',
      '/api/v1/cases',
      { zone: 'KASHMERE_GATE', adults: 1, children: 2, stepFree: false, consent: false },
      'k-bad-1'
    );
    assert.equal(bad.status, 422);

    // Create valid case + T05 idempotency replay & KEY_REUSED
    const intake = { zone: 'KASHMERE_GATE', adults: 1, children: 2, stepFree: false, consent: true };
    const created1 = await vol.req('POST', '/api/v1/cases', intake, 'k-create-1');
    assert.equal(created1.status, 200);
    const created2 = await vol.req('POST', '/api/v1/cases', intake, 'k-create-1');
    assert.equal(created2.status, 200);
    assert.equal(created2.body.id, created1.body.id);

    const keyReused = await vol.req(
      'POST',
      '/api/v1/cases',
      { ...intake, adults: 2 },
      'k-create-1'
    );
    assert.equal(keyReused.status, 409);
    assert.equal(keyReused.body.code, 'KEY_REUSED');

    const caseId = created1.body.id as string;

    // T02: candidates ranking
    const cands = await coord.req('GET', `/api/v1/cases/${caseId}/candidates`);
    assert.equal(cands.status, 200);
    const items = cands.body.items as Array<{ site: { id: string }; reason: string }>;
    assert.deepEqual(
      items.map((x) => [x.site.id, x.reason]),
      [
        ['D', 'REQUESTABLE'],
        ['E', 'REQUESTABLE'],
        ['C', 'UNVERIFIED'],
        ['A', 'FAMILY_REQUIRED'],
        ['B', 'NO_SPACE'],
      ]
    );

    // T03: request D, E operator cannot accept D (T11), D accepts
    const reqD = await coord.req(
      'POST',
      `/api/v1/cases/${caseId}/request`,
      { caseVersion: 1, siteId: 'D' },
      'k-req-d'
    );
    assert.equal(reqD.status, 200);

    const wrongOp = await opE.req(
      'POST',
      `/api/v1/cases/${caseId}/accept`,
      { caseVersion: 2, siteVersion: 1, checked: true },
      'k-wrong-op'
    );
    assert.equal(wrongOp.status, 403);

    const accD = await opD.req(
      'POST',
      `/api/v1/cases/${caseId}/accept`,
      { caseVersion: 2, siteVersion: 1, checked: true },
      'k-acc-d'
    );
    assert.equal(accD.status, 200);

    // T07: D revokes before departure -> rematch E -> accept -> depart -> admit
    const caseAfterAccept = await coord.req('GET', `/api/v1/cases/${caseId}`);
    const holdId1 = caseAfterAccept.body.holdId as string;

    const revD = await opD.req(
      'POST',
      `/api/v1/cases/${caseId}/revoke`,
      { caseVersion: 3, holdId: holdId1, reasonCode: 'FACILITY_ISSUE' },
      'k-rev-d'
    );
    assert.equal(revD.status, 200);

    const reqE = await coord.req(
      'POST',
      `/api/v1/cases/${caseId}/request`,
      { caseVersion: 4, siteId: 'E' },
      'k-req-e'
    );
    assert.equal(reqE.status, 200);

    const accE = await opE.req(
      'POST',
      `/api/v1/cases/${caseId}/accept`,
      { caseVersion: 5, siteVersion: 1, checked: true },
      'k-acc-e'
    );
    assert.equal(accE.status, 200);

    const caseAtE = await coord.req('GET', `/api/v1/cases/${caseId}`);
    const holdId2 = caseAtE.body.holdId as string;

    const depE = await coord.req(
      'POST',
      `/api/v1/cases/${caseId}/depart`,
      {
        caseVersion: 6,
        holdId: holdId2,
        consentRechecked: true,
        destinationConfirmed: true,
      },
      'k-dep-e'
    );
    assert.equal(depE.status, 200);

    const admE = await opE.req(
      'POST',
      `/api/v1/cases/${caseId}/admit`,
      { caseVersion: 7, holdId: holdId2, arrivalConfirmed: true },
      'k-adm-e'
    );
    assert.equal(admE.status, 200);

    const finalCase = await coord.req('GET', `/api/v1/cases/${caseId}`);
    assert.equal(finalCase.body.status, 'ADMITTED');
    const sitesAfter = await coord.req('GET', '/api/v1/sites');
    const siteE = (sitesAfter.body.items as Array<{ id: string; occupied: number; reserved: number }>).find(
      (s) => s.id === 'E'
    )!;
    assert.equal(siteE.occupied, 9);
    assert.equal(siteE.reserved, 0);
  } finally {
    await srv.close();
  }
});

test('API T04: 20 competing PENDING cases for D yield exactly 1 hold and 19 conflicts', async () => {
  const srv = await startTestServer();
  try {
    const vol = makeClient(srv.baseUrl);
    const coord = makeClient(srv.baseUrl);
    const opD = makeClient(srv.baseUrl);
    await vol.login('volunteer', 'demo-volunteer-2026');
    await coord.login('coordinator', 'demo-coordinator-2026');
    await opD.login('operator_d', 'demo-operator-d-2026');

    const intake = { zone: 'KASHMERE_GATE', adults: 1, children: 2, stepFree: false, consent: true };
    const caseIds: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const c = await vol.req('POST', '/api/v1/cases', intake, `k-c-${i}`);
      const id = c.body.id as string;
      await coord.req('POST', `/api/v1/cases/${id}/request`, { caseVersion: 1, siteId: 'D' }, `k-r-${i}`);
      caseIds.push(id);
    }

    const results = await Promise.all(
      caseIds.map((id, i) =>
        opD.req(
          'POST',
          `/api/v1/cases/${id}/accept`,
          { caseVersion: 2, siteVersion: 1, checked: true },
          `k-a-${i}`
        )
      )
    );

    const successes = results.filter((r) => r.status === 200);
    const conflicts = results.filter((r) => r.status === 409);
    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 19);

    const sitesRes = await opD.req('GET', '/api/v1/sites');
    const siteD = (sitesRes.body.items as Array<{ reserved: number; occupied: number }>)[0]!;
    assert.equal(siteD.reserved, 3);
    assert.equal(siteD.occupied, 7);
  } finally {
    await srv.close();
  }
});

test('API T06 & T15: expiry worker releases once and blocks late departure', async () => {
  const srv = await startTestServer();
  try {
    const vol = makeClient(srv.baseUrl);
    const coord = makeClient(srv.baseUrl);
    const opD = makeClient(srv.baseUrl);
    await vol.login('volunteer', 'demo-volunteer-2026');
    await coord.login('coordinator', 'demo-coordinator-2026');
    await opD.login('operator_d', 'demo-operator-d-2026');

    const c = await vol.req(
      'POST',
      '/api/v1/cases',
      { zone: 'KASHMERE_GATE', adults: 1, children: 2, stepFree: false, consent: true },
      'k-exp-c'
    );
    const id = c.body.id as string;
    await coord.req('POST', `/api/v1/cases/${id}/request`, { caseVersion: 1, siteId: 'D' }, 'k-exp-r');
    await opD.req(
      'POST',
      `/api/v1/cases/${id}/accept`,
      { caseVersion: 2, siteVersion: 1, checked: true },
      'k-exp-a'
    );
    const heldCase = await coord.req('GET', `/api/v1/cases/${id}`);
    const holdId = heldCase.body.holdId as string;

    // Advance 15 minutes
    srv.advanceMs(15 * 60_000);
    const dep = await coord.req(
      'POST',
      `/api/v1/cases/${id}/depart`,
      { caseVersion: 3, holdId, consentRechecked: true, destinationConfirmed: true },
      'k-exp-d'
    );
    assert.equal(dep.status, 409);

    const swept1 = await runExpirySweep(srv.repo, new Date(Date.now() + 15 * 60_000).toISOString());
    assert.equal(swept1, 1);
    const swept2 = await runExpirySweep(srv.repo, new Date(Date.now() + 16 * 60_000).toISOString());
    assert.equal(swept2, 0);
    const after = await coord.req('GET', `/api/v1/cases/${id}`);
    assert.equal(after.body.status, 'OPEN');
  } finally {
    await srv.close();
  }
});

test('API 100-contender race: 100 competing PENDING cases for D yield 1 hold and 99 conflicts', async () => {
  const srv = await startTestServer();
  try {
    const vol = makeClient(srv.baseUrl);
    const coord = makeClient(srv.baseUrl);
    const opD = makeClient(srv.baseUrl);
    await vol.login('volunteer', 'demo-volunteer-2026');
    await coord.login('coordinator', 'demo-coordinator-2026');
    await opD.login('operator_d', 'demo-operator-d-2026');

    const intake = { zone: 'KASHMERE_GATE', adults: 1, children: 2, stepFree: false, consent: true };
    const caseIds: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const c = await vol.req('POST', '/api/v1/cases', intake, `k100-c-${i}`);
      const id = c.body.id as string;
      await coord.req('POST', `/api/v1/cases/${id}/request`, { caseVersion: 1, siteId: 'D' }, `k100-r-${i}`);
      caseIds.push(id);
    }

    const results = await Promise.all(
      caseIds.map((id, i) =>
        opD.req(
          'POST',
          `/api/v1/cases/${id}/accept`,
          { caseVersion: 2, siteVersion: 1, checked: true },
          `k100-a-${i}`
        )
      )
    );

    const successes = results.filter((r) => r.status === 200);
    const conflicts = results.filter((r) => r.status === 409);
    assert.equal(successes.length, 1);
    assert.equal(conflicts.length, 99);

    const sitesRes = await opD.req('GET', '/api/v1/sites');
    const siteD = (sitesRes.body.items as Array<{ reserved: number; occupied: number }>)[0]!;
    assert.equal(siteD.reserved, 3);
    assert.equal(siteD.occupied, 7);
  } finally {
    await srv.close();
  }
});
