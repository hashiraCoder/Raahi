import test from 'node:test';
import assert from 'node:assert/strict';
import type { Candidate, Case } from '@raahi/contracts';
import { rankCandidates } from '@raahi/domain';
import { loadConfig } from '../config.js';
import { loadShiftedDemoSites } from '../scripts/seed.js';
import { createAiService, type BedrockClientLike } from './service.js';

const demoSites = loadShiftedDemoSites(Date.parse('2026-12-19T17:40:00Z'));
const demo = { clock: '2026-12-19T17:40:00Z', sites: demoSites };

test('AI_MODE=off returns deterministic manual mode abstention', async () => {
  const ai = createAiService(loadConfig({ AI_MODE: 'off' }));
  assert.equal(ai.mode, 'off');
  const ext = await ai.extractIntake('Kashmere Gate par ek maa aur do bachche hain');
  assert.equal(ext.adults, null);
  assert.equal(ext.zone, null);

  const c: Case = {
    id: 'c-1',
    zone: 'KASHMERE_GATE',
    adults: 1,
    children: 2,
    stepFree: false,
    version: 1,
    status: 'OPEN',
    consentAt: demo.clock,
    updatedAt: demo.clock,
  };
  const sug = await ai.suggestCandidate(c, []);
  assert.equal(sug.siteId, null);
  assert.deepEqual(sug.reasons, ['MANUAL_MODE']);
});

test('AI_MODE=bedrock validates extraction schema and rejects malformed or extra fields', async () => {
  const badClient: BedrockClientLike = {
    async send() {
      return {
        output: {
          message: {
            role: 'assistant',
            content: [{ text: '{"zone":"KASHMERE_GATE","adults":1,"extra":"bad"}' }],
          },
        },
      };
    },
  };
  const ai = createAiService(loadConfig({ AI_MODE: 'bedrock' }), badClient);
  await assert.rejects(() => ai.extractIntake('test'), /schema validation/);

  const goodClient: BedrockClientLike = {
    async send() {
      return {
        output: {
          message: {
            role: 'assistant',
            content: [
              {
                text: '{"zone":"KASHMERE_GATE","adults":1,"children":2,"stepFree":null,"review":false,"questions":["Step-free access needed?"]}',
              },
            ],
          },
        },
      };
    },
  };
  const aiGood = createAiService(loadConfig({ AI_MODE: 'bedrock' }), goodClient);
  const res = await aiGood.extractIntake('Kashmere Gate par ek maa aur do bachche hain');
  assert.equal(res.zone, 'KASHMERE_GATE');
  assert.equal(res.adults, 1);
  assert.equal(res.children, 2);
  assert.equal(res.stepFree, null);
});

test('AI_MODE=bedrock suggestCandidate enforces candidate membership and REQUESTABLE status', async () => {
  const c: Case = {
    id: 'c-2',
    zone: 'KASHMERE_GATE',
    adults: 1,
    children: 2,
    stepFree: false,
    version: 1,
    status: 'OPEN',
    consentAt: demo.clock,
    updatedAt: demo.clock,
  };
  const candidates: Candidate[] = rankCandidates(c, demo.sites, demo.clock);

  // Model tries to suggest C (UNVERIFIED) -> server must reject to null!
  const unverifiedClient: BedrockClientLike = {
    async send() {
      return {
        output: {
          message: {
            role: 'assistant',
            content: [{ text: '{"siteId":"C","reasons":["UNVERIFIED"]}' }],
          },
        },
      };
    },
  };
  const ai1 = createAiService(loadConfig({ AI_MODE: 'bedrock' }), unverifiedClient);
  const sug1 = await ai1.suggestCandidate(c, candidates);
  assert.equal(sug1.siteId, null);

  // Model uses tool call then suggests D (REQUESTABLE) -> accepted!
  let turn = 0;
  const toolClient: BedrockClientLike = {
    async send() {
      turn += 1;
      if (turn === 1) {
        return {
          output: {
            message: {
              role: 'assistant',
              content: [{ toolUse: { toolUseId: 't1', name: 'listCandidates', input: {} } }],
            },
          },
        };
      }
      return {
        output: {
          message: {
            role: 'assistant',
            content: [{ text: '{"siteId":"D","reasons":["REQUESTABLE"]}' }],
          },
        },
      };
    },
  };
  const ai2 = createAiService(loadConfig({ AI_MODE: 'bedrock' }), toolClient);
  const sug2 = await ai2.suggestCandidate(c, candidates);
  assert.equal(sug2.siteId, 'D');
  assert.deepEqual(sug2.reasons, ['REQUESTABLE']);
});
