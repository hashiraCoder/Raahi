import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Candidate, Case } from '@raahi/contracts';
import { rankCandidates } from '@raahi/domain';
import { loadConfig } from '../config.js';
import { loadShiftedDemoSites } from '../scripts/seed.js';
import {
  AiServiceError,
  createAiService,
  redactPii,
  type BedrockClientLike,
  type OpenAICompletionsClientLike,
} from './service.js';

const demoSites = loadShiftedDemoSites(Date.parse('2026-12-19T17:40:00Z'));
const demo = { clock: '2026-12-19T17:40:00Z', sites: demoSites };

function makeCase(overrides: Partial<Case> = {}): Case {
  return {
    id: 'c-1',
    zone: 'KASHMERE_GATE',
    adults: 1,
    children: 2,
    stepFree: false,
    version: 1,
    status: 'OPEN',
    consentAt: demo.clock,
    updatedAt: demo.clock,
    ...overrides,
  };
}

function makeGroqExtractionClient(
  handler: (body: { messages: Array<{ role: string; content: string }> }, signal?: AbortSignal) => Promise<string>
): OpenAICompletionsClientLike {
  return {
    chat: {
      completions: {
        async create(body, options) {
          const content = await handler(
            body as unknown as { messages: Array<{ role: string; content: string }> },
            options?.signal
          );
          return { choices: [{ message: { content } }] };
        },
      },
    },
  };
}

test('AI_PROVIDER=manual (and AI_MODE=off) returns deterministic manual mode abstention', async () => {
  const ai = createAiService(loadConfig({ AI_PROVIDER: 'manual', GROQ_API_KEY: '' }));
  assert.equal(ai.mode, 'off');
  assert.equal(ai.provider, 'manual');
  assert.equal(ai.modelId, null);

  const ext = await ai.extractIntake('Kashmere Gate par ek maa aur do bachche hain');
  assert.equal(ext.adults, null);
  assert.equal(ext.zone, null);

  const c = makeCase();
  const candidates = rankCandidates(c, demo.sites, demo.clock);
  const sug = await ai.suggestCandidate(c, candidates, { nowIso: demo.clock });
  assert.equal(sug.siteId, null);
  assert.deepEqual(sug.reasons, ['MANUAL_MODE']);
  assert.equal(sug.provider, 'manual');
  assert.equal(sug.candidatesEvaluated, candidates.length);
});

test('AI_PROVIDER=groq starts and falls back to manual mode when GROQ_API_KEY is missing', async () => {
  const ai = createAiService(loadConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: '' }));
  assert.equal(ai.provider, 'groq');
  assert.equal(ai.modelId, 'openai/gpt-oss-120b');

  const ext = await ai.extractIntake('2 adults near Kashmere Gate need shelter');
  assert.equal(ext.zone, null);
  assert.match(ext.questions[0] ?? '', /Groq API key not configured/i);

  const c = makeCase();
  const candidates = rankCandidates(c, demo.sites, demo.clock);
  const sug = await ai.suggestCandidate(c, candidates, { nowIso: demo.clock });
  assert.equal(sug.siteId, null);
  assert.equal(sug.fallback, true);
  assert.equal(sug.fallbackReason, 'MISSING_API_KEY');
});

test('AI_PROVIDER=groq multilingual extraction: English, Hindi, Hinglish, ambiguous, missing stepFree, unsupported location', async () => {
  const fixtureClient = makeGroqExtractionClient(async (body) => {
    const messages = body.messages as Array<{ role: string; content: string }>;
    const input = messages[1]?.content ?? '';

    if (/mother and 2 children/i.test(input)) {
      return JSON.stringify({
        zone: 'KASHMERE_GATE',
        adults: 1,
        children: 2,
        stepFree: true,
        review: false,
        questions: [],
      });
    }
    if (/कश्मीरी गेट/.test(input)) {
      return JSON.stringify({
        zone: 'KASHMERE_GATE',
        adults: 1,
        children: 2,
        stepFree: null,
        review: false,
        questions: ['Is step-free access needed?'],
      });
    }
    if (/Kashmere Gate par ek maa aur do bachche/i.test(input)) {
      return JSON.stringify({
        zone: 'KASHMERE_GATE',
        adults: 1,
        children: 2,
        stepFree: null,
        review: false,
        questions: ['Is step-free access needed?'],
      });
    }
    if (/Noida Sector 18/i.test(input)) {
      return JSON.stringify({
        zone: null,
        adults: 2,
        children: 0,
        stepFree: null,
        review: false,
        questions: ['Only Kashmere Gate zone is currently supported.'],
      });
    }
    return JSON.stringify({
      zone: null,
      adults: null,
      children: null,
      stepFree: null,
      review: true,
      questions: ['How many adults and children are in the group?', 'Which zone are they near?'],
    });
  });

  const ai = createAiService(
    loadConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'test-fixture-key' }),
    { groqClient: fixtureClient }
  );

  // English
  const en = await ai.extractIntake('1 mother and 2 children at Kashmere Gate needing wheelchair step-free shelter');
  assert.equal(en.zone, 'KASHMERE_GATE');
  assert.equal(en.adults, 1);
  assert.equal(en.children, 2);
  assert.equal(en.stepFree, true);

  // Hindi (Devanagari)
  const hi = await ai.extractIntake('कश्मीरी गेट पर एक माँ और दो बच्चे हैं, आज रात आश्रय चाहिए');
  assert.equal(hi.zone, 'KASHMERE_GATE');
  assert.equal(hi.adults, 1);
  assert.equal(hi.children, 2);
  assert.equal(hi.stepFree, null);

  // Hinglish + missing accessibility info
  const hinglish = await ai.extractIntake('Kashmere Gate par ek maa aur do bachche hain, inhe aaj raat shelter chahiye.');
  assert.equal(hinglish.zone, 'KASHMERE_GATE');
  assert.equal(hinglish.adults, 1);
  assert.equal(hinglish.children, 2);
  assert.equal(hinglish.stepFree, null);
  assert.equal(hinglish.questions.length, 1);

  // Unsupported location
  const unsupported = await ai.extractIntake('2 adults at Noida Sector 18 need shelter');
  assert.equal(unsupported.zone, null);
  assert.equal(unsupported.adults, 2);

  // Ambiguous request
  const ambiguous = await ai.extractIntake('Someone needs help tonight near the station');
  assert.equal(ambiguous.zone, null);
  assert.equal(ambiguous.adults, null);
  assert.equal(ambiguous.review, true);
});

test('redactPii strips phone numbers, 12-digit IDs, and emails before external AI calls', () => {
  const input = 'Call 9876543210 or +91 9811122233, ID 1234 5678 9012, email test@example.com at Kashmere Gate';
  const scrubbed = redactPii(input);
  assert.ok(!scrubbed.includes('9876543210'));
  assert.ok(!scrubbed.includes('9811122233'));
  assert.ok(!scrubbed.includes('1234 5678 9012'));
  assert.ok(!scrubbed.includes('test@example.com'));
  assert.ok(scrubbed.includes('Kashmere Gate'));
});

test('AI_PROVIDER=groq extraction handles invalid JSON, model failure, timeout, and HTTP 429', async () => {
  // Invalid JSON
  const badJsonAi = createAiService(
    loadConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'test-key' }),
    { groqClient: makeGroqExtractionClient(async () => 'not-json-at-all') }
  );
  await assert.rejects(
    () => badJsonAi.extractIntake('test'),
    (err: unknown) => err instanceof AiServiceError && err.code === 'INVALID_RESPONSE'
  );

  // Model failure (500)
  const failAi = createAiService(
    loadConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'test-key' }),
    {
      groqClient: makeGroqExtractionClient(async () => {
        throw Object.assign(new Error('Upstream 500'), { status: 500 });
      }),
    }
  );
  await assert.rejects(
    () => failAi.extractIntake('test'),
    (err: unknown) => err instanceof AiServiceError && err.code === 'PROVIDER_ERROR'
  );

  // Rate-limit (HTTP 429)
  const rateLimitAi = createAiService(
    loadConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'test-key' }),
    {
      groqClient: makeGroqExtractionClient(async () => {
        throw Object.assign(new Error('429 Too Many Requests'), { status: 429 });
      }),
    }
  );
  await assert.rejects(
    () => rateLimitAi.extractIntake('test'),
    (err: unknown) => err instanceof AiServiceError && err.code === 'RATE_LIMITED'
  );

  // Timeout
  const timeoutAi = createAiService(
    loadConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'test-key', AI_TIMEOUT_MS: '1000' }),
    {
      groqClient: makeGroqExtractionClient(async () => {
        throw Object.assign(new Error('Request aborted'), { name: 'AbortError' });
      }),
    }
  );
  await assert.rejects(
    () => timeoutAi.extractIntake('test'),
    (err: unknown) => err instanceof AiServiceError && err.code === 'TIMEOUT'
  );
});

test('AWS Strands Agents + OpenAIModel executes all 5 read-only tools, handles rejection recovery, and caches by revision', async () => {
  let completionRequests = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      messages: Array<{ role: string; tool_calls?: unknown[]; content?: string }>;
    };
    completionRequests += 1;

    const toolMsgs = body.messages.filter((m) => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });

    const sendChunk = (delta: Record<string, unknown>, finishReason: string | null = null) => {
      const payload = {
        id: `chatcmpl-${completionRequests}`,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model: 'openai/gpt-oss-120b',
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      };
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    if (toolMsgs.length === 0) {
      // Turn 1: invoke all 5 read-only coordination tools
      const calls = [
        { id: 'call_1', name: 'getCaseRequirements', args: '{}' },
        { id: 'call_2', name: 'getShelterCandidates', args: '{}' },
        { id: 'call_3', name: 'checkReportFreshness', args: '{}' },
        { id: 'call_4', name: 'explainCandidate', args: '{"siteId":"D"}' },
        { id: 'call_5', name: 'findEligibleAlternatives', args: '{"excludedSiteIds":["D"]}' },
      ];
      for (let i = 0; i < calls.length; i += 1) {
        const c = calls[i]!;
        sendChunk({
          ...(i === 0 ? { role: 'assistant' } : {}),
          tool_calls: [{ index: i, id: c.id, type: 'function', function: { name: c.name, arguments: c.args } }],
        });
      }
      sendChunk({}, 'tool_calls');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    // Turn 2: return structured output via strands_structured_output tool call
    const finalJson = JSON.stringify({
      siteId: 'E',
      reasons: ['REQUESTABLE'],
      explanation: 'Elm (E) is REQUESTABLE with verified capacity after Dawn (D) was excluded.',
    });
    sendChunk({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: 'call_structured',
          type: 'function',
          function: { name: 'strands_structured_output', arguments: finalJson },
        },
      ],
    });
    sendChunk({}, 'tool_calls');
    res.write('data: [DONE]\n\n');
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    const ai = createAiService(
      loadConfig({
        AI_PROVIDER: 'groq',
        GROQ_API_KEY: 'test-fixture-key',
        GROQ_BASE_URL: `http://127.0.0.1:${port}/v1`,
        GROQ_MODEL: 'openai/gpt-oss-120b',
      })
    );

    const c = makeCase({ id: 'c-strands', version: 2 });
    // Simulate D paused/rejected, E requestable
    const sitesAfterRejection = demo.sites.map((s) =>
      s.id === 'D' ? { ...s, accepting: false, version: s.version + 1 } : s
    );
    const candidates = rankCandidates(c, sitesAfterRejection, demo.clock);

    // Concurrent calls for same revision -> max 1 in-flight AI request
    const [sug1, sug2] = await Promise.all([
      ai.suggestCandidate(c, candidates, { nowIso: demo.clock, rejectedSiteIds: ['D'] }),
      ai.suggestCandidate(c, candidates, { nowIso: demo.clock, rejectedSiteIds: ['D'] }),
    ]);

    assert.equal(sug1.siteId, 'E');
    assert.equal(sug1.provider, 'groq');
    assert.equal(sug1.orchestrator, 'strands-agents');
    assert.equal(sug1.fallback, false);
    assert.equal(sug1.candidatesEvaluated, candidates.length);
    assert.ok((sug1.exclusions?.length ?? 0) >= 1);
    assert.deepEqual(
      sug1.toolCalls?.map((t) => t.toolName),
      [
        'getCaseRequirements',
        'getShelterCandidates',
        'checkReportFreshness',
        'explainCandidate',
        'findEligibleAlternatives',
      ]
    );
    assert.equal(sug2.siteId, 'E');
    assert.equal(completionRequests, 2); // 1 two-turn invocation shared by both concurrent callers

    // Subsequent call with same revision uses cache (0 new model calls)
    const sugCached = await ai.suggestCandidate(c, candidates, {
      nowIso: demo.clock,
      rejectedSiteIds: ['D'],
    });
    assert.equal(sugCached.cached, true);
    assert.equal(completionRequests, 2);

    // Revision bump invalidates cache immediately
    const cNext = makeCase({ id: 'c-strands', version: 3 });
    await ai.suggestCandidate(cNext, candidates, { nowIso: demo.clock, rejectedSiteIds: ['D'] });
    assert.equal(completionRequests, 4);
  } finally {
    server.close();
  }
});

test('AI_PROVIDER=groq suggestCandidate falls back gracefully on HTTP 429 without crashing', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  try {
    const ai = createAiService(
      loadConfig({
        AI_PROVIDER: 'groq',
        GROQ_API_KEY: 'test-fixture-key',
        GROQ_BASE_URL: `http://127.0.0.1:${port}/v1`,
      })
    );
    const c = makeCase({ id: 'c-429' });
    const candidates = rankCandidates(c, demo.sites, demo.clock);
    const sug = await ai.suggestCandidate(c, candidates, { nowIso: demo.clock });
    assert.equal(sug.siteId, null);
    assert.equal(sug.fallback, true);
    assert.equal(sug.fallbackReason, 'RATE_LIMITED');
    assert.deepEqual(sug.reasons, ['RATE_LIMITED']);
  } finally {
    server.close();
  }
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
  const c = makeCase({ id: 'c-2' });
  const candidates: Candidate[] = rankCandidates(c, demo.sites, demo.clock);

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
