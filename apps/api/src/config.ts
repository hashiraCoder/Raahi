import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envPaths = [
  resolve(process.cwd(), '.env.local'),
  resolve(process.cwd(), '../../.env.local'),
  resolve(process.cwd(), '.env'),
  resolve(process.cwd(), '../../.env'),
];
for (const p of envPaths) {
  if (existsSync(p)) {
    dotenv.config({ path: p });
  }
}

export type AiProvider = 'groq' | 'bedrock' | 'manual';

export interface AppConfig {
  appMode: 'demo';
  demoOnly: true;
  port: number;
  allowedOrigin: string;
  sessionSecret: string;
  holdMinutes: number;
  freshMinutes: number;
  overdueMinutes: number;
  storageAdapter: 'memory' | 'dynamodb';
  awsRegion: string;
  tableName: string;
  dynamodbEndpoint?: string;
  aiMode: 'off' | 'bedrock';
  aiProvider: AiProvider;
  bedrockModelId: string;
  groqApiKey?: string;
  groqBaseUrl: string;
  groqModel: string;
  groqFallbackModel: string;
  aiTimeoutMs: number;
  tenantId: string;
}

function resolveAiProvider(env: Record<string, string | undefined>): AiProvider {
  const rawProvider = env.AI_PROVIDER?.trim().toLowerCase();
  if (rawProvider === 'groq' || rawProvider === 'bedrock' || rawProvider === 'manual') {
    return rawProvider;
  }
  const rawMode = env.AI_MODE?.trim().toLowerCase();
  if (rawMode === 'bedrock') return 'bedrock';
  return 'manual';
}

export function loadConfig(overrides: Partial<Record<string, string>> = {}): AppConfig {
  const env = { ...process.env, ...overrides };

  const appMode = env.APP_MODE ?? 'demo';
  const demoOnly = (env.DEMO_ONLY ?? 'true') === 'true';
  if (appMode !== 'demo' || !demoOnly) {
    throw new Error('Refusing startup: only APP_MODE=demo and DEMO_ONLY=true are permitted');
  }

  const sessionSecret = env.SESSION_SECRET ?? 'raahi-local-demo-secret-do-not-use-in-prod-2026';
  if (sessionSecret.length < 16) {
    throw new Error('SESSION_SECRET must be at least 16 characters');
  }

  const storageAdapter = env.STORAGE_ADAPTER === 'memory' ? 'memory' : 'dynamodb';
  const aiProvider =
    overrides.AI_PROVIDER !== undefined
      ? resolveAiProvider(env)
      : overrides.AI_MODE !== undefined
        ? overrides.AI_MODE === 'bedrock'
          ? 'bedrock'
          : 'manual'
        : resolveAiProvider(env);
  const aiMode = aiProvider === 'bedrock' ? 'bedrock' : 'off';
  const parsedTimeout = Number(env.AI_TIMEOUT_MS || 10000);
  const aiTimeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout >= 1000 ? parsedTimeout : 10000;

  return {
    appMode: 'demo',
    demoOnly: true,
    port: Number(env.PORT || 3001),
    allowedOrigin: env.ALLOWED_ORIGIN ?? 'http://localhost:5173',
    sessionSecret,
    holdMinutes: Number(env.HOLD_MINUTES || 15),
    freshMinutes: Number(env.FRESH_MINUTES || 30),
    overdueMinutes: Number(env.OVERDUE_MINUTES || 5),
    storageAdapter,
    awsRegion: env.AWS_REGION ?? 'ap-south-1',
    tableName: env.TABLE_NAME ?? 'raahi_demo',
    dynamodbEndpoint: env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:8000',
    aiMode,
    aiProvider,
    bedrockModelId: env.BEDROCK_MODEL_ID ?? 'anthropic.claude-3-5-haiku-20241022-v1:0',
    groqApiKey: env.GROQ_API_KEY?.trim() || undefined,
    groqBaseUrl: env.GROQ_BASE_URL?.trim() || 'https://api.groq.com/openai/v1',
    groqModel: env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b',
    groqFallbackModel: env.GROQ_FALLBACK_MODEL?.trim() || 'openai/gpt-oss-20b',
    aiTimeoutMs,
    tenantId: 'demo',
  };
}
