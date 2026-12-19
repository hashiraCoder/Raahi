import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const envLocalPath = resolve(process.cwd(), '.env.local');
const rootEnvLocalPath = resolve(process.cwd(), '../../.env.local');
if (existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath });
} else if (existsSync(rootEnvLocalPath)) {
  dotenv.config({ path: rootEnvLocalPath });
}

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
  bedrockModelId: string;
  tenantId: string;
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
  const aiMode = env.AI_MODE === 'bedrock' ? 'bedrock' : 'off';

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
    bedrockModelId: env.BEDROCK_MODEL_ID ?? 'anthropic.claude-3-5-haiku-20241022-v1:0',
    tenantId: 'demo',
  };
}
