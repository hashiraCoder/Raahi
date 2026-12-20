import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type Express } from 'express';
import { createAiService, type AiService } from './ai/service.js';
import { UserDirectory } from './auth/users.js';
import type { AppConfig } from './config.js';
import { attachRequestContext, errorHandler } from './middleware/security.js';
import { createApiRouter } from './routes/api.js';
import { DynamoRepository } from './storage/dynamodb.js';
import { MemoryRepository } from './storage/memory.js';
import type { RaahiRepository } from './storage/repository.js';

export interface AppContext {
  app: Express;
  repo: RaahiRepository;
  users: UserDirectory;
  ai: AiService;
}

export async function createApp(
  config: AppConfig,
  overrides: { repo?: RaahiRepository; ai?: AiService; now?: () => string } = {}
): Promise<AppContext> {
  const repo =
    overrides.repo ??
    (config.storageAdapter === 'dynamodb' ? new DynamoRepository(config) : new MemoryRepository());
  const users = new UserDirectory();
  await users.init(process.env);
  const ai = overrides.ai ?? createAiService(config);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use(attachRequestContext());

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/v1', createApiRouter({ config, repo, users, ai, now: overrides.now }));

  // Serve built SPA in production/demo
  const webDistCandidates = [
    resolve(process.cwd(), 'apps/web/dist'),
    resolve(process.cwd(), '../web/dist'),
  ];
  const webDist = webDistCandidates.find((p) => existsSync(p));
  if (webDist) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/healthz') {
        next();
        return;
      }
      res.sendFile(resolve(webDist, 'index.html'));
    });
  }

  app.use(errorHandler());

  return { app, repo, users, ai };
}
